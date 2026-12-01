# Business Decisions and Discovery Checklist

**Status:** This register contains confirmed decisions, owner answers and open items. Unless expressly marked for verification, owner answers define current policy. Default authorization must deny actions that have not been explicitly granted. Do not treat illustrative examples as shop rules.

## Owner Answers (2026-12-01)

These owner-provided answers supersede conflicting earlier statements, recorded decisions, proposals and current workflow code, including applicable open questions and proposed permissions below. They describe intended business behavior, not a legal/tax compliance determination. Accountant or qualified-adviser sign-off remains mandatory where noted.

### Returns and Phone Disposition

- Proposed customer wording: "Exchange or Credit Note within 7 days for manufacturing defects or unopened items with original tax invoice and intact packaging. No cash refunds unless approved by management." A qualified adviser must review the wording and applicable consumer-law obligations before printing.
- Requests at the selling branch must be within 7 days of invoice date. After 7 days, branded phones/electronics go to the manufacturer's authorized service center under warranty. Require original invoice, box/accessories/manuals, intact seals, and no physical/liquid/customer-induced damage.
- Store Manager or Owner approval via manager override/PIN is required. Cashiers cannot process standalone returns. Returns are accepted only at the original selling branch.
- Record exact returned amount, tax reversal, and intended payout method (cash, UPI/bank transfer, store credit note). The app does not execute payments. Cash refunds require management approval.
- Scan and match every returned IMEI to its original sale. The unit enters Returned/Quarantine, never sellable stock. A Manager or authorized In-House Technician inspects and assigns sealed/unactivated resale, Open-Box/Demo SKU (opened/activated but defect-free), RMA/Service (brand DOA/repair), or scrap/write-off (Owner approval). Audit inspection evidence and every state transition.
- In-House Technician is a distinct application role, as specified in Additional Owner Answers.

### Transfers

- Inventory Staff prepare transfers; the Sending Store Manager approves and dispatches. Dispatch creates a Stock Transfer Memo/Delivery Challan. Confirm E-Way Bill applicability and any threshold with the accountant/qualified adviser; do not hardcode a statutory rule from this note.
- Dispatch moves stock to In-Transit, not destination sellable stock. Receiving Store Manager physically counts, inspects and confirms. Scan each tracked IMEI at dispatch and receipt; missing/mismatched IMEIs block completion.
- Receiving Manager records exact missing/damaged quantities. Both managers investigate within 24 hours using available CCTV, runner/courier logs and tamper seals. Owner approves recovery, insurance claim or write-off; Accountant posts the resulting financial entry. Never silently adjust a discrepancy.
- Inventory Staff is a distinct application role. Define RMA/Service and In-Transit stock locations before implementation.

### Suppliers and Purchasing

- Normal GRNs reference an approved PO. Direct GRN/Spot Purchase requires Manager/Owner override and supplier invoice attachment.
- Supplier fields: legal/trade names, GSTIN, state/place of supply, PAN, billing/dispatch addresses, contact person, phone/email, bank account/IFSC/bank name, payment terms, and authorized-brand/distributor tag. Restrict and protect bank details.
- Block over-delivery unless Owner approves a PO amendment. Short delivery records only received quantity and leaves the balance Backordered; Short-Close only after supplier confirms it will not be fulfilled.
- Flag PO/invoice price mismatch. Auto-accept only when both the per-unit difference is <=₹2 and invoice total difference is <=₹10; otherwise Manager/Owner PIN approval is required before stock becomes sellable. Accountant confirms the ledger/accounting treatment.
- Manager/Owner may cancel a zero-receipt PO with a reason. Partially received POs are Short-Closed, never deleted.
- Never silently edit posted costs. Correct via Debit Note/Purchase Return or Accountant-approved Cost Adjustment Voucher with Owner sign-off and audit trail.
- Reject GRNs with missing/zero unit cost. Phone cost is actual landed cost per IMEI; ordinary goods use moving weighted-average cost per branch. Accountant must define landed-cost components/allocation, rounding and revaluation entries.

### Catalog and Inventory Controls

