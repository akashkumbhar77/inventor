# Agent Delivery Plan and Offline Acceptance Examples

This plan orders the work described in the [PRD](PRD.md) and [technology stack](TECH_STACK.md). It is not evidence that these production features exist. Business and hardware decisions are tracked in [business decisions](BUSINESS_DECISIONS.md).

## 1. Working Agreement

- Keep each task small enough to review, test and roll back; link it to requirement IDs and acceptance tests.
- Prefer fictional fixtures in [sample data](SAMPLE_DATA.md). Never commit real customer information, credentials or sensitive production exports.
- For each change, identify affected data ownership, atomicity and security boundaries. Add focused automated tests and report the exact checks run and any gaps.
- Do not apply agent-generated migrations or deploy to production without explicit human approval. Human review is required for financial logic, sync, authentication, backup and recovery.
- Record unanswered questions and assumptions; do not turn an unknown business policy into an implicit permission or a claimed feature.

## 2. Milestones

| Milestone | Outcome | Done when |
| --- | --- | --- |
| 0. Discovery | Confirm roles, devices, workflows and data samples. | Owner reviews the decision checklist; blockers and open policies are visible. |
| 1. Demo | Show a coherent sample journey with fictional data and simulated capabilities clearly labeled. | Product, receiving, sale, transfer, return and AI preview can be demonstrated; reset and mobile/desktop checks pass. |
| 2. Windows offline spike | Validate Electron, SQLite, local transaction and outbox with a minimal sync endpoint. | Scenarios below pass, and startup/resource tests on both actual counters meet agreed limits. No production rollout is implied. |
| 3. Production foundation | Add authorization, versioned schemas, secure packaging, central API and observability. | Permission, migration review, logging and recovery checks pass in an approved test environment. |
| 4. Retail workflows | Implement catalog, receiving, sales, returns, transfers and audit. | Relevant functional and offline scenarios in the acceptance matrix pass. |
| 5. Reporting and AI | Add branch reports, scoped assistant, anomaly alerts and approved product drafts. | Evidence, access control, offline unavailability and human approval tests pass. |
| 6. Pilot | Import approved opening balances and roll out one branch at a time. | Physical stock reconciles, backup restoration succeeds and owner and staff approve pilot exit. |

Milestones can be refined during discovery. Do not bypass the offline spike to claim production readiness, and do not implement unresolved policies as defaults.

## 2.1 Owner-Confirmed Policy Work Queue (2026-12-01)

The owner answers recorded in [business decisions](BUSINESS_DECISIONS.md) and traced in [software requirements](SOFTWARE_REQUIREMENTS.md) supersede earlier assumptions. Documentation is not implementation; proposed migrations remain unapplied and live deployment remains blocked.

1. Complete role authorization in every counter and admin path; define the numeric Inventory Lead cycle-count cap before enabling that grant.
2. Finish role-bound PO/GRN variance handling, purchase variance ledger, pending-approval stock hold and supplier-invoice attachment support.
3. Finish return quarantine/inspection/IMEI disposition, same-day void plus Z-Close boundary, and credit-note flow with sequence retirement.
4. Finish branch tenant configuration, catalog archive/field locks, add/update CSV and branch reorder setup without overwriting stock.
5. Obtain Accountant/adviser approval for tax formulas, landed-cost rounding, E-Way Bill rules, document formats and offline temporary-reference issuance before live numbering. Validate 15-minute backup cadence, RTO/RPO, Windows hardware targets and data-retention/privacy controls before pilot.

Each slice requires focused tests and human review for financial, synchronization, recovery, security and migration risk. Do not apply migrations or deploy without explicit approval.

**Current progress:** The [development preview](../app/README.md) provides a React inventory and cart interface with a sandboxed Electron shell. A separate local NestJS demo API supports fictional, in-memory sales, product setup, receiving, returns, transfers with a simulated sync step, a stock movement history and a rule-based AI preview in the browser; it is not connected to the Electron counter or a production database. An [isolated offline-sale spike](../spikes/offline-sale/README.md) exercises local transactions and simulated replay using test-only SQLite databases. These do not complete the Windows proof-of-concept gate or implement authentication or production sync.

