# Central Server and Sync Plan

**Status:** Proposed plan for review, 2026-11-29. D1 and D4 are decided ([business decisions](BUSINESS_DECISIONS.md) §7). Slice 1's push endpoint, schema and unapplied migration exist (§5.1); nothing is deployed and no migration has been applied. Other items marked **Decide** need an owner or requester answer before the slice that depends on them.

## Summary

- Build a NestJS + PostgreSQL (Prisma) central service that **receives the counters' outbox operations exactly once**, keeps consolidated branch records, and sends catalog, staff and commands back down. This follows [architecture](ARCHITECTURE.md) §3 and [database design](DATABASE_DESIGN.md) §4. It does not change them.
- Each counter stays the **only writer of its branch stock**. The server records what counters report; it never edits a counter's stock directly.
- The server's core apply step starts from the proven spike `spikes/offline-sale/sync.ts` (`applySyncedSale`). That spike already deduplicates by operation ID, detects conflicting payloads and enforces `sequence = last + 1`, all in one transaction.
- Delivery is in 7 thin slices. Slice 1 runs only against the local development PostgreSQL (fictional data, [business decisions](BUSINESS_DECISIONS.md) §7). It proves scenario A: an offline sale, restart and duplicate replay land once.
- **Three design questions decide whether sync is safe:** what a rejected operation does to the queue, what happens after a counter restore, and how to adopt the counters already installed. Each is answered below with a recommendation, and each is marked **Decide**.

## Decisions Needed

| # | Decision | Recommendation | Needed before |
| --- | --- | --- | --- |
| D1 | When the server cannot accept an operation, does that counter's queue stop, or is the operation recorded as rejected and the queue moves on? | **Decided 2026-11-29:** split by cause (see §4.3). Integrity failures **pause** the queue. Business anomalies are **accepted and flagged** for reconciliation. | Slice 1 |
| D2 | Who is alerted about, and resolves, sync problems? | **Decided 2026-11-29: the owner is alerted by email and may resolve every sync issue.** Built: an email when a counter pauses, and a 09:00 (India time) summary while any issue is open. Interim (slice 3): server commands `sync:issues` and `sync:resolve`. | Done (slice 3) |
| D3 | After a counter is restored from backup, does it re-enrol as a new device or resume its old identity? | **Decided 2026-11-29:** re-enrol as a **new device** (§4.5). The counter bills only after it has checked in online. | Slice 4 |
| D4 | Test-mode bills already on the branch laptops: sync them, sync them flagged, or discard them at go-live? | **Decided 2026-11-29:** sync them, **marked as test** (`test_bill`, not a reconciliation flag), and exclude them from reports. Wipe the counters before go-live. | Slice 1 |
| D5 | Hosting provider and region. AWS Mumbai is a candidate only ([tech stack](TECH_STACK.md) §1). | **Decided 2026-12-04: Railway** (Singapore region; [hosting](HOSTING_RAILWAY.md)). Test deployment live with fictional data. Open: Railway has no India region (data residency), and its point-in-time recovery is off until the owner decides and a restore drill proves the 15-minute RPO. | Slice 7, and before any real data |
| D6 | May consented customer mobiles in `sale.completed` leave the counter? | Yes, only after DPDP review and D5. Until then, sync only fictional or test data. | Before real customers |
| D7 | Merging the same product added at both branches (`A-000001` and `B-000004` with the same box barcode). | **Decided 2026-11-29:** the server **proposes** merges by barcode; the owner confirms each one. Nothing merges automatically. | Slice 4 |
| D8 | Owner sign-in to the web app. | **Decided 2026-11-29:** email + password with an authenticator-app code (TOTP). PINs stay counter-only. | Slice 5 |
| D9 | When a new price version on the central catalog takes effect on counters. | **Decided 2026-11-29:** at the next sync, never in the middle of a bill. A sale on an older version is already refused locally. | Slice 4 |

## 1. Starting Point

| Exists | Not yet |
| --- | --- |
| The counter's SQLite stores sales, the movement ledger, audit and an **outbox written in the same transaction**. Each operation carries `operationId`, `type`, `schemaVersion: 1`, `deviceId`, `branchId`, `sequence`, `userId` and `createdAt`. Acknowledgement goes in `outbox.acknowledged_at`. | Any central server, PostgreSQL schema, or code that sends the outbox. |
| The counter sets itself up on first run (branch A or B, plus the owner). This is a temporary stand-in for server provisioning. | Device enrolment, device credentials, and staff, catalog or revocation downloads. |
| A sync spike: an idempotent, ordered, atomic apply into a test database. | Transfers on the counter. Owner web access to real data. |
| The demo API (in-memory, fictional) serves Insights, the assistant and voice. | Moving those features onto the central data. |

Outbox types already on the test laptops (wire format `schemaVersion: 1`). These must stay readable:

