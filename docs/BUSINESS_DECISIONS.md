# Business Decisions and Discovery Checklist

**Status:** Open for owner and staff confirmation, except the decisions in §7. This document records questions, not final policy. Default authorization must deny actions that have not been explicitly granted. Do not treat illustrative examples as shop rules.

## 1. Confirmed Context

- Two branches in Pune, approximately 100 customers daily across both, and one billing counter per branch.
- The branches share a GST registration and have barcode scanners and printers. GST invoicing was approved for development on 2026-11-28 (§7). Barcode scanning was added to the demo on 2026-11-24 (keyboard-wedge scanners: billing, receiving, transfers, inventory lookup); production use awaits the hardware details below.
- Each counter must support billing without internet. Windows 10 or Windows 11 is expected, but actual editions and hardware are not confirmed.
- The demo will be followed by a production system. Product AI priorities are a business assistant, anomaly alerts and assisted product entry.

## 2. Branch and Hardware Inventory

| Item | Branch A | Branch B | Status |
| --- | --- | --- | --- |
| Actual branch name / location | SAIRAJ MOBILE STORE & ELECTRONICS, Laxmi Tara Complex, Shop No. 1 & 2, Near Mayureshwar Ganesh Temple, Hinjewadi Rd., Dange Chowk, Thergaon, Pune 411033 (from the shop's paper bill, 2026-11-28) | Unknown | Same address as Branch A, per requester 2026-11-28 | Both branches share one GSTIN and address; invoice series `A` and `B` keep their numbers apart. |
| Windows version, edition and update support | Unknown | Unknown | Record from each counter |
| CPU, RAM, free disk and architecture | Unknown | Unknown | Record from each counter |
| Internet connection and typical outages | Unknown | Unknown | Discuss with staff |
| UPS, backup destination and operator | Unknown | Unknown | Confirm before pilot |
| Scanner and printer models / connection | Unknown | Unknown | Needed to test scanning: model, USB or Bluetooth, keyboard mode, Enter suffix, and whether products carry manufacturer barcodes or shop-printed labels |

Branch A and Branch B are placeholders, not actual shop names. Record measurements and check Electron startup, memory and responsiveness against agreed targets on both counters; do not invent targets before discovery.

## 3. Role and Approval Matrix

`Proposed` means drawn from existing planning assumptions and requires owner approval; `Decide` means no policy has been agreed. Access always remains limited by assigned branch and explicit effective permission. Do not enable a `Decide` action by default.

| Action | Owner | Manager | Cashier | Confirmation needed |
| --- | --- | --- | --- | --- |
| View branch inventory | Both branches, proposed | Assigned branches, proposed | Assigned branch, proposed | Confirm scope and cost visibility |
| Manage users and registered devices | Proposed | No by default | No by default | Confirm who can revoke or restore access |
| Create/edit product and price | Proposed | Decide | No by default | Confirm approval and price-change timing |
| Create purchase order / receive stock | Proposed | Decide | No by default | Confirm direct receiving and supplier workflows |
| Make sale | Proposed | Decide | Assigned branch, proposed | Payment methods decided (§7); void policy still open |
| Apply discount | Decided (§7) | Decided (§7) | Decided (§7) | Superseded 2026-11-28: any role that can sell, any amount, always recorded |
| Process return / refund | Decide | Decide | Decide | Set limits, conditions and branch rules |
| Adjust stock | Proposed | Decide | No by default | Set reasons, approvals and audit review |
| Dispatch / receive transfer | Proposed | Decide | No by default | Confirm roles and discrepancy resolution |
| View reports / export | Decide | Decide | Decide | Confirm cost and personal-data access |
| Use AI on authorized data | Decide | Decide | Decide | Confirm branch scope and approved inputs |

## 4. Workflow Questions

1. Can an item be returned at a branch other than the original sale branch? If yes, how is the original sale found offline, which counter records the return, and how are cumulative return limits enforced while branches are disconnected? This requires an explicit design decision before implementation.
2. Which payment methods and split payments are accepted? Who may cancel a sale, change a price, give a discount or issue a refund, and under what limits?
3. Are serial numbers or IMEIs required for each product type? How are warranty, damaged returns and supplier returns handled?
4. Must receiving always reference a purchase order? How are over-deliveries, shortages, cost changes and product variants approved?
5. Who dispatches and receives transfers? How are missing or damaged units investigated and resolved?
6. What reports, valuation method, opening balances and import fields does the shop require? Ask for sanitized sample product, order and receipt data; never commit customer or payment information.

## 5. Offline and Recovery Decisions

| Decision | Status | Why it matters |
| --- | --- | --- |
| Offline session duration and renewal | Proposed 2026-11-28: 24 hours after last online sign-in (owner sign-off pending) | An expired cached authorization blocks protected work until online renewal. |
| Sync-error owner and escalation | Decided 2026-11-29: the owner is alerted by email and may resolve every sync issue (§7) | Rejected operations must remain visible and be reconciled without silent loss. |
| Transfer before dispatch is synced | Defined boundary | Destination must wait until it has the dispatch; staff procedure and messaging still need agreement. |
| Offline cross-branch returns | Unknown | Global remaining returnable quantity cannot be safely assumed while branches are disconnected. |
| Backup frequency, location and restore owner | Unknown | Defines actual recovery point after local device failure. |
| Recovery time and data-loss tolerance | Unknown | Needed to choose backup cadence and pilot exit targets. |
| Catalog and price update timing | Unknown | Counters need a defined version boundary; finalized sales retain original prices. |

## 6. AI, Compliance and Signoff

Confirm which users may ask business questions, view anomaly alerts and approve AI product drafts. Choose provider, region, costs, privacy terms and retention before sending real data. Consult qualified advisers about privacy and billing requirements before production use; the current scope does not provide GST-compliant invoices.

Record each final decision with owner, date, rationale and any change to the [PRD](PRD.md), [software requirements](SOFTWARE_REQUIREMENTS.md), [architecture](ARCHITECTURE.md) and [tests](TEST_AND_ACCEPTANCE.md). Do not use this checklist as evidence that a policy has been approved.

## 7. Recorded Decisions

| Date | Decision | Source | Effect |
| --- | --- | --- | --- |
| 2026-11-28 | Owner approved moving from demo to production development. | Owner, relayed by the requester | Milestone 3 work begins. The Windows proof-of-concept gate (Milestone 2) still applies before rollout. |
| 2026-11-28 | The `Proposed` column of the §3 role matrix is approved as written. Every `Decide` cell stays denied. | Confirmed by the requester in a development session; owner sign-off pending | Enforced in `src/domain/permissions.ts`. |
| 2026-11-28 | Offline session lasts 24 hours from the last online sign-in. | Confirmed by the requester in a development session; owner sign-off pending | `OFFLINE_SESSION_MS`. The counter also refuses sales when its clock is earlier than the last time it recorded; a clock moved back while the app is closed and before any sale is not detected. |
| 2026-11-28 | The requester will install test builds on both Windows counters this week. | Requester | Hardware details in §2 to be recorded then. |
| 2026-11-28 | Cashiers sign in at the counter by tapping their name and entering a 6-digit PIN. | Confirmed by the requester in a development session; owner sign-off pending | `src/auth/pin.ts`, `src/counter/auth.ts`. PINs are stored as salted scrypt hashes. |
| 2026-11-28 | **Go-live blocker:** protect PIN hashes and the counter database at rest (for example a device key via Electron `safeStorage` / Windows DPAPI). | Engineering | A copied counter database lets 6-digit PINs be guessed offline in hours. The on-screen lockout does not prevent this. |
| 2026-11-28 | Proposed: 5 wrong PINs lock that user on that counter for 5 minutes. There is no manager override yet; the user waits or signs in online. | Engineering proposal; owner to confirm | `MAX_PIN_ATTEMPTS`, `LOCKOUT_MS`. |
| 2026-11-28 | Payment methods: cash, UPI and card. One method per bill; no split payments. | Confirmed by the requester in a development session; owner sign-off pending | Cash records amount received and change. UPI and card are confirmed manually by the cashier; no automatic confirmation (out of scope). |
| 2026-11-28 | Local development PostgreSQL via Homebrew, fictional data only. | Requester | Needed for the central service. Not a hosting decision. |
| 2026-11-28 | **GST invoicing approved for development** (previously deferred). | Requester; owner sign-off pending | Rules (GSTIN, HSN codes, rates, invoice numbering, B2B handling, e-invoicing applicability) must come from the shop's chartered accountant before real use. Real shop details to come from the shop's existing bill. |
| 2026-11-28 | Store customer WhatsApp numbers with bills. | Requester; owner sign-off pending | Personal data: needs recorded consent, a stated purpose, deletion on request and limited access (DPDP Act 2023). Policy details pending. |
| 2026-11-28 | Invoice identity from the shop's paper bill: SAIRAJ MOBILE STORE & ELECTRONICS, proprietor Nilesh R. Ghewade, mobile 9527405405, GSTIN 27DLLPG6565H1ZO (check character verified; state 27 = Maharashtra, so local sales use CGST + SGST). Printed terms: service only at authorised service centres; only company guarantee; no warranty for water, sewage and breakage; goods once sold will not be taken back or exchanged. | Requester (photo of bill no. 1782) | Real business identity, used only in invoice configuration, never in test fixtures. The printed no-return term conflicts with the planned returns workflow; see §4 Q1 and confirm. The bill records IMEI numbers, so serial tracking (FR-21) applies to phones. |
| 2026-11-28 | Catalog prices exclude GST; GST is added at billing. | Requester; owner sign-off pending | Per line: taxable = rate × qty − discount; CGST and SGST are each half the GST rate, rounded half-up to the paisa per line. No rupee round-off. Rounding to be confirmed by the shop's accountant. |
| 2026-11-28 | Invoice numbers: a new consecutive series per branch per financial year, e.g. `A/2026-27/0001`. Paper bill book stops on go-live day. | Requester; owner sign-off pending | Financial year from the sale date in India time (April to March). Numbers are assigned inside the sale transaction, so a failed sale leaves no gap. |
| 2026-11-28 | Exchanges allowed (printed "no return/exchange" term to be reworded). Exchange rules still to be defined. | Requester; owner sign-off pending | Not implemented yet. |
| 2026-11-28 | Discounts: any signed-in role that can sell may give a line discount of any amount. | Requester; owner sign-off pending | Every discount is recorded in the sale, audit log and sync record. Supersedes the `Decide` cell for discounts in §3. |
| 2026-11-28 | Branch B uses the same address as Branch A. "SP" on the paper bill means selling price. | Requester | Invoice header is identical for both branches; only the invoice series prefix differs. |
| 2026-11-29 | Email bills (PDF plus text) to customers through Brevo. The address is typed per send and never stored. | Requester; owner sign-off pending | Sends the customer's email and bill to Brevo (a third-party processor): DPDP sign-off needed before real customers. Only the fact of sending is audited (`bill.emailed`). **Go-live blocker:** the Brevo key sits in the counter's `.env` (development only; packaged builds have no email) until sending moves to the central server. |
| 2026-11-29 | Counter bills are marked "TEST BILL – NOT VALID" (never "Tax Invoice") until test mode is switched off at go-live, after the accountant approves a sample. Deleting a customer removes their stored mobile and consent; the name printed on past bills stays for GST records. The printed term "no return/exchange" now reads "Goods once sold will not be taken back. Exchange as per shop policy." | Engineering, following requester decisions | Owner to confirm the reworded term. Assumed SP = price before GST and the paper bill's Rate = GST % (unconfirmed). |
| 2026-11-29 | Products are identified by the manufacturer barcode already on the box; the shop prints no labels. Products without a barcode are added by name and found by search. | Requester | Counter migration 4 adds `product_barcodes`. A phone IMEI (15 digits, Luhn-valid) is refused as a product barcode so each phone unit does not become its own product. |
| 2026-11-29 | **Temporary deviation from [architecture](ARCHITECTURE.md) §2:** until the central catalog exists, the counter itself creates products and receives stock. | Engineering | SKUs carry the branch code (`A-000001`) so counters never collide. The same box added at both branches becomes two products until the server merges them by barcode. Every change is an ordered outbox operation for later sync. |
| 2026-11-29 | Adding products, linking barcodes and receiving stock are owner-only (approved role matrix). A cashier can scan and sell; an unknown barcode tells them to ask the owner. | Approved matrix §3 | Ask the owner whether a manager or cashier should also receive stock. Not built: correcting a wrong receipt (stock adjustment), purchase cost and valuation, per-unit IMEI tracking. |
| 2026-11-29 | Stock valuation: weighted average cost per branch. Purchase cost is entered before GST, as on the supplier's GST bill. | Requester; owner sign-off pending | Sales and stock removals are costed at the average at that moment. Accountant to confirm. |
| 2026-11-29 | Phones are tracked per unit by IMEI: scanned when received and when sold; the IMEI prints on the bill. | Requester; owner sign-off pending | Supersedes "Decide" for serial tracking (§4 Q3) for phones. Dual-SIM phones keep both IMEIs on one unit. |
| 2026-11-29 | Stock corrections: owner and manager, reason required (damaged, lost/stolen, counting correction, wrong entry, other with a note). Corrections are new ledger entries; nothing is erased. | Requester; owner sign-off pending | Supersedes the "Decide" cell for managers adjusting stock in §3. |
| 2026-11-29 | Purchase costs and stock value are visible to the owner only (default deny until §3 "cost visibility" is decided). | Engineering default | `stock.value` permission. Accountant to confirm weighted average for IMEI-tracked phones versus each phone's own cost, and the rounding. |
| 2026-11-29 | Each IMEI-tracked phone is valued at its own purchase cost (specific identification); other products stay on weighted average. Phone products store 1 or 2 IMEIs per phone (most are dual SIM, with both IMEI barcodes on the box). | Requester; owner sign-off pending | Counter migration 6. Accountant to confirm the mixed method. A receipt line has one cost, so phones bought at different prices go on separate receipts. |
| 2026-11-29 | The owner can edit a product's name, price, GST %, HSN, barcodes and IMEI tracking (tracking only at zero stock). Past bills keep their original snapshot; a price or GST change starts a new price version, and a sale built on an old version is refused. | Requester | Every edit is logged (append-only) and queued for sync. |
| 2026-11-29 | Scanner: any keyboard-mode (HID) scanner, USB, Bluetooth or 2.4 GHz, set to send Enter after each scan. Scans are recognised by content (8+ digits), so slow wireless scanners work; GS1 2D codes are read for the product GTIN. A Test scanner screen checks a new scanner. | Requester (model not chosen) | Buying checklist: 2D imager, USB HID keyboard mode, Enter suffix, US keyboard layout. |
| 2026-11-29 | While a counter is in test mode (no central server yet), the 24-hour offline sign-in limit is not enforced. It applies again automatically when test mode is switched off at go-live. PINs and lockout are unchanged. Trade-off: the daily limit also capped offline PIN guessing (about 1,440 per day); in test mode guessing is unbounded over time. | Requester | Lets test builds on the branch laptops keep working beyond a day. `isSessionValid` skips the limit only for an actor signed in on a test-mode counter. |
| 2026-11-29 | First-run setup on the counter picks Branch A or B and creates the owner, until the central server provisions counters and staff. Setup runs once per counter and cannot reassign the branch. | Requester (steps 1–4 of the rollout) | Unsigned x64 + ARM64 test installer; see [Windows test install](WINDOWS_POC.md). Adding cashier/manager accounts is not built yet. |
| 2026-11-29 | **Sync rejections (D1):** an operation the server cannot trust (wrong device or branch, malformed or unknown type or version, sequence gap or reuse, an operation ID resent with different contents) **pauses** that counter's sync queue and opens one reconciliation issue. Nothing after it is applied until the owner resolves it. A business anomaly in work the counter already committed (for example a reused invoice number) is **accepted, recorded and flagged** for reconciliation, and the queue moves on. Nothing is discarded. | Requester accepted the engineering recommendation ([sync plan](SYNC_PLAN.md) §4.3); owner sign-off pending | A revoked or unauthenticated device is refused outright and stops syncing. The counter keeps billing while paused. Who is alerted and resolves issues is still open (D2, §5). Built in `src/server/sync.ts`. |
| 2026-11-29 | **Test bills (D4):** test-mode bills already on the branch laptops sync to the server, marked as test, and are excluded from reports. Both counters are wiped before go-live, so real invoice numbering restarts at 0001; each wiped counter then enrols as a new device and the test device is retired (same procedure as D3), because its sequence also restarts at 1. | Requester accepted the engineering recommendation ([sync plan](SYNC_PLAN.md)); owner sign-off pending | Stored with `sale.test_bill = true` as normal applied sales, not as reconciliation issues. Invoice numbers are not unique centrally, so real bills after the wipe do not collide with test history. The server stores no customer details, and the counter's sync client (step 2) removes them before sending until D6. |
| 2026-11-29 | **Temporary counter connection (until enrolment codes, slice 4):** the owner connects a counter in its header (Connect to server) with a connection code printed by `npm run sync:register-device` for that counter's device ID. The code is checked with the server (device accepted, same branch) before it is saved. The device secret is stored encrypted with the OS key store (Windows DPAPI) and never in plain text; without OS encryption the counter refuses to connect. | Engineering, following the step 2 plan | Owner only (`users.manage`). Codes can be reissued with `--rotate`, which stops the old one. Replaced by one-time enrolment codes in slice 4. |
| 2026-11-29 | **Proposed:** while a counter is in test mode it may sync over plain `http://` to this computer or a private shop-network address (10.x, 172.16–31.x, 192.168.x), so the branch laptops can test against a development server. Go-live counters require `https://`. | Engineering default; owner to confirm | The device secret crosses the shop network unencrypted during testing; use fictional data only. `parseConnectionCode` in `src/counter/sync-connect.ts`. |
| 2026-11-29 | **Interim sync reconciliation (D2 still open):** sync problems are listed with `npm run sync:issues` and closed with `npm run sync:resolve`, which records who resolved each one, when and why. Resolving a paused counter resumes it; there is no way yet to skip a counter's change. | Engineering stand-in until the owner web app (slice 5) | Still to decide (D2): who is alerted, how (daily summary?), and who may resolve. A business anomaly (for example stock below zero centrally) is recorded and flagged, never refused. |
| 2026-11-29 | **Sync problems are alerted to the owner (D2).** The test laptops have no test build installed yet; they will get a fresh build. | Requester | The owner may resolve every sync issue (requester, 2026-11-29). Alerts are by email (requester, 2026-11-29): one when a counter pauses, plus a 09:00 India-time summary while issues are open (engineering default for the timing). The owner's address is a server setting (`OWNER_ALERT_EMAIL`), never in code or logs. Until then, issues are listed and resolved with the interim server commands. |