- CSV is UTF-8 `.csv`, with mandatory validation preview, add/update by SKU, and row-level added/updated/error results. Import atomicity remains an explicit choice shown before execution under FR-03; it is not newly decided here. It never overwrites stock balances.
- Columns: SKU/Item Code, Product Name, Brand, Category, Sub-Category, Barcode/EAN, HSN Code, GST Rate (%), IMEI Tracked (Yes/No), Unit of Measure, Purchase Cost (Excl. Tax), MRP, Selling Price, Branch Reorder Level, Status (Active/Inactive).
- Reject duplicate SKU/barcode values in-file or in catalog, identifying rows. With stock/history, lock SKU, IMEI tracking, UOM, HSN and GST rate. CSV cannot deactivate/archive an item with stock.
- Core categories: Smartphones & Feature Phones; Tablets, Laptops & Wearables; Audio & Smart Accessories; Chargers, Cables & Power Banks; Cases, Covers & Screen Protectors; Peripherals & Small Electronics.
- Reorder levels are per branch/SKU. The initial seeded defaults and Owner override are specified in Additional Owner Answers.
- Only Owner may soft-archive. Block while any branch has on-hand or in-transit stock, or an open PO for the item.

### Billing, Recovery and Data Handling

- Before live billing, Accountant signs off in writing on printed/PDF invoices from both branches: HSN, taxable amount, CGST/SGST vs IGST for interstate B2B, discounts/exchanges, customer GSTIN capture, branch GSTIN/address, IMEI lines, receipt terms and numbering. Owner requests `BR1/26-27/00001` / `BR2/26-27/00001` invoice series, `CN1`/`CN2` credit-note series and `TR1`/`TR2` transfer series. Confirm statutory format/length with Accountant/adviser.
- Windows 10/11 Pro, SSD, at least 8 GB RAM and UPS targets: scan-to-cart <500 ms, invoice commit/print trigger <2.5 s, cold startup and daily Z-report <5 s. Validate on actual devices; production print/Z-report paths are not yet established.
- Software/IT Vendor owns encrypted cloud snapshots every 15 minutes or faster. Store Manager checks backup status and the encrypted local Z-Close backup daily. RTO <2 hours during business hours; cloud RPO <=15 minutes; committed offline bills must have zero loss after reconnect. Test device-loss recovery for local committed data.
- Managers escalate sync alerts immediately and may continue offline. IT/Software Support resolves technical conflicts within 2 hours; Inventory Lead confirms no pending sync queue at close. Store Manager performs daily IMEI and cash/UPI tender reconciliation; high-shrinkage accessories get weekly/monthly cycle counts; Owner and Accountant sign quarterly/annual physical audits.
- Retain tax invoices, credit notes and IMEI warranty logs for the requested 8 years, subject to tax/privacy review. Marketing requires explicit opt-in; transactional bill/warranty messages are fulfillment. Send only through verified business domain/WhatsApp Business. Customer-list exports are Owner-only.
- No raw customer PII or confidential supplier margins to public/consumer AI. Enterprise AI requires approved zero-retention/no-training terms. Only minimized/anonymized data may be considered after Owner/privacy review.

### Additional Owner Answers (2026-12-01)

These answers supersede earlier proposals in this document, including the three-role permission matrix, unlimited cashier discounts, previous reorder examples, and `A`/`B` invoice-series examples. Statutory/tax correctness and the offline invoice-numbering design still require professional sign-off.

#### Role Permissions

Branch assignments constrain every branch-level action. "No" means denied; the role grants are:

| Role | View costs/margins | Edit catalog/prices | Create PO/receive GRN | Approve transfers | Adjust stock/write-off | Update returned IMEI | Void sales/approve returns | AI/bulk export |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Cashier | No | No | No | No | No | Scan only | Cart cancel only | No |
| Technician | No | No | No | No | No | Quarantine triage | No | No |
| Inventory Staff | No | No | Draft GRN only | Pick/pack only | No | No | No | No |
| Inventory Lead | No | No | Yes, within PO | Yes | Capped cycle count | No | No | No |
| Catalog Admin | No | Yes | No | No | No | No | No | No |
| Store Manager | Assigned branch | No | Yes, including Spot GRN | Yes | Approve variances | Yes | Same-day void and returns | No |
| Accountant | All | No | View/audit only | View only | Cost revaluation only | No | Audit Credit Notes | No |
| Owner | All | Yes, including archive | Yes, full override | Yes | Yes, including write-offs | Yes | Yes, full override | Yes |