| Type | Written by | Payload beyond the common fields | Central effect |
| --- | --- | --- | --- |
| `sale.completed` | `src/counter/sale.ts` | `saleId`, `invoiceNumber`, `checkoutId`, `lines` (snapshots, GST, cost, IMEIs), `totalPaise`, `testBill`, `customer`, `payment` | Sale and lines, movements, balance projection, serial units sold. Unique per invoice number. |
| `product.created` | `src/counter/stock.ts` | `sku`, `name`, `pricePaise`, `gstRateBp`, `hsnCode`, `barcode`, `openingQuantity`, `costPaise`, `serialTracked`, `imeisPerUnit` | Branch-scoped product. Opening stock movement. Merge proposal if the barcode is known elsewhere (D7). |
| `barcode.linked` | `stock.ts` | `sku`, `barcode` | Barcode alias. Merge proposal if the barcode is known elsewhere. |
| `stock.received` | `stock.ts` | `receiptId`, `reference`, `lines` | Receipt, movements, cost and value, serial units in stock. |
| `stock.adjusted` | `stock.ts` | `adjustmentId`, `sku`, `quantity`, `reason`, `note`, `costPaise`, `removeImeis`, `restoreImeis` | Adjustment, movement, serial unit status. |
| `product.updated` | `stock.ts` | `sku`, changed fields, `barcodes`, `priceVersion`, `changes` | New product or price version. Old sales are untouched. |

## 2. Components

```mermaid
flowchart LR
  subgraph Counter["Branch counter (Electron main process)"]
    DB[("SQLite: ledger + outbox")] --> Client["Sync client: push, pull, backoff, status"]
  end
  Client <-->|"HTTPS, device credential"| API
  subgraph Central["Central service (NestJS)"]
    API["Sync API /sync/v1"] --> Apply["Apply operation (one transaction)"]
    Apply --> PG[("PostgreSQL")]
    Web["Owner API: reports, reconciliation, catalog, staff"] --> PG
    Web --> AI["Assistant and voice (server-side keys)"]
  end
  Owner["Owner web app (React)"] --> Web
```

- **Sync client** runs in the Electron main process, never the renderer. It reads the outbox, sends batches in sequence order, writes `acknowledged_at`, and shows last sync time, pending count and problems (FR-15, FR-20).
- **Sync API** is a separate versioned module (`/sync/v1`) inside the NestJS app.
- **The owner web app** is the existing React UI, pointed at the central API instead of the demo API. Insights, the assistant and voice move here, and the Sarvam, Anthropic and Brevo keys live only on the server. That also clears the Brevo go-live blocker.

## 3. Central Data Model (logical)

This follows [database design](DATABASE_DESIGN.md). Prisma models and migrations are written in slice 1 and need human review before they are applied (AGENTS.md).

- **Identity and staff:** `organization`, `branch`, `device` (status, enrolled_at, revoked_at, last_sync_at), `device_credential` (hash only), `app_user`, `user_branch_grant`, `role`, `web_session`.
- **Catalog:** `product`, `product_alias` (branch SKU → central product, for D7), `barcode`, `price_version`, `serial_unit`.
- **Ledger and documents:** `sale`, `sale_line`, `payment`, `receipt`, `adjustment`, `inventory_movement` (append-only), `inventory_balance` (a projection that can be rebuilt from movements), `audit_event`.
- **Sync:**
  - `sync_operation`: the inbox. Key `operation_id`, plus unique `(device_id, sequence)`, `type`, `schema_version`, `payload` (JSON), `payload_hash`, `status` (applied, flagged or rejected), `outcome` and `received_at`.
  - `device_cursor`: last accepted sequence.
  - `sync_issue`: the reconciliation queue, with cause, status and an audited resolution.
  - `downlink_change`: an ordered change feed per device for pull.
- **Uniqueness the server enforces:** `operation_id`; `(device_id, sequence)`; `(branch series, invoice_number)`; active IMEI codes; organization SKU and barcode within a product.

## 4. Sync Protocol

### 4.1 Enrolment and device credential
1. In the owner web app, the owner creates a one-time **enrolment code** for a branch. It expires after 15 minutes and can be used once.
2. On the counter, the owner enters the code. The counter sends its existing `deviceId`, branch code and app version. The server binds that device ID to the branch and returns a random **device secret**.
3. The counter stores the secret with Electron `safeStorage` (Windows DPAPI), never in SQLite or `.env`. All sync calls carry it over TLS. The owner can revoke a device on the server; a revoked device gets `401` and stops syncing. It keeps billing offline until its sign-in expires (24 h policy).

4. **One active counter per branch** (2026-12-04). It is the single writer of the branch's stock and numbering, so the server refuses a brand-new counter on a branch that still has an active one (`ENROL_BRANCH_HAS_COUNTER`, 409). The code stays unused: the owner revokes the old counter and the new laptop connects with the same code. Every successful connection returns the branch's highest invoice number per series and product number per prefix. The counter raises its own numbering to at least those (never lowers it), so a laptop that replaces a failed one continues `A/2026-27/0043` instead of reissuing `0001`. Found by the staging end-to-end check, where a second fresh counter reused the branch's numbers and the server flagged every change.

