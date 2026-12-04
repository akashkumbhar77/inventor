# Software Requirements Specification

Status: proposed production requirements. The existing browser prototype is not an implementation of this specification. See [PRD](PRD.md) and [test matrix](TEST_AND_ACCEPTANCE.md).

## 1. Actors and Permission Boundaries

| Role | View costs/margins | Edit catalog/prices | Create PO/receive GRN | Approve transfers | Adjust stock/write-off | Update returned IMEI | Void sales/approve returns | AI/bulk export |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Cashier | No | No | No | No | No | Scan only | Cart cancel only | No |
| Technician | No | No | No | No | No | Quarantine triage | No | No |
| Inventory Staff | No | No | Draft GRN only | Pick/pack only | No | No | No | No |
| Inventory Lead | No | No | Yes, within PO | Yes | Capped cycle count | No | No | No |
| Catalog Admin | No | Yes | No | No | No | No | No | No |
| Store Manager | Assigned branch only | No | Yes, including Spot GRN | Yes | Approve variances; no write-off | Yes | Same-day void/returns | No |
| Accountant | All branches | No | View/audit only | View only | Cost revaluation only | No | Audit Credit Notes | No |
| Owner | All branches | Yes, including archive | Yes, full override | Yes | Yes, including write-offs | Yes | Yes, full override | Yes |

Every grant is branch-scoped except Accountant cost/margin visibility and Owner cross-branch permissions as shown. Cashier cart cancellation is pre-invoice. Store Manager/Owner PIN is required for voids and above-tolerance GRNs; Accountant PIN is required for cost revaluation. Role names and the permission mapping are owner-confirmed; implementation must enforce the same checks in the central API and offline counter.

## 2. Functional Requirements

All requirements below are first-release production requirements unless marked as a future option. P0 is required for a pilot; P1 is required for the planned release but may follow the initial pilot if agreed.

