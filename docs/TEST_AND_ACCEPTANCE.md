# Test and Acceptance Plan

This plan verifies the proposed production system and the separately labeled demo. Requirement IDs refer to [software requirements](SOFTWARE_REQUIREMENTS.md). Test data must be fictional and non-sensitive. Owner-provided performance and recovery targets are provisional acceptance targets and must be measured on approved hardware; statutory and tax behavior requires accountant/qualified-adviser sign-off.

See [delivery plan](DELIVERY_PLAN.md) for concrete given/when/then examples and [sample data](SAMPLE_DATA.md) for fictional fixtures. These scenarios are specifications, not evidence that production tests have already been implemented.

## 1. Functional Test Matrix

| Test | Requirement | Scenario and expected result |
| --- | --- | --- |
| T-01 | FR-01, NFR-03 | Sign in as all eight roles and test every matrix action on allowed/disallowed branches. Denied actions make no mutation; Owner-only archive, AI and bulk export are enforced centrally and offline. |
| T-02 | FR-02, FR-03, FR-24 | Create/edit catalog fields, reject duplicate SKU/barcode, preview add/update CSV, show row-specific errors, execute the explicitly selected atomicity, preserve sale snapshots and prove no stock overwrite. Lock all owner-confirmed structural fields after stock/history. |
| T-03 | FR-04, FR-10 | Receive and adjust stock, verify signed ledger entries and rebuild the balance; reject missing reason and unauthorized adjustment. |
| T-04 | FR-05, FR-06, FR-23 | Receive partial PO, backorder and short-close; block overdelivery without Owner amendment; test zero-receipt cancellation reason, draft GRN role, direct GRN override with invoice, missing/zero cost rejection and price variance approval. Verify supplier fields and partial POs cannot be deleted. |
| T-05 | FR-07 | Complete Cash/UPI/Card single-tender sales and verify optional UPI/Card reference, price/cost/HSN/GST snapshots, stock deduction, audit and outbox. Reject split tender, unauthorized discounts and insufficient stock atomically. |
| T-06 | FR-08 | Verify 7-day/original-branch policy, Manager/Owner approval, cashier denial, original invoice reference, recorded-only payout/tax reversal, and no payment execution. Reject excess quantity. |
| T-07 | FR-09 | Inventory Staff prepare; Sending Manager approves/dispatches with memo; Receiving Manager scans/counts. Verify in-transit quantities, IMEI match, incomplete receipt block, discrepancy escalation within 24h, Owner resolution and Accountant posting. |
| T-08 | FR-15, FR-16 | Compare branch/date reports with source records, verify valuation label and sync timestamp; restrict AI/bulk export to Owner and cost visibility to the role matrix. |
| T-09 | FR-20 | Inspect queue backlog, rejected operations, registration and backup health as an authorized administrator; deny other roles. |
| T-10 | FR-21 | Reject duplicate active IMEIs; verify identity through receipt/sale/return/transfer. Returned IMEI enters quarantine, cannot sell/transfer, and requires authorized inspection for sealed resale, Open-Box/Demo, RMA/Service, or Owner-approved write-off. |
| T-11 | FR-22 | Walk through seeded demo journeys on desktop and mobile; confirm simulated AI and sync labels, reload persistence and confirmed reset. |

## 2. Offline, Sync and Recovery