This replaces first-run setup for new counters. **Existing test counters** enrol with the same flow and keep their device ID (D4).

### 4.2 Push: counter → server
`POST /sync/v1/operations` with up to 50 outbox entries in ascending `sequence`.

For each operation, the server opens **one PostgreSQL transaction** (`SERIALIZABLE`, or row lock on the device cursor) and:
1. Checks that the device is enrolled, not revoked, and owns `branchId`.
2. **Duplicate check:** if `operation_id` exists with the same `payload_hash`, it returns the stored outcome and applies nothing. If the hash differs, that is an integrity failure.
3. **Order check:** `sequence` must equal `cursor + 1`. Lower with a new operation ID is a restore collision (§4.5). Higher is a gap. Both pause the queue.
4. Validates `schemaVersion` and the payload for that `type`.
5. Applies the business effect from the table in §1.
6. Inserts `sync_operation`, advances `device_cursor`, writes audit, and commits all of it together.

The response is a list of `{ operationId, outcome }`. The counter writes `acknowledged_at` only for `applied` or `flagged`. It retries transient errors with bounded exponential backoff and keeps the queue through restarts.

### 4.3 Rejections (D1)
Because sequences are strict, a rejected operation either blocks every later operation from that counter or is skipped. Later operations may depend on it (a sale of a SKU whose `product.created` failed). Recommendation:

| Cause | Examples | Handling |
| --- | --- | --- |
| **Integrity** | Wrong device or branch, revoked device, malformed or unknown `schemaVersion`, same operation ID with a different payload, sequence gap or reuse | **Pause** this device's queue at that operation and raise a `sync_issue`. Nothing later is applied. The counter keeps billing and shows "Sync paused, owner needed". |
| **Business anomaly** | Central stock would go negative, a duplicate active IMEI, an invoice number already used, a price version unknown centrally | **Accept and flag.** The counter is authoritative for work it has committed (architecture §2), so the fact is recorded, marked `flagged` and listed for reconciliation. The cursor advances. |

Nothing is ever silently discarded. The owner resolves each issue with a recorded reason, using compensating entries rather than deletion.

### 4.4 Pull: server → counter
`GET /sync/v1/changes?after=<downlink cursor>` returns ordered changes for this device:
- staff and grants, including revocations
- central catalog, prices and barcodes, and approved merges (D7, D9)
- later, commands such as an incoming transfer dispatch

The counter applies each change in its own SQLite transaction and stores the cursor, so applying twice has no second effect. Pull never changes the counter's stock. Stock changes arrive only as commands the counter acknowledges as its own operations (FR-14).

### 4.5 Restore from backup (D3)
A restored counter has lost every operation after the backup. It will reuse sequence numbers and invoice numbers the server already holds, under new operation IDs. Recommendation:
- The server detects this as the same `(device, sequence)` with a different `operation_id` and **revokes the old device identity**.
- After restore, the counter must check in online before it bills. It re-enrols as a **new device** and pulls the branch's latest invoice number per series and its cursor. Its new operations start at sequence 1 under the new device.
- This turns a silent duplicate-invoice risk into a visible, one-time procedure. It is scenario E / T-17.

### 4.6 Clocks
Order comes from device sequence, never wall clocks. The server stores `received_at`. It flags a skew larger than 10 minutes between `createdAt` and receipt for an online push. Reports use `createdAt` and show freshness.

## 5. Delivery Slices

Each slice ends with the listed existing scenarios ([delivery plan](DELIVERY_PLAN.md) §3) and tests ([test plan](TEST_AND_ACCEPTANCE.md)) passing. No slice deploys anywhere except the local development database without approval.

| Slice | Builds | Proves |
| --- | --- | --- |
| **1. Push one type** | NestJS sync module, Prisma schema for identity and sync tables plus sale tables, enrolment, `POST /sync/v1/operations` for `sale.completed`, and a Node test client replaying a real counter database. Local PostgreSQL only. | Scenario A. T-14 (duplicate replay and lost acknowledgement), T-15 (gap, wrong branch, conflicting payload). |
| **2. Counter sync client** | Background push in Electron main, backoff, `acknowledged_at`, a status strip (last sync, pending, paused), and device secret in `safeStorage`. | T-12 (offline sales and restart keep the queue), FR-15 sync status visible. |
| **3. All current types + reconciliation** | Apply for `product.created`, `barcode.linked`, `stock.received`, `stock.adjusted`, `product.updated`. Balance projection and rebuild. The owner's reconciliation list (D1, D2). | Scenario D. T-03 (ledger rebuild), T-15, FR-20. |
| **4. Owner web app foundations** (moved ahead of the download slice, decided 2026-11-29) | Owner sign-in (D8). A Counters page (list, last sync, paused, revoke, create enrolment codes) and a Sync issues page (list, resolve with the signed-in owner recorded). Enrolment codes replace `sync:register-device` for connecting a counter. | Owner can connect a counter and resolve a pause without server commands. T-09 for sync health. |
| **5. Pull + provisioning** | Staff management in the owner app and its download, with revocation (T-18). Central price edits (D9). Merge proposals by barcode (D7). Restore as a new device (D3). Adopt the existing test counters (D4). | T-18, T-01, scenario E for identity. |
| **5b. Owner reports on real data** | Point Insights, the heatmap, the assistant and voice at central data with freshness labels. | T-08, T-20, T-21, T-24. |
| **6. Transfers** | Counter dispatch and receive operations. Server in-transit state. Downlink of the dispatch to the destination. | Scenario C. T-07, T-16. |
| **7. Hosting and recovery** | Hosting (D5), TLS, managed backups with point-in-time recovery, monitoring (sync age, queue depth, issues, disk, backups), and a restore drill. | Scenario E. T-17, T-19. Then the pilot exit checklist. |