Implement these as effective permissions (role defaults plus branch scope); Owner is the only role with customer bulk export. Cashier cart cancellation is pre-invoice and consumes no invoice number. Accountant PIN authorization is required for cost revaluation; Store Manager or Owner PIN is required for same-day voids and above-tolerance GRNs. Define Inventory Lead's numeric cycle-count cap before UAT.

#### Branch Configuration and Numbering

- Configure `BR1` as Branch 1 (Main/Flagship) and `BR2` as Branch 2 (Secondary). Keep `branch_code`, `display_name`, `legal_name`, `gstin`, `address`, and `state_code` as tenant configuration editable before UAT, not constants in application code.
- Requested formats: tax invoice `BR1/26-27/00001` / `BR2/26-27/00001`; credit note `CN1/26-27/00001` / `CN2/26-27/00001`; transfer challan `TR1/26-27/00001` / `TR2/26-27/00001`; internal GRN `GRN1/26-27/0001` / `GRN2/26-27/0001`. Sequences are branch- and financial-year-specific, reset each April 1, non-editable, never reused after void, and intended to be gapless. Accountant/qualified adviser must verify statutory format/length before live documents.
- Owner proposes offline-created bills to use temporary references, then map sequentially to official numbers on FIFO sync. This is a blocking invoice-design question: obtain Accountant approval for what is printed/issued offline and how the official number is assigned before changing the current immutable invoice-number behavior.

#### Purchasing, Catalog and Stock

- Price variance auto-accepts only if both absolute variance per unit is at most ₹2.00 and total invoice variance is at most ₹10.00. Log every variance to `purchase_price_variance`. Exceeding either cap sets GRN `PENDING_APPROVAL`; require Store Manager/Owner PIN before stock is sellable.
- `branch_reorder_config` is keyed by `(branch_id, sku_id)`. Seed defaults: high-turn accessories 15 units; budget/mid-tier smartphones 4 units; flagship phones/tablets/laptops 1 unit, or 0 for order-on-demand SKUs. Owner can configure by branch/SKU.
- Once `stock_on_hand > 0` or any transaction history exists, hard-lock `sku_code`, `is_imei_tracked`, `unit_of_measure`, `hsn_code`, and `gst_rate`. Change HSN/GST slab by archiving the old SKU after stock reaches zero and creating a new SKU.
- Audit-log edits to product name, brand, category, subcategory, MRP, selling price, reorder level and barcode. Only Owner may archive (`status = ARCHIVED`); require on-hand, in-transit and open-PO quantities to be zero across all branches.

#### Checkout, Authentication and Catalog Versioning

- Confirm the 24-hour offline sign-in expiry from the last successful online authentication. If expired while offline, block new sign-ins but preserve all queued offline invoices for later sync. Store cached session credentials encrypted locally.
- Payment tender is one of Cash, UPI or Card; no split tender in v1.0. UPI/Card transaction reference/UTR is optional.
- Manual discounts are configurable by role: Cashier 0%; Store Manager up to 10% of line/bill value; Owner up to 100%. This supersedes the earlier unrestricted-discount decision.
- Cashier may discard an unbilled cart without consuming a number. Invoice void is permitted only on the same calendar date before Day-End Z-Close, with Store Manager/Owner PIN and mandatory reason. Mark VOID, reverse stock/IMEI to available, and retire the number permanently. After day-end, no void: use Return + Credit Note.
- Price changes apply immediately to newly created carts. Active/parked carts revalidate on resume/checkout and prompt on price change. Invoice lines snapshot selling price, cost at sale, HSN and GST. Append every price change to `catalog_price_history` with SKU, old/new MRP and selling price, actor and timestamp.
- Customer WhatsApp is optional on a bill and retained with invoice records for the Owner-requested 8 years for transactional invoice/warranty/service fulfillment. `marketing_opt_in` defaults false and can be revoked independently. Confirm the retention period and consent/deletion treatment with privacy/tax advisers.

#### Tax, Costing, Retention and AI Gates