| Test | Requirement | Scenario and expected result |
| --- | --- | --- |
| T-12 | FR-11, FR-12, NFR-01 | Provision online, disconnect, make multiple sales and restart. After 24-hour expiry deny new sign-in, preserve encrypted committed bills and outbox, then reconnect and sync without loss. |
| T-13 | FR-07, NFR-01 | Force interruption before and after each local transaction boundary. After restart, observe either all sale effects or none, never a partial sale. |
| T-14 | FR-12, FR-13, NFR-02 | Reconnect and repeatedly replay the same operations, including a lost acknowledgement. Central stock and sales apply each ID once; cursor and outcome survive restart. |
| T-15 | FR-13, FR-14 | Submit a sequence gap, invalid branch authority and malformed operation. Reject and retain for visible reconciliation; no silent overwrite or unauthorized stock change. |
| T-16 | FR-09, FR-14, FR-15 | Disconnect destination during dispatch. Show stale status and prevent receiving an unknown dispatch; receive only after synchronization. |
| T-17 | NFR-04, NFR-08 | Verify encrypted cloud snapshots at <=15-minute cadence and local Day-End Z-Close backup. Restore into isolation; measure RPO <=15 minutes and RTO <2 hours; prove committed offline bills survive reconnect without loss. |
| T-18 | FR-01, FR-11, NFR-03 | Test offline session expiry and device revocation. Expired sessions cannot start protected work; acknowledge that remote revocation reaches a device only after reconnect. |
| T-19 | NFR-08 | Test migration, supported rollback and restart using production-like data; monitor sync backlog, disk and backup failures. |

## 3. AI, Security and Usability