### 5.1 Slice 1 progress (2026-11-29)

Built, on branch `feature/sync-slice-1`:
- `prisma/schema.prisma` and the generated `prisma/migrations/20261129000000_sync_slice_1/migration.sql` (device, sync_operation, sync_issue, sale, sale_line). **Not applied anywhere; needs human review first.**
- `src/server/sync.ts`: the apply step, and `src/server/server.ts`: `POST /sync/v1/operations` (NestJS). The counter authenticates with `x-device-id` and `Authorization: Bearer <device secret>`, and the server stores only a SHA-256 of the secret.
- `src/server/sync.test.ts`: real counter outboxes (fictional fixtures) replayed into in-memory PostgreSQL (PGlite). Covers scenario A, T-14 (lost acknowledgement, restart) and T-15 (gap, reuse, wrong branch or device, malformed, unsupported type, conflicting payload), plus D1 flagging, D4 test bills, authentication and rollback.

Differences from the plan above, for review:
- The apply step uses parameterized SQL through a small `query`/`transaction` interface, not Prisma Client. Prisma owns the schema and migrations. The reason is `SELECT … FOR UPDATE` on the device row.
- Accepted operations keep only a payload hash (sorted keys, so it survives parser changes). A reconciliation issue keeps the operation without its `customer` field. The server stores no customer details, but today's counter payload still carries them, so the slice-2 client must leave them out until D6.
- Enrolment codes are not built; devices are seeded. Only `sale.completed` is accepted, so a real counter whose outbox starts with `product.created` pauses until slice 3.
- Not yet: the clock-skew flag (§4.6).

Running it locally (Homebrew PostgreSQL 17, fictional data only):
- `npm run sync:server` needs `DATABASE_URL` and the reviewed migration applied (`npx prisma migrate deploy`). Optional: `SYNC_PORT` (default 3100), `SYNC_HOST` (default 127.0.0.1).
- `npm run test:sync-postgres` runs the sync tests against a real server (default database `stockroom_test`), each test in its own schema that it drops afterwards. Concurrent pushes of the same batch are tested there.

Local rehearsal (`npm run rehearse:sync`, with `DATABASE_URL` set to `stockroom_dev`). It uses fictional data and passed on 2026-11-29, both on a fresh database and on a rerun:
- The real Electron counter bills offline, before and after an app restart: a customer with WhatsApp consent, an IMEI phone, and a cash sale.
- A sync attempt with the server down leaves everything queued. Once the server starts, each sale lands once.
- A lost acknowledgement is resent without duplicates.
- The server is killed with SIGKILL while the counter keeps billing, then recovers.
- A gap operation pauses the queue with one integrity issue.
- The server log accounts for every request ID, and no customer details or device secret reach the server.
- `src/counter/sync-client.ts` (`pushOutbox`) is the counter-side push the rehearsal uses. It is not yet wired into the Electron app (slice 2).
- Each rehearsal registers a new device. On reruns, invoice numbers repeat, so those sales are flagged as `invoice_number_reused`, as D1 intends.

Logging (`src/server/server.ts`, `sync.ts`, `start.ts`): one JSON object per line on stdout, so the hosting platform can collect it (slice 7).
- Every request: `http.request` with `requestId`, method, path, status, duration, device and whether the response completed. The level is warn for 4xx and error for 5xx or a dropped connection.
- Every operation: `sync.operation` (outcome, duplicate), `sync.operation_flagged`, `sync.queue_paused` (cause, detail, whether an issue was opened) and `sync.operation_held`.
- Failures: `sync.auth_refused` (reason: unknown_device, device_revoked, wrong_secret or missing_credentials), `sync.request_invalid`, and `sync.push_failed` with the stack and the operation being applied. Database failures log as `db.rollback_failed` and `db.idle_connection_error`. Process failures log as `startup.*`, `process.unhandled_rejection`, `process.uncaught_exception` and `shutdown.*`.
- The counter may send `x-request-id`; otherwise the server makes one. The ID is returned in the response header and in every error body, so a counter-side error can be matched to the server log.
- Logs carry identifiers only: never payloads, secrets or customer details. The logger also masks `authorization`, `secret`, `customer`, `mobile`, `email` and `pin` keys as a backstop. The database URL is never logged (it can hold a password).

### 5.2 Slice 2 progress (2026-11-29)