| ID | Priority | Requirement and acceptance condition |
| --- | --- | --- |
| FR-01 | P0 | A registered user signs in and may only access assigned branches and permitted actions. A denied action leaves no business mutation. |
| FR-02 | P0 | Staff search by name, SKU or barcode; authorized staff maintain catalog fields and organization-unique SKU/barcode. Only Owner can soft-archive, and archive is blocked by on-hand, in-transit or open-PO quantity at any branch. Existing transaction snapshots never change. |
| FR-03 | P1 | Authorized staff import the UTF-8 catalog template through a mandatory preview. Add/update by SKU; report added, updated and row-specific errors; reject duplicate SKU/barcode; explicitly show selected import atomicity before execution; never overwrite stock. Lock IMEI-tracking and UOM once stock/history exists; confirm any additional structural fields to lock; block deactivation when stock exists. |
| FR-04 | P0 | Inventory is maintained per branch and SKU. Every committed change creates an immutable signed movement with source, actor and time. Default available stock cannot become negative. |
| FR-05 | P0 | Authorized receiving records supplier, invoice attachment, branch, quantity and unit cost against an approved PO. Inventory Staff may draft GRNs; Inventory Lead receives within PO; Store Manager/Owner may Spot GRN with supplier invoice attachment. Reject missing/zero cost. Auto-accept variance only when both <=₹2/unit and <=₹10/invoice; log to `purchase_price_variance`. Otherwise set `PENDING_APPROVAL` and require Store Manager/Owner PIN before stock is sellable. |
| FR-06 | P1 | Authorized users maintain suppliers and POs, including partial receipt, backorder, short-close, reasoned zero-receipt cancellation and owner-approved amendment. Block over-delivery without PO amendment; flag invoice price variance and require approval for material differences. Never delete a partially received PO or silently edit posted cost. |
| FR-07 | P0 | A cashier adds available products to a cart and completes a sale using one Cash/UPI/Card tender only (no split tender); UPI/Card reference is optional. Enforce role discount caps (Cashier 0%, Store Manager <=10%, Owner <=100%). Sale, immutable line snapshots, stock movements and durable outbox commit atomically. |
| FR-08 | P0 | A return is accepted only at its original branch, within 7 days under the owner-proposed policy, references the original invoice/lines, and requires Manager/Owner approval; cashier standalone returns are denied. Record amount, tax reversal and intended payout (no payment execution). IMEI returns match the original sale and enter quarantine; only inspected eligible disposition can return stock to sale, with audited disposition and Owner-approved write-off. Policy wording requires legal review before use. |
| FR-09 | P0 | Inventory Staff prepare a transfer; Sending Manager approves/dispatches with Transfer Memo/Delivery Challan; Receiving Manager scans/counts and confirms. Dispatch moves stock to In-Transit; tracked IMEIs must match at dispatch and receipt. Discrepancies remain blocked from completion and are investigated by both managers within 24 hours; Owner approves resolution and Accountant posts financial entry. E-Way Bill rules require adviser confirmation. |
| FR-10 | P0 | Inventory Lead may cycle-count within a configured cap; Store Manager may approve purchase variances; only Owner may write off stock. Accountant may revalue cost only with Accountant PIN and Owner approval. Record every adjustment/revaluation in immutable ledger and audit trail. |
| FR-11 | P0 | Each pre-provisioned counter can complete authorized sales offline for 24 hours after last successful online authentication. Once expired, block new sign-ins while preserving encrypted queued bills for later sync. |
| FR-12 | P0 | Counter operations have stable unique identifiers, branch/device identities and ordered device sequences. Local commits survive restart and remain queued until acknowledged or explicitly reconciled. |
| FR-13 | P0 | Repeated delivery of an operation has one business effect. The server persists deduplication and business changes atomically, rejects gaps/invalid operations and reports actionable reconciliation status. |
| FR-14 | P0 | Each branch counter is the sole writer for branch operational stock while offline. Other devices submit authorized commands for counter acknowledgement rather than directly changing its stock. |
| FR-15 | P0 | Reports and screens identify the branch, data period and latest successful sync; an offline or stale state is visible. |
| FR-16 | P1 | Reports provide authorized branch/date filters and Owner-only AI/bulk export. Ordinary inventory uses branch-level WAC; serialized phones use actual landed cost per IMEI. |
| FR-17 | P1 | An AI assistant uses only permitted, allowlisted data tools, cites period and evidence, and cannot issue arbitrary SQL or modify business data. |
| FR-18 | P1 | Anomaly alerts include rule or method, evidence and period, and support human review without presenting an alert as proof of wrongdoing. |
| FR-19 | P1 | Assisted product entry validates suggested fields and requires explicit human approval before saving. |
| FR-20 | P0 | Authorized administrators can inspect sync status, failure details, device registration and backup health; audit records include actor, branch, device, operation and timestamp where available. |
| FR-21 | P1 | Where IMEI tracking is enabled, receipt, sale, return and transfer preserve each identity and valid state; duplicate active identifiers are rejected. Returned units are quarantined and cannot be sold/transferred until authorized inspection assigns sealed resale, Open-Box/Demo, RMA/Service or Owner-approved write-off. |
| FR-22 | P0 | The demonstration labels sample data, simulated synchronization and simulated AI; reset requires confirmation and only affects the demo. |
| FR-23 | P1 | Supplier master captures legal/trade name, GSTIN, state/place, PAN, billing/dispatch addresses, contact, phone/email, bank details, terms and authorized-brand status; bank data is permission-restricted. |
| FR-24 | P1 | Catalog includes the six owner-confirmed product categories and branch-specific reorder levels informed by sales velocity; Owner approves actual thresholds. |
| FR-25 | P0 | GRNs have nonzero costs. Ordinary goods use branch WAC; serialized devices use actual landed cost per IMEI. Cost revaluation requires Accountant and Owner approval with auditable debit note/purchase return/voucher; landed-cost accounting rules require Accountant definition. |
| FR-26 | P0 | Configure branch identity (`branch_code`, display/legal name, GSTIN, address, state code) without code changes. Requested invoice `BR1/YY-YY/00001`, credit note `CN1/YY-YY/00001`, transfer challan `TR1/YY-YY/00001` and internal GRN `GRN1/YY-YY/0001` series are branch/FY-specific, April-reset, non-editable and never reused. Verify 15-character statutory-document constraints with Accountant/adviser before live use. |
| FR-27 | P0 | System supports daily IMEI and tender reconciliation, visible sync backlog, discrepancy ownership, and daily encrypted local/cloud backup checks. Managers may continue offline; IT support has a 2-hour technical conflict target; Inventory Lead confirms no pending queue at close. |
| FR-28 | P1 | Marketing requires revocable opt-in; customer WhatsApp is optional and transactional only. Owner-only bulk export. Disable AI by default; redact customer names, phone numbers, addresses, GSTINs and supplier names before approved enterprise zero-retention/no-training AI. No public AI with PII or confidential margins. |
| FR-29 | P0 | Same-day invoice void is allowed only before Day-End Z-Close with Store Manager/Owner PIN and reason; mark VOID, reverse stock/IMEI and permanently retire number. After close, reversal requires Return + Credit Note. |
| FR-30 | P1 | Once stock exists or transaction history exists, lock SKU, IMEI tracking, UOM, HSN and GST rate. Audit-log editable product name, brand, category/subcategory, MRP, selling price, branch reorder level and barcode. Only Owner archives and only when on-hand, in-transit and open-PO quantities are zero everywhere. |
| FR-31 | P1 | Catalog price edits take immediate effect for new carts; active/parked carts revalidate and prompt on resume/checkout. Snapshot unit price, cost, HSN and GST per invoice line; append price history with actor/time and old/new MRP/selling price. |
| FR-32 | P1 | Readiness registry stores counter ID, branch, Windows build, CPU/RAM/SSD, UPS, scanner and printer models; staging/UAT measures scan-to-cart <500 ms, invoice commit/print trigger <2.5 s, cold startup and Z-report <5 s. |
| FR-33 | P0 | Offline bills persist in encrypted SQLite with temporary references and synchronize FIFO to official branch invoice sequences without loss or duplicate assignment. Printed/issued offline references and official-number mapping must be approved by Accountant before release; failed/voided official numbers are never reused. |
| FR-34 | P0 | Landed cost excludes recoverable GST, subtracts trade discounts and proportionally allocates invoice freight/insurance. Compute unit cost at DECIMAL(12,4), round accounting totals HALF_UP to 2 decimals and post fractional-paisa differences to an approved Rounding Adjustment account. Accountant signs off before use. |
| FR-35 | P1 | Optional customer WhatsApp is for transactional fulfillment; marketing opt-in defaults false and can be revoked independently. Retain bill contact and financial/inventory/audit records under the requested 8-years-after-FY-close soft-delete/cold-archive policy, pending legal/privacy review and append-only integrity design. |
| FR-36 | P1 | AI is disabled by default (`ENABLE_AI_FEATURES=false`). Before approved enterprise requests, redact names, phone/WhatsApp, addresses, GSTINs and supplier names. Require zero-retention/no-training terms; no public AI with PII or confidential margins. |
| FR-37 | P0 | UAT-configurable tax/legal text detects CGST+SGST when branch state matches place of supply and IGST otherwise, validates 15-character B2B GSTIN, prints IMEI beneath serialized lines, and prompts for E-Way Bill above a configurable threshold (default ₹50,000) for invoices/transfers. Accountant/adviser confirms the rules before live use. |