- Make tax formulas and legal text configurable for UAT. Calculate CGST+SGST when branch state matches place of supply and IGST otherwise; validate 15-character customer GSTIN on B2B bills and print IMEI under serialized lines. Prompt for E-Way Bill when invoice/transfer challan exceeds configurable threshold, default ₹50,000; accountant/adviser must verify applicability and threshold. Configure receipt footer per branch with the proposed 7-day policy.
- Landed unit cost = base unit price - trade discount + proportional invoice-level freight/insurance, excluding recoverable GST input tax credit. Compute unit costs at `DECIMAL(12,4)`; round accounting totals to two decimals using HALF_UP; post fractional-paisa differences to a Rounding Adjustment account. Accountant signs off before use.
- Owner requests soft-delete and cold-storage archival for financial, inventory, audit and customer-bill records for 8 years after financial-year close. Confirm statutory retention and reconcile this with append-only audit/ledger requirements before implementing deletion/archive behavior.
- `ENABLE_AI_FEATURES=false` by default. Before any external enterprise AI request, redact customer names, phone/WhatsApp numbers, addresses, GSTINs and supplier names. Require approved zero-retention/no-training endpoints; no public AI with PII or confidential supplier margins.

#### Hardware, Backup and Operations

- Maintain a readiness registry for `counter_id`, `branch_id`, Windows build, CPU/RAM/SSD, UPS, scanner and printer models. On target Windows 10/11 Pro hardware: scan-to-cart under 500 ms; invoice commit/print trigger under 2.5 seconds; cold startup and daily Z-report under 5 seconds.
- Automated encrypted cloud snapshots every 15 minutes or faster; generate an encrypted local backup at Day-End Z-Close. Verify cloud RPO <=15 minutes, RTO <2 hours and zero committed offline bill loss after reconnect.
- Persist offline bills in an encrypted SQLite queue with temporary references; on FIFO sync map to official BR1/BR2 sequence. Keep this mapping blocked on the invoice-design sign-off above. Validate with a simulated network-disconnect and restore drill before launch.

## 1. Confirmed Context

- Two branches in Pune, approximately 100 customers daily across both, and one billing counter per branch.
- The branches share a GST registration and have barcode scanners and printers. GST invoicing was approved for development on 2026-11-28 (§7). Barcode scanning was added to the demo on 2026-11-24 (keyboard-wedge scanners: billing, receiving, transfers, inventory lookup); production use awaits the hardware details below.
- Each counter must support billing without internet. Windows 10 or Windows 11 is expected, but actual editions and hardware are not confirmed.
- The demo will be followed by a production system. Product AI priorities are a business assistant, anomaly alerts and assisted product entry.

## 2. Branch and Hardware Inventory

| Item | Branch A | Branch B | Status |
| --- | --- | --- | --- |
| Actual branch name / location | BR1: Branch 1 (Main/Flagship); legal/display identity from shop bill | BR2: Branch 2 (Secondary); actual legal/display identity and address to be entered | BR1/BR2 mapping confirmed 2026-12-01 | Configure branch_code, display/legal name, GSTIN, address and state code per tenant. Accountant/adviser confirms statutory numbering format. |
| Windows version, edition and update support | Expected Windows 10/11 Pro; exact build to record | Expected Windows 10/11 Pro; exact build to record | Verify supported edition/build on each counter |
| CPU, RAM, free disk and architecture | Unknown | Unknown | Record from each counter |
| Internet connection and typical outages | Unknown | Unknown | Discuss with staff |
| UPS, backup destination and operator | Unknown | Unknown | Confirm before pilot |
| Scanner and printer models / connection | Unknown | Unknown | Needed to test scanning: model, USB or Bluetooth, keyboard mode, Enter suffix, and whether products carry manufacturer barcodes or shop-printed labels |

Branch A and Branch B are placeholders, not actual shop names. Record measurements on both counters and validate them against the provisional performance targets in Owner Answers; those targets have not yet passed hardware testing.

## 3. Role and Approval Matrix

The role matrix under Additional Owner Answers is authoritative and supersedes the earlier three-role/proposed-permission table. All actions are branch-scoped unless the matrix explicitly grants cross-branch visibility. The remaining role-related configuration is the Inventory Lead cycle-count cap; statutory and accounting approval gates are listed in the owner answers.

## 4. Workflow Questions

1. Return window, branch, approval and IMEI disposition are defined. Qualified-adviser review of customer wording and statutory/tax treatment remains required.
2. Payment tenders, discount caps, cart cancellation, void window and price revalidation are defined. Confirm that configurable role caps and settings are included in UAT.
3. IMEI workflow and phone disposition are defined; confirm whether any non-phone products also require serial tracking.
4. PO/GRN variance caps and reorder defaults are defined. Accountant must approve landed-cost accounting, rounding and the adjustment account; supplier invoice attachment mechanism must be implemented.
5. Transfer roles and discrepancy handling are defined. Accountant/adviser must verify E-Way Bill applicability/threshold and statutory numbering, including offline document issuance.
6. Catalog fields, hard locks, categories and branch reorder defaults are defined. Prepare and approve sanitized opening-balance import data.