Built, on branch `feature/sync-slice-2`:
- **Background sync** in the Electron main process (`src/counter/sync-runner.ts`). It pushes straight after each sale, then every 30 seconds. After network or server errors it retries with growing delays (5 s up to 5 min). A paused or refused counter checks back every 5 minutes. Only one round runs at a time, and billing never waits for it. Quitting mid-push is safe because the resend deduplicates.
- **A status strip** in the counter header (FR-15). It shows Not connected, Syncing, Synced at a time, Offline with the number waiting, Sync paused (contact the owner), Server refused this counter, or Sync problem. Paused and refused states show a short reference from the request ID. Signed-in staff get a Sync now button.
- **Connecting**, owner only (`users.manage`). The owner opens Connect to server in the header and enters a code. Superseded in slice 4: the code now comes from the owner app (see §5.4); `sync:register-device` was removed. The code is checked with `GET /sync/v1/device` before it is saved, and the secret is encrypted with `safeStorage`. See [business decisions](BUSINESS_DECISIONS.md) §7 for this stand-in and the test-mode HTTP rule.
- **Customer details are now left out by the counter itself.** `pushOutbox` removes `customer` before sending, which completes the D4/D6 follow-up.
- **The counter's own log**: `<profile>/logs/counter.log`, JSON lines, one previous file kept after 5 MB.
  - Startup and shutdown, with the number of changes waiting.
  - Each push, with its request IDs, counts and duration.
  - Each failure, with kind, status, code, request ID and the retry delay.
  - State changes, connect attempts and who made them.
  - Unexpected IPC errors (previously console only).
  - No PINs, secrets, codes or customer details.
- **Rehearsal** (`npm run rehearse:sync`) now uses the app's own sync. It passed on 2026-11-29:
  - The owner bills before connecting, then connects in the app; the server being down and a wrong code are both refused.
  - Waiting bills sync by themselves, and a new sale reaches the server within seconds.
  - The server is killed; the strip shows Offline with the count waiting, and that survives an app restart.
  - A lost acknowledgement is resent without duplicates.
  - The strip shows a paused counter.
  - Every request ID in the counter log appears in the server log.

Known limits:
- Only `sale.completed` is accepted (slice 3). **Do not connect the branch laptops yet:** any laptop where the owner added a product, linked a barcode, received stock or made a correction has those changes in its queue, and its first sync will pause.
- A paused counter stays paused until resolution exists (slice 3); the strip tells staff to contact the owner.
- Testing over the shop network needs the server started with `SYNC_HOST=0.0.0.0`, and the Mac's firewall must allow it.

### 5.3 Slice 3 progress (2026-11-29)

Built, on branch `feature/sync-slice-3`. Migration `20261129120000_sync_slice_3` adds 9 tables and 2 columns on `sync_issue`. **It has not been applied to `stockroom_dev`; it needs review first.**

- **All six counter change types are accepted** (`src/server/apply.ts`): `sale.completed`, `product.created`, `barcode.linked`, `stock.received`, `stock.adjusted` and `product.updated`. A search of the counter code found no other types.
- **Central records:**
  - branch-scoped products, with a version row per create or edit
  - box barcodes, unique per branch (the same box at both branches is allowed until D7 merges)
  - receipts and corrections
  - an append-only stock ledger (`inventory_movement`)
  - a balance projection (`inventory_balance`)
  - IMEI phones, found by either IMEI
- **Business anomalies are recorded, never refused (D1).** Each is flagged with its own reconciliation issue and a log line, and the queue keeps moving:
  - unknown product
  - stock going below zero
  - a sale at a price version the server doesn't have
  - a barcode already used by another product
  - a duplicate IMEI
  - a phone not in the expected state
  - a reused invoice number
  - a receipt, correction or sale already recorded under another operation (stock is not counted twice)

  Inserts that could collide use `ON CONFLICT`, so an anomaly can never become a database error that blocks the queue.
- **Balance check (T-03):** `npm run sync:check-balances` rebuilds balances from the ledger and lists any differences. It repairs nothing.
- **Interim reconciliation:** `npm run sync:issues` lists open issues; `npm run sync:resolve -- <id> --by <name> --reason "<why>"` closes one and records who resolved it, when and why. Resolving an integrity issue resumes that counter, which then resends the held change. Resolving only resumes: there is no "skip this counter change" yet, because the counter acknowledges only applied or flagged, so a skipped change would be resent forever. That needs a new outcome and a counter change.
- **The rehearsal now covers the owner's whole day**, on its own fictional branch per run:
  - adds a product with a barcode and opening stock, and an IMEI phone
  - receives the phone, corrects stock, edits a price, sells (including the phone)
  - all 9 changes apply with no flags, and the server's stock equals the counter's
  - `sync:check-balances` agrees
  - a paused counter is listed by `sync:issues`, resumed by `sync:resolve`, and its held bill syncs

  It passed on 2026-11-29 on a throwaway schema with both migrations.