**Production foundation (started 2026-11-28):** `src/counter/` holds the counter's versioned SQLite schema and an atomic multi-line sale (catalog prices, line snapshots, append-only ledger, audit event, outbox), guarded by the approved role matrix and 24-hour offline session in `src/domain/permissions.ts`. `node:sqlite` loads inside Electron 45 on macOS; Windows is unverified. Counter PIN sign-in with lockout, a main-process session (`src/counter/session.ts`) and cash/UPI/card payment on the sale are implemented and unit-tested. Counter schema migration 1 is frozen from 2026-11-28; changes need a new migration. Migration 2 adds GST: GST added on top of catalog prices, CGST + SGST per line, line discounts, and a per-branch invoice series per financial year assigned inside the sale transaction. There is no printable or WhatsApp invoice, customer details or exchange flow yet. Migration 3 adds consented customer WhatsApp numbers and test-bill marking. A production counter screen (`app/counter/`, Electron `--counter` mode) provides PIN sign-in, billing with GST preview, discounts, cash/UPI/card, a printable bill and WhatsApp click-to-chat; every bill is marked "TEST BILL – NOT VALID" until test mode is switched off at go-live. Products and staff come from a fictional development seed until the central server provisions real ones. Migration 4 adds box-barcode scanning at billing, an owner-only Stock screen (add product with or without a barcode, receive stock), and add/link from an unknown scan; these share the outbox sequence with sales. Migration 5 adds weighted-average stock value (purchase cost before GST, owner-only value report), per-phone IMEI tracking (received and sold by IMEI, printed on the bill) and reasoned stock corrections by owner or manager. A correction changes quantity only; a receipt entered at a wrong cost cannot yet be corrected. Migration 6 values each phone at its own cost, stores IMEIs per phone, and logs owner product edits with price versions; scanning is content-based for any keyboard-mode scanner, with a Test scanner screen. Bills can also be emailed through Brevo from the bill screen (PDF of the printed bill, address not stored); since 2026-12-04 the central server sends them, so only counters connected to it offer email and no counter holds the Brevo key. Known gaps: no server-authorised recovery when the counter clock jumps forward; invoice numbers could repeat after a backup restore unless the server rejects duplicates. Not yet wired to the Electron UI: no sign-in screen, IPC, provisioning, central sync, backup or at-rest encryption. **Windows test build (2026-11-29):** `npm run dist:win` builds an unsigned x64 + ARM64 installer that always opens the counter, with a one-time first-run setup (branch A or B, owner and PIN). It is built on macOS and packaged-app behaviour is checked there; it is not yet run on Windows. See [Windows test install](WINDOWS_POC.md).

## 3. Concrete Offline Acceptance Scenarios

These are specification examples, not tests already implemented. Use an isolated test environment with fictional data. Each scenario begins from a known, fully synchronized state and an unexpired authorized session, unless stated otherwise. The branch counter is the sole local stock writer.

### A. Offline sale, restart and duplicate replay

**Covers:** FR-07, FR-11, FR-12, FR-13; T-05, T-12, T-14.

1. Given Branch A and the central service each show 10 units of SKU `DEMO-CABLE-01`, disconnect Branch A from the internet.
2. Complete one sale for 2 units. The counter shows 8 units, one completed sale, one corresponding stock movement and one pending sync operation. Central still shows 10 and identifies Branch A as stale.
3. Restart the counter while offline. The sale, balance of 8 and pending operation are still present.
4. Reconnect and deliver the same operation twice, including a simulated lost acknowledgement. The central service ends with 8 units and exactly one sale and one corresponding stock movement; the retry returns the prior outcome without a second effect.
5. After acknowledgement the operation is no longer pending. A branch report identifies the successful sync time.

### B. Atomic failure at checkout

**Covers:** FR-07, FR-12, NFR-01; T-13.

1. Given 10 units and no pending sale, terminate the counter before the local transaction commits; restart. Stock remains 10 and no sale, movement or sale outbox entry exists.
2. Repeat and terminate immediately after commit but before the UI confirms. On restart exactly one sale, its movement, balance of 8 and its durable outbox operation exist.
3. Synchronize and replay the committed operation; the central effect remains singular. Do not interpret a missing UI confirmation as proof the sale failed.

### C. Transfer with destination offline

**Covers:** FR-09, FR-14, FR-15; T-07, T-16.

1. Given Branch A has 10 units, Branch B has 3, and both are synchronized, disconnect Branch B. Dispatch 4 from A: A has 6, B retains 3, and 4 are in transit.
2. Branch B cannot receive a dispatch it has not synchronized; it does not add stock based only on an informal delivery note.
3. Synchronize dispatch to the central service, then reconnect B and receive the dispatch. Accept 3 of the 4 units: B has 6, A has 6, and the remaining unit is in transit or a separately recorded discrepancy. No unit is counted twice.
4. Synchronize the partial receipt and verify it is visible centrally. An authorized resolution documents the remaining unit; no silent balance adjustment occurs.

### D. Rejection, authorization and recovery

**Covers:** FR-01, FR-13, FR-20; T-01, T-15, T-18.

1. Submit an operation with a device sequence gap. The server rejects it without a business effect; the operation remains visible for authorized reconciliation.
2. An unassigned user attempts a branch operation. Access is denied and no local or central stock change occurs.
3. Expire the cached offline session. The user cannot start another protected sale until authorization is renewed online under the approved policy.
4. Record the rejection and any authorized resolution in the audit history; do not silently delete queued work.

### E. Backup restore

**Covers:** NFR-04, NFR-08; T-17.

Create an encrypted test backup containing a committed sale and its pending outbox entry. Restore into an isolated environment, verify the sale, balance and operation identity, then reconnect and confirm there is no duplicate central effect. Record the actual recovery point and time for owner review.

## 4. Required Human Inputs Before Pilot

Obtain actual counter specifications, approved role and offline-session policies, sanitized import examples, backup ownership and acceptable recovery targets. Resolve cross-branch return behavior and legal/billing requirements before enabling affected real workflows. See [business decisions](BUSINESS_DECISIONS.md).