## 5. Offline and Recovery Decisions

| Decision | Status | Why it matters |
| --- | --- | --- |
| Offline session duration and renewal | Confirmed 2026-12-01: 24 hours from last successful online authentication | Expired offline sessions block new sign-ins while preserving queued invoices for reconnect. |
| Sync-error owner and escalation | Owner answers 2026-12-01: Managers escalate immediately and may continue offline; IT/Software Support resolves technical conflicts within 2h; Inventory Lead confirms empty queue at close | Rejected operations remain visible; financial resolution follows the designated Owner/Accountant approval path. |
| Transfer before dispatch is synced | Defined boundary | Destination must wait until it has the dispatch; staff procedure and messaging still need agreement. |
| Offline cross-branch returns | Closed: returns only at original branch | As specified in Owner Answers; no cross-branch offline return flow is permitted. |
| Backup frequency, location and restore owner | IT Vendor owns encrypted cloud snapshots every 15 minutes or faster; Manager checks encrypted local Z-Close backup daily | Test backup health and restoration. |
| Recovery time and data-loss tolerance | Owner targets: RTO <2h; cloud RPO <=15m; zero loss of committed offline bills after reconnect | Demonstrate with recovery drills, including device-loss handling for locally committed data. |
| Catalog and price update timing | Confirmed 2026-12-01: new carts use latest price; active/parked carts prompt after revalidation | Invoice snapshots remain immutable; all price edits are audited. |

## 6. AI, Compliance and Signoff

AI tools and bulk export are Owner-only under the new permission matrix. No public-AI use of customer PII/confidential margins; enterprise endpoints require approved zero-retention/no-training terms and PII redaction. GST/tax formulas and legal text require Accountant/adviser sign-off before live billing.

Record each final decision with owner, date, rationale and any change to the [PRD](PRD.md), [software requirements](SOFTWARE_REQUIREMENTS.md), [architecture](ARCHITECTURE.md) and [tests](TEST_AND_ACCEPTANCE.md). Do not use this checklist as evidence that a policy has been approved.