Owner alerts (D2), in `src/server/alerts.ts`:
- **When a counter pauses**, the owner gets one email: the counter, branch, reason, change number, issue ID, server log reference, and the exact `sync:resolve` command. Retries don't send it again.
- **At 09:00 India time**, a summary of every open issue is sent, and only when at least one is open.
- **Settings:** `BREVOAPIKEY`, `BREVO_SENDER_EMAIL` and `OWNER_ALERT_EMAIL` in the server's environment. Without them the server still syncs and logs `alerts.disabled` with the missing names. `BREVOAPIKEY` and `BREVO_SENDER_EMAIL` also enable customer bill emails for connected counters (`POST /sync/v1/bill-email`, 2026-12-04; logged as `bill_email.setup`), which counters no longer send themselves.
- **Logging:** each send is logged as `alert.sent` or `alert.failed`. A failed email never affects sync. The owner's address and customer details are never logged or emailed.
- **Limits:**
  - Flagged anomalies appear only in the daily summary, not as instant emails.
  - The summary is skipped if the server is down at 09:00.

Known limits:
- Products created by the development seed (`counter:dev`) were never announced to the server, so their sales are flagged as unknown products. That's correct, but noisy in development.
- Stock value, the owner's screen for issues, and alerts (D2) are still to come (slice 5).
- **Connecting the branch laptops** is now possible in principle, since every change type is accepted, but needs:
  - a new installer (theirs predates step 2, so they have no sync)
  - the migration applied to a server they can reach
  - a Windows check of encrypted secret storage

  Their earlier test bills will sync as test bills (D4).

  The laptops have no test build installed yet (confirmed 2026-11-29), so they will get a fresh build from the current code and their queues will match what the server expects.

### 5.4 Slice 4 progress: owner web app foundations (2026-11-29)

Built, on branch `feature/sync-slice-4`. Migration `20261129180000_owner_app` adds 4 tables and 4 columns. **It has not been applied to `stockroom_dev`; it needs review first.** Everything here is security-sensitive and needs human review (AGENTS.md).

- **Owner web app** (`app/owner/`): built with `npm run owner:build` into `owner-dist/`, which is never part of the counter installer. The sync server serves it at `/owner`. It has three pages:
  - **Sign-in.**
  - **Counters:** status (syncing, paused or revoked), last contact, changes received, open issues and app version; Revoke; and **Make a connection code** for a branch, which also shows the server addresses to type on the counter.
  - **Sync issues:** paused and flagged issues; Resolve, with a required reason. The resolver is recorded from the session, and resolving a pause resumes that counter.
- **Owner sign-in (D8):**
  - email + password (scrypt) + authenticator code (TOTP, RFC 6238, `node:crypto` only)
  - the authenticator secret is encrypted with AES-256-GCM under `OWNER_TOTP_KEY`
  - setup and recovery use a one-time link from `npm run owner:setup-link -- --email <email> --name <name>`; the token sits in the URL fragment and only its hash is stored
  - a used authenticator code cannot be reused
  - one message for every sign-in failure
  - sessions use an `HttpOnly`, `SameSite=Strict` cookie, with only the token's hash stored
- **Route protection:** every `/api/owner` route needs a session unless it is sign-in or setup (default-deny, tested against the real route list). Changes must come from the same origin. Device secrets don't open owner routes, and owner sessions don't open sync routes.
- **This computer only:** the owner app answers only on this computer, or over HTTPS, until hosting adds TLS (slice 7). Counters on the shop network still sync.
- **Connecting a counter:** enrolment codes replace `sync:register-device`, which was removed. A code works for 15 minutes, works once (claimed atomically), and is tied to a branch. It also reconnects an existing counter on the same branch: a new key, but the same identity and sequence. A revoked or restored counter reconnects as a replacement (D3, §5.5). After 10 wrong codes from one address, that address waits 15 minutes. The counter's Connect to server form now asks for the server address and the code.
- **Logging:** sign-in (with the failure reason), sign-out, setup, setup links, code creation, enrolment (with the failure reason), revocations and resolutions are all logged with IDs. Passwords, codes, keys, links, session tokens and the owner's email are never logged, and the logger masks those field names too.
- **Rehearsal** (`npm run rehearse:sync`) now runs in a throwaway schema with every migration, dropped afterwards. In a real browser the owner sets up sign-in, signs in and makes a connection code. The counter connects with that code in its own screen (a wrong code and a down server are both refused), and the owner later resolves the pause on Sync issues. It passed on 2026-11-29.

Known limits:
- No QR code on the setup page; the key is typed into the authenticator app. A QR code needs a new package.
- If `OWNER_TOTP_KEY` is lost, existing sign-ins stop working; recovery is a new setup link under the new key. The key must be backed up apart from the database.
- The enrolment rate limit is held in memory and resets when the server restarts.
- Owner alert emails now link to the owner app's Sync issues page instead of the server command.
- Parallel sign-in attempts can get past the 5-attempt lockout, because each attempt is checked before the count goes up. That's low risk while the app opens only on the server computer.
- Staff management, central prices (D9), merge proposals (D7), restore as a new device (D3) and reports are in the next slices.