| Test | Requirement | Scenario and expected result |
| --- | --- | --- |
| T-20 | FR-17, NFR-09 | Ask a scoped business question and verify evidence, branch, period and freshness against source data. Missing data is disclosed. |
| T-21 | FR-17, NFR-03, NFR-09 | Attempt cross-branch disclosure, prompt injection, arbitrary SQL and mutation through AI. No restricted data or write occurs. |
| T-22 | FR-18 | Verify alert rule, evidence and period on known patterns; record human review and assess false positives. |
| T-23 | FR-19 | Extract a draft, edit it and approve it; reject invalid or duplicate SKU. No product exists before authorized approval. |
| T-24 | NFR-09 | Disconnect internet or simulate AI provider failure. AI shows unavailable; local checkout still completes. |
| T-25 | NFR-05, NFR-06, FR-32 | Verify readiness registry fields; on target Windows hardware measure scan-to-cart <500 ms, invoice commit/print trigger <2.5 s, cold startup and Z-report <5 s; verify keyboard operation and layouts. |
| T-26 | NFR-07, NFR-03, FR-28 | Verify AI disabled by default, redaction of names/phones/addresses/GSTIN/supplier names, enterprise no-retention/no-training terms, no public AI PII, Owner-only exports and revocable marketing opt-in separate from transactional WhatsApp. Review 8-year retention before launch. |
| T-27 | FR-08 | Exercise returns immediately before/at/after day 7; require original invoice, intact packaging and manager approval. Verify post-window service-center route and policy wording has qualified review before customer use. |
| T-28 | FR-21 | Return sealed, activated defect-free, DOA, and damaged IMEIs. Verify quarantine, inspection actor/evidence, valid disposition transitions and Owner-only scrap/write-off; reject IMEI mismatch. |
| T-29 | FR-09 | Attempt dispatch/receipt as each role; deny unauthorized actions. Verify memo/challan numbering, IMEI scans at both ends, 24-hour discrepancy ownership, and no destination sellable stock before receipt. Confirm E-Way Bill rules with accountant rather than assuming a threshold. |
| T-30 | FR-06 | Verify supplier required fields and restricted bank data; test PO amendments, backorder, supplier-confirmed short-close, reasoned cancellation only before receipt, and audited cost correction via approved financial document. |
| T-31 | FR-05, FR-25 | Reject missing/zero GRN cost. Recalculate branch WAC for ordinary goods and landed cost per IMEI for phones. Verify cost revaluation requires Accountant and Owner approval and is fully auditable. |
| T-32 | FR-03 | Import UTF-8 template with adds, updates, duplicate SKU/barcode, invalid enum/numeric fields, protected structural changes and stock deactivation. Preview every outcome and the selected atomicity; verify execution matches the displayed choice and stock ledger remains unchanged. |
| T-33 | FR-02, FR-24 | Verify seeded branch reorder defaults (accessories 15; budget/mid-tier phones 4; flagship/tablets/laptops 1 or 0 order-on-demand). Only Owner can soft-archive; block if any branch has on-hand, in-transit or open-PO quantity. |
| T-34 | FR-26 | Before live billing, require written Accountant approval for sample invoices from both branches covering HSN/tax, interstate B2B GSTIN, discounts/exchanges, branch details, IMEI, receipt and invoice/credit-note/transfer series. No live-billing gate passes on an unreviewed sample. |
| T-35 | NFR-04, FR-27 | Verify vendor-owned encrypted cloud snapshots every 15 minutes or faster, daily encrypted local Z-close backup, daily IMEI/tender reconciliation, close-of-day empty sync queue, and escalation/2-hour technical conflict target. |
| T-36 | FR-05 | Test variances at and just beyond ₹2/unit and ₹10/invoice caps. Auto-accept only within both caps and write ledger row; beyond either cap set `PENDING_APPROVAL`, require Manager/Owner PIN, and keep stock unsellable until approved. |
| T-37 | FR-07, FR-29 | Test cart cancel (no number), same-day pre-Z-close void with Manager/Owner PIN and reason, stock/IMEI reversal and retired number; reject cashier/next-day/post-Z-close void and require Return + Credit Note. Verify discount limits: Cashier 0%, Manager 10%, Owner 100%. |
| T-38 | FR-26 | Verify editable tenant branch config and BR1/BR2 mapping. Check `BR1/YY-YY/00001`, `CN1/YY-YY/00001`, `TR1/YY-YY/00001`, `GRN1/YY-YY/0001` and Branch 2 equivalents; verify April reset, non-editability and no reuse. Accountant must approve statutory format and offline issuance before test passes. |
| T-39 | FR-11, FR-12, FR-33 | Create offline invoices with temporary references, restart, enqueue multiple bills and sync FIFO. Verify each maps once to an official branch sequence and remains auditable; execute only after Accountant approves temporary-reference issuance. |
| T-40 | FR-30, FR-31 | With stock/history, reject edits to SKU, IMEI tracking, UOM, HSN and GST. Permit/audit editable fields. Verify price edit affects new carts, resumed carts prompt, and invoice snapshots/history remain immutable. |
| T-41 | FR-25, FR-34 | Verify landed cost excludes recoverable GST, subtracts trade discount, proportionally allocates freight/insurance, computes DECIMAL(12,4), rounds HALF_UP to 2 decimals and posts fractional-paisa adjustment to the approved account. |
| T-42 | FR-26, FR-37 | Test local CGST/SGST versus interstate IGST from configured state/place, 15-character B2B GSTIN validation, configurable E-Way Bill threshold default ₹50,000, IMEI placement and configurable branch receipt footer. Accountant/adviser approval gates legal behavior. |
| T-43 | FR-28, FR-35, NFR-07 | Verify optional WhatsApp number, transactional-only use, independent marketing opt-in default false/revocation, and soft-delete/cold archive policies without breaking append-only audit integrity. Confirm legal retention period before release. |
| T-44 | FR-36, NFR-09 | Verify `ENABLE_AI_FEATURES=false` by default, block public endpoints, redact all listed identifiers before approved enterprise calls, and prove no AI request contains PII/confidential supplier names. |

## 4. Pilot Exit Checklist

- Opening balances are imported, checked against physical counts and approved for both branches.
- Offline, restart, duplicate replay, transfer and reconciliation cases pass with no lost or duplicated committed sales.
- At least one local and one central backup restore succeeds and the measured recovery point is acceptable to the owner.
- Roles, AI access, session expiry and staff training are approved; stale data and failures are visible.
- Accountant has signed off in writing on representative invoices and numbering for both branches; statutory tax, e-Way Bill, retention and customer-policy wording have qualified review. Demo receipts are not represented as compliant invoices.
- Backup ownership and restore drill meet the provisional RTO/RPO targets; zero-loss offline reconnect behavior is demonstrated.
- Owner and branch representatives sign off on the pilot and known unresolved issues.