## 7. Recorded Decisions
The entries below are historical. The 2026-12-01 Owner Answers supersede conflicts, including the printed no-return wording, return workflow, branch document-series request, transfer approvals and recovery targets. Tax/legal/accounting verification remains open where explicitly stated.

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
| 2026-11-29 | **Superseded 2026-11-30 by connect-first (below).** First-run setup on the counter picks Branch A or B and creates the owner, until the central server provisions counters and staff. Setup runs once per counter and cannot reassign the branch. | Requester (steps 1–4 of the rollout) | Unsigned x64 + ARM64 test installer; see [Windows test install](WINDOWS_POC.md). Adding cashier/manager accounts is not built yet. |
| 2026-11-29 | **Sync rejections (D1):** an operation the server cannot trust (wrong device or branch, malformed or unknown type or version, sequence gap or reuse, an operation ID resent with different contents) **pauses** that counter's sync queue and opens one reconciliation issue. Nothing after it is applied until the owner resolves it. A business anomaly in work the counter already committed (for example a reused invoice number) is **accepted, recorded and flagged** for reconciliation, and the queue moves on. Nothing is discarded. | Requester accepted the engineering recommendation ([sync plan](SYNC_PLAN.md) §4.3); owner sign-off pending | A revoked or unauthenticated device is refused outright and stops syncing. The counter keeps billing while paused. Who is alerted and resolves issues is still open (D2, §5). Built in `src/server/sync.ts`. |
| 2026-11-29 | **Test bills (D4):** test-mode bills already on the branch laptops sync to the server, marked as test, and are excluded from reports. Both counters are wiped before go-live, so real invoice numbering restarts at 0001; each wiped counter then enrols as a new device and the test device is retired (same procedure as D3), because its sequence also restarts at 1. | Requester accepted the engineering recommendation ([sync plan](SYNC_PLAN.md)); owner sign-off pending | Stored with `sale.test_bill = true` as normal applied sales, not as reconciliation issues. Invoice numbers are not unique centrally, so real bills after the wipe do not collide with test history. The server stores no customer details, and the counter's sync client (step 2) removes them before sending until D6. |
| 2026-11-29 | **Superseded by enrolment codes (slice 4), see below.** **Temporary counter connection (until enrolment codes, slice 4):** the owner connects a counter in its header (Connect to server) with a connection code printed by `npm run sync:register-device` for that counter's device ID. The code is checked with the server (device accepted, same branch) before it is saved. The device secret is stored encrypted with the OS key store (Windows DPAPI) and never in plain text; without OS encryption the counter refuses to connect. | Engineering, following the step 2 plan | Owner only (`users.manage`). Codes can be reissued with `--rotate`, which stops the old one. Replaced by one-time enrolment codes in slice 4. |
| 2026-11-29 | **Proposed:** while a counter is in test mode it may sync over plain `http://` to this computer or a private shop-network address (10.x, 172.16–31.x, 192.168.x), so the branch laptops can test against a development server. Go-live counters require `https://`. | Engineering default; owner to confirm | The device secret crosses the shop network unencrypted during testing; use fictional data only. `parseConnectionCode` in `src/counter/sync-connect.ts`. |
| 2026-11-29 | **Interim sync reconciliation (D2 still open):** sync problems are listed with `npm run sync:issues` and closed with `npm run sync:resolve`, which records who resolved each one, when and why. Resolving a paused counter resumes it; there is no way yet to skip a counter's change. | Engineering stand-in until the owner web app (slice 5) | Still to decide (D2): who is alerted, how (daily summary?), and who may resolve. A business anomaly (for example stock below zero centrally) is recorded and flagged, never refused. |
| 2026-11-29 | **Sync problems are alerted to the owner (D2).** The test laptops have no test build installed yet; they will get a fresh build. | Requester | The owner may resolve every sync issue (requester, 2026-11-29). Alerts are by email (requester, 2026-11-29): one when a counter pauses, plus a 09:00 India-time summary while issues are open (engineering default for the timing). The owner's address is a server setting (`OWNER_ALERT_EMAIL`), never in code or logs. Until then, issues are listed and resolved with the interim server commands. |
| 2026-11-29 | **Restore (D3):** a counter restored from backup re-enrols as a new device; the old identity is revoked, and the counter bills only after checking in online. | Requester accepted the recommendation ([sync plan](SYNC_PLAN.md) §4.5); owner sign-off pending | Prevents reusing invoice numbers the server already holds. Built in the download slice. |
| 2026-11-29 | **Product merges (D7):** the server proposes merges when barcodes match across branches; nothing merges until the owner approves each one. | Requester accepted the recommendation; owner sign-off pending | Built in the download slice. |
| 2026-11-29 | **Owner sign-in (D8):** email + password plus a 6-digit authenticator-app code (TOTP). No self-registration: the owner account is set up from a one-time link made on the server. | Requester accepted the recommendation; owner sign-off pending | Security-sensitive: needs human review. |
| 2026-11-29 | **Price changes (D9):** a central price change reaches counters at their next sync, never in the middle of a bill; a sale built on an older price is refused and the cashier rechecks. | Requester accepted the recommendation; owner sign-off pending | Built in the download slice. |
| 2026-11-29 | **Order change:** the owner web app (sign-in, counters, sync issues, enrolment codes) is built before the download slice, so owner actions happen in the app rather than through server commands. | Requester | Staff management, prices, merges and restore follow in the download slice. |
| 2026-11-29 | **Owner app limits (proposed, owner to confirm):** 5 failed sign-ins lock the account for 15 minutes. Sessions last 12 hours and end after 2 hours without owner activity (automatic page refreshes don't count). After a lockout ends, counting starts again. Passwords need at least 12 characters. Setup links last 24 hours; connection codes last 15 minutes. 10 wrong connection codes from one address block that address for 15 minutes. | Engineering proposal | `OWNER_LIMITS` in `src/server/owner.ts`. |
| 2026-11-29 | **The owner app opens only on the server computer** (or over HTTPS) until hosting adds TLS, so the owner's password and session never cross the shop network unencrypted. Counters still sync over the shop network in test mode. | Engineering default | Lifted when hosting (D5, slice 7) provides HTTPS. |
| 2026-11-29 | **`OWNER_TOTP_KEY` is a secret to back up separately from the database.** Without it the owner's authenticator cannot be checked; the server refuses to start if owner accounts exist and the key is missing. If it is lost, the owner sets up again from a new setup link. | Engineering | Store it like a password, not in the repository. **Go-live:** decide where server secrets are kept (D5). |
| 2026-11-29 | **Counters connect with a one-time code from the owner app** (Counters → Make a connection code). It lasts 15 minutes, works once, and is tied to the branch. `sync:register-device` is removed. | Engineering, per the plan §4.1 | A new code also reconnects an existing counter on the same branch (for example when its stored key can't be read after a Windows account change): it gets a new key and keeps its identity. A revoked counter reconnects as a new counter (replacement, D3). |
| 2026-11-30 | **Staff PINs are set by the owner** in the owner app (Staff page), when adding staff or resetting a PIN, and the owner tells the person. Only the PIN's scrypt hash is stored, and it is downloaded to that branch's counters. | Requester accepted the recommendation; owner sign-off pending | **Widens the at-rest go-live blocker:** PIN hashes now sit on every counter of the branch, and in test mode they cross the shop network over plain HTTP. |
| 2026-11-30 | **A new counter connects first.** The first-run setup screen is replaced by Connect this counter (server address plus the owner's connection code). The branch comes from the code, and staff come from the owner app. The laptop needs to reach the server once at install. | Requester accepted the recommendation | Supersedes first-run setup (2026-11-29). `counter:dev` profiles are still seeded locally for development. |
| 2026-11-30 | **Proposed: a staff record arriving from the server counts as an online sign-in** for the 24-hour offline limit (`online_verified_at` is set when that person's record is downloaded, not on every sync). | Engineering default; owner to confirm | Not enforced in test mode. Before go-live decide whether the 24 hours should run from the last download or from the last online sign-in. |
| 2026-11-30 | **D4 "adopt existing test counters" no longer applies:** no laptops were built before connect-first. | Engineering, from the requester's 2026-11-29 answer | Nothing to migrate. |
| 2026-11-30 | **Proposed: when the owner's central change meets a newer edit made on the counter, the owner's change wins and the overwrite is flagged** (`price_edit_overrode_local_change`) for the owner to check. | Engineering default; owner to confirm | D9 build. Only name, price, GST and HSN can be changed centrally for now; barcodes wait for merges (D7), and IMEI tracking stays a counter change at zero stock. |
| 2026-11-30 | **A central change is applied on the counter in the owner's name** (`owner-app:<owner id>` in the counter's audit and outbox). | Engineering | Needs human review with the other owner-app security work. |
| 2026-11-30 | **Merges (D7) as built:** suggestions come from a shared box barcode across branches. The owner links the pair or marks it "not the same"; nothing merges automatically. Linking groups the products on the server only, and each counter keeps its own SKUs. A pair that differs in IMEI tracking is refused. Undoing a merge is not built. | Engineering, following D7 | Reports (step 5b) will group by these links, and transfers (step 6) will map products through them. |
| 2026-11-30 | **Restore from backup (D3) as built:** a counter counts as restored when the server holds more of its changes than it has. It then refuses bills and stock changes until the owner gives it a new connection code; it re-registers as a replacement, and the old identity is revoked in the same step. Changes the server already has are marked sent, the rest are sent under the new identity, and invoice and product numbering jump past anything the server has seen. Changes made after the backup that the restored counter lost are raised for the owner as `restore_lost_changes`, with a prompt to count stock. | Requester (D3) and engineering | **Not closed:** a restored counter that bills offline before it next reaches the server can still issue invoice numbers the server already has. They are flagged (`invoice_number_reused`) when they sync. Closing this needs the restore tool with backups (step 7). Needs human review (recovery). |
| 2026-11-30 | **Owner reports include test bills for now**, with a visible "Includes test bills (testing)" notice. | Requester | **Go-live checklist:** set `INCLUDE_TEST_BILLS` to `false` in `src/server/reports.ts` when test mode is switched off. |
| 2026-11-30 | **The owner app's assistant (Anthropic) and voice (Sarvam) may use real shop data:** sales figures, product names, prices and stock, plus the owner's questions. Customer names and mobiles never reach the server, so they cannot be sent. | Requester; owner sign-off and the DPDP/AI-provider review ([AI requirements](AI_REQUIREMENTS.md) §5) still to be recorded | Questions and answers are not logged. |