### 5.5 Slice 5 progress: staff and the download feed (2026-11-30)

Built, on branch `feature/sync-slice-5`. Server migration `20261130090000_staff_downlink` adds `staff` and `downlink_change`. Counter migration 7 adds `sync_state`; it runs automatically when a counter opens, so it needs review like the server one. **The server migration has not been applied to `stockroom_dev`.**

- **Owner app Staff page:** add staff with a name, role (owner, manager or cashier), branches and a 6-digit PIN entered twice. Edit details, reset a PIN, deactivate or reactivate. The PIN is hashed on the server and never shown again.
- **Download feed:** `GET /sync/v1/changes?after=&limit=`, authenticated with the device secret.
  - Each change carries one branch's full view of a staff member, so applying it twice is harmless.
  - Taking a branch away sends that branch an inactive record.
  - Feed writers hold a lock, so rows commit in sequence order and no counter can skip one.
  - A paused counter still downloads, so a deactivation reaches it (T-18).
- **On the counter:** each change is validated, then applied in its own transaction together with the cursor. A new PIN clears that person's lockout; other changes keep it. Local users the feed never mentions are left alone. A kind of change this app doesn't understand stops the download (logged) until the app is updated.
- **Signing out:** a signed-in person whose record changed is signed out at the next sync, and the counter returns to the sign-in screen. An offline counter keeps them until it reconnects (T-18 acknowledges this).
- **Connect-first:** a new counter shows Connect this counter, with no sign-in needed while it has no staff. It keeps its own random device ID before contacting the server, so an interrupted connect can be retried. It takes its branch from the code, then waits for staff. `counter:setup` and first-run setup are removed.
- **Rehearsal** (`npm run rehearse:sync`) starts from an empty counter and passed on 2026-11-30:
  - the owner adds staff in the browser
  - the counter connects first and downloads its staff
  - staff sign in with the owner's PINs
  - the whole day runs as before, including the pause and its resolution
  - the owner deactivates the signed-in cashier, who is signed out at the next sync

**Central price changes (D9)**, built on the same branch. Server migration `20261130120000_product_commands` adds `product_command`.
- **Owner app Products page:** each branch's products with price, GST, HSN and stock. **Change…** sends a new name, price, GST or HSN to that branch's counters as a command. The central product does not change until the counter applies it, so the counter stays the single writer of its products.
- **On the counter:** the command is applied as the counter's own product edit, merged onto the product as it is now, so barcodes and IMEI tracking stay as they are. The edit is recorded as `owner-app:<owner id>` in the audit and outbox. It carries `commandId`, so when it syncs back the server marks the command applied. A command already applied is recognised by its ID and never applied twice.
- **A command the counter can't apply is never dropped.** It goes back as a new `command.rejected` operation, and the Products page shows the reason.
- **Mid-bill:** an open bill is never changed. Completing it at the old price is refused once, the bill reloads at the new price, and the next attempt goes through.
- **Conflicts (proposed default):** the owner's change wins. If the counter had edited that product after the owner looked, the change is flagged as `price_edit_overrode_local_change`.
- **Rehearsal:** the owner changes a price while the cashier has the item in a bill. After Sync now the sale is refused once, then completes at the new price, and the owner app shows the change applied.
- **New kinds of change need the app updated first.** A counter stops downloading at any kind it doesn't understand, including the staff changes queued behind it. Before the server publishes a new kind, every counter must be running an app version that understands it.

**Product merges (D7)**, built on the same branch. Server migration `20261130150000_product_merges` adds `product.group_id` and `merge_decision`.
- **Suggestions:** worked out on demand wherever products at different branches share a box barcode and haven't been linked or dismissed. They appear on the Products page under **Same product at both branches?**, with each side's name, SKU, price, stock and IMEI tracking.
- **Same product – link them** gives both products one group. Linking a product that is already in a group joins the two groups. Reports will count a group as one item (step 5b).
- **Not the same** records the decision, and the pair is never suggested again.
- **Refusals:** a pair where one side is IMEI-tracked and the other isn't (make them match on the counters first), and a pair that no longer shares a barcode.
- **Records:** every decision stores who made it and when, and is logged as `product.merge_decided`.
- **Counters are not touched.** Each keeps its own SKUs, and nothing is added to the download feed; transfers (step 6) will use the groups.
- **Rehearsal:** the owner links the Branch A cable with a Branch B product (placed directly on the server, standing in for a second counter) in the browser, and nothing is sent to the counters.
- **Not built:** undoing a merge.

**Restore from backup (D3)**, built on the same branch. There is no server migration; the counter uses its existing `sync_state` table.
- **Detection:** at each sync round the counter compares the server's last change number for it with its own. If the server is ahead, the counter was restored from a backup. It shows "Restored from a backup – billing is stopped until the owner reconnects this counter", and it refuses bills and stock changes (`restore_detected` in `sync_state`, which survives restarts). A normal reconnect, where nothing was lost, never blocks.
- **Re-registration:** the owner makes a connection code and the counter connects with it. The server answers that the counter was restored (it holds more changes than the counter reports) or revoked. The counter then registers as a replacement, and the server revokes the old identity and closes its pause in the same transaction.
- **Reconciliation** (`POST /sync/v1/reconcile`, repeatable until the replacement first pushes):
  - changes the server already has are marked sent
  - the remaining changes keep their numbers and are sent under the new identity
  - invoice series and product numbering jump past the server's highest
  - changes the old identity sent after the backup are counted by type and raised as `restore_lost_changes`, telling the owner to count stock