## 3. Nonfunctional Requirements

| ID | Requirement / verification |
| --- | --- |
| NFR-01 | Local counter transactions must remain durable across application restart and abrupt termination; run fault-injection tests at transaction boundaries. |
| NFR-02 | Synchronization must use authenticated encrypted transport, persistent retries and idempotent application; test duplicate requests, gaps, rejected operations and reconnect. |
| NFR-03 | Enforce least privilege, secure password hashing, device credential storage, branch scoping and auditability; conduct authorization and security tests. |
| NFR-04 | Encrypted cloud snapshots every 15 minutes or faster and encrypted local backup at Day-End Z-Close; IT Vendor owns cloud automation, Store Manager checks status daily. Demonstrate cloud RPO <=15 minutes, RTO <2 hours and zero committed offline bill loss after reconnect. |
| NFR-05 | Support approximately 100 customers daily across both branches. On Windows 10/11 Pro with SSD, at least 8 GB RAM and UPS, meet scan-to-cart <500 ms, invoice commit/print trigger <2.5 s, cold startup and daily Z-report <5 s on measured hardware. |
| NFR-06 | Provide keyboard-friendly counter operations, visible error states, readable contrast and responsive online management screens; verify on agreed devices. |
| NFR-07 | Soft-delete/cold-archive financial, inventory, audit and customer-bill data for 8 years after FY close as owner-requested; verify legal retention/privacy obligations and preserve append-only audit integrity. Marketing opt-in is revocable; use verified business domain/WhatsApp Business. |
| NFR-08 | Release versioned migrations and signed counter builds; test upgrade, backup and rollback. Monitor queue age, failures, storage capacity and backup health. |
| NFR-09 | AI defaults disabled (`ENABLE_AI_FEATURES=false`); only approved enterprise zero-retention/no-training endpoints after PII redaction. AI remains non-authoritative, cannot bypass permissions or block POS. |

## 4. Explicit Boundaries and Open Decisions

Automated payment-provider confirmation remains out of scope. GST and document-number behavior requires written Accountant/adviser approval before live billing; demo receipts are not compliant invoices. Open items: define the Inventory Lead cycle-count cap; approve offline temporary-reference issuance/mapping; confirm E-Way Bill applicability and the configurable ₹50,000 default threshold; approve landed-cost rounding/accounting and the Rounding Adjustment account; confirm retention/cold-archive rules and supplier-invoice attachment mechanism; complete hardware/recovery drills. Counter provisioning requires connectivity; revocation reaches disconnected devices only after reconnect.

Requirements are traced to verification in [test and acceptance](TEST_AND_ACCEPTANCE.md); architecture and ownership are specified in [architecture](ARCHITECTURE.md).