- **Identity:** the counter's local device ID never changes, because bills reference it. The identity it syncs as (`sync_device_id`) does.
- **Crash safety:** the replacement ID is kept before the server sees it, the server side is repeatable, and the local changes are one transaction. The secret is saved last, so a crash at any point can be retried with a new code.
- **Tests and rehearsal:** real backups taken with `VACUUM INTO`. The rehearsal restores the laptop from a backup taken before its last sale: billing stops, the owner makes a code in the browser and the counter re-registers. The old counter shows Revoked, the lost sale is raised, the next invoice skips past it, and the stock difference is exactly that sale.
- **Closed 2026-12-04 for the manual restore procedure:** a restored counter is now blocked at startup, before it reaches the server, because its database is behind the high-water mark it keeps in `counter-mark.json` ([business decisions](BUSINESS_DECISIONS.md) §7). Reused invoice numbers are still flagged when they sync, as a backstop. A restore tool comes with backups (step 7); until then a restore is a manual file copy (see [Windows test install](WINDOWS_POC.md)).

Step 5 (staff, D9, D7, D3) is done apart from that step-7 item.

### 5.6 Step 5b progress: owner reports on real data (2026-11-30)

Built, on branch `feature/owner-reports`. It is based on the sync work plus `main`, which now includes PR #1 (Marathi voice, Insights in Electron, the busy-hours heatmap). There is no new migration.
- **Owner app Insights page** (opens first after sign-in):
  - sales, bills and average bill for both branches or one, for today, the last 7 days or the last 30 days, each compared with the period before
  - daily sales for both branches over 30 days, and top products
  - the busy-hours heatmap with its headline sentences
  - the same calculations as the demo (`src/demo/analytics.ts`), now on synced data
- **Freshness on every report:** each branch's last sync time ("synced 5 min ago", or "no counter connected"). Sales made at a counter since it last synced are not included.
- **Test bills are included for now** (decided 2026-11-30), with "Includes test bills (testing)" shown on the reports. **Go-live:** set `INCLUDE_TEST_BILLS` in `src/server/reports.ts` to `false`.
- **Merged products** (D7) count as one product. Products have no category or reorder level centrally, so categories are "Phones (IMEI tracked)" and "Other products", and "low stock" means out of stock. Stock value is left out until valuation is confirmed with the accountant.
- **Assistant and voice:** the demo assistant (Anthropic) answers from synced figures. It's told how current each branch is and that test bills are included, and it never claims the data is fictional. Voice in and out uses Sarvam. These are approved for real shop data (2026-11-30). The server holds no customer details, so none can be sent. Logs record who asked and whether it was answered, never the question or the answer. Without keys, the assistant and voice say they are not set up.
- **Rehearsal:** the owner's Insights page shows exactly today's synced bills and total, says Branch A just synced and that test bills are included, and draws the heatmap.
- **Not built:** the demo's rule-based insight cards (written for demo data), and stock movements for corrections in the assistant's stock-change lookup.

## 6. Guardrails and Blockers That Still Apply

- Human review is required for sync, security, financial logic, migrations and deployment (AGENTS.md). Agent-written migrations are not applied without approval.
- The Windows proof-of-concept gate ([delivery plan](DELIVERY_PLAN.md) milestone 2) still applies. The **at-rest encryption go-live blocker** for the counter database and PIN hashes is addressed by whole-database encryption with a DPAPI-protected key (2026-12-04, pending human security review); encrypted backups that survive the loss of a laptop remain open for step 7. The device secret was already DPAPI-protected.
- Real customer data (mobiles, names, emails) does not reach the server until D5 and D6 are settled.
- AI and speech providers (Anthropic, Sarvam) need approval before they see real shop data ([AI requirements](AI_REQUIREMENTS.md) §5).
- Version pins and the repository layout for the server are chosen when slice 1 starts. Nothing here commits to them.

## 7. Risks

| Risk | Mitigation |
| --- | --- |
| A paused queue stops central visibility for days without anyone noticing | Pause shown on the counter and in the owner app. A daily summary (D2). Sync age monitored. |
| Payload shape drifts as the counter evolves | `schemaVersion` per type. The server keeps readers for every version still present on any counter. Contract tests replay recorded real outboxes. |
| Duplicate products across branches distort reports | Merge proposals (D7). Reports group by central product once merged. |
| Restore reissues invoice numbers | Detected centrally (§4.5). Billing is blocked until the counter checks in online after a restore. |
| Server outage | Counters keep billing and queue work. The server is never on the billing path. |
