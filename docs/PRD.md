# Product Requirements Document

**Product:** Stockroom electronics retail system  
**Status:** Planning draft  
**Market:** Pune, Maharashtra, India  
**Audience:** Shop owner, delivery team, developers and testers

## 1. Product Summary

Create an inventory and billing system for two electronics shop branches. Each branch has one billing counter; approximately 100 customers visit both branches combined each day. The branches share a GST registration and already have scanners and printers. Branch names used by the existing prototype are fictional placeholders until confirmed.

The first milestone is a convincing, clearly labeled demo. The next milestone is a production system in which each counter can complete billing without internet, while the owner can view synchronized information from other devices.

## 2. Objectives and Outcomes

- Give staff an accurate view of product availability at each branch.
- Record stock receiving, sales, returns and transfers with traceable inventory movements.
- Continue billing at the local counter during an internet outage and synchronize changes after reconnection.
- Give the owner cross-branch visibility, subject to synchronization freshness.
- Provide AI-assisted business questions, anomaly alerts and product-entry drafts without allowing autonomous business actions.

Success means the agreed demo journey can be shown end to end and, before production rollout, offline sales survive restart, synchronize without duplication, and reconcile with branch stock. Owner-provided performance and recovery targets are provisional and must be measured on approved hardware and through recovery drills.

## 3. Users and Permissions

| User | Core responsibilities |
| --- | --- |
| Owner | All-branch costs/margins, catalog/archive, purchasing overrides, transfers, write-offs, full void/return override, AI and bulk export. |
| Store Manager | Assigned-branch inventory, Spot GRN, transfer approvals, variance approval, returned IMEI status, same-day voids and returns; discounts capped at 10%. |
| Cashier | Sales only; no discounts, voids, standalone returns or bulk export. May cancel an unbilled cart. |
| Technician | Quarantine triage for returned IMEIs only. |
| Inventory Staff | Draft GRNs and pick/pack transfers only. |
| Inventory Lead | PO-bounded receiving, transfer approval and capped cycle counts. |
| Catalog Admin | Catalog/price edits, no archive. |
| Accountant | All-branch cost visibility; audit-only purchasing/transfers; cost revaluation and credit-note audit only. |

Enforce these grants with branch scope on the server and offline from cached authorization. Store Manager/Owner PIN is required for voids and above-tolerance GRNs; Accountant PIN is required for cost revaluation.

## 4. Scope and Exclusions

### Included

- Catalog, branch stock, suppliers, purchasing and receiving.
- Sales, recorded payments, returns, transfers and inventory adjustments.
- Dashboard, reports, activity history, roles and synchronization status.
- Offline billing on one pre-provisioned counter per branch.
- AI business assistant, explainable anomaly alerts and assisted product entry.

### Deferred

- Automated payment processing or UPI confirmation. GST invoice development is owner-approved, but real billing is blocked on written Accountant sign-off and legal review.
- Production barcode scanning. The demo supports keyboard-wedge scanners (added 2026-11-24 at the project lead's request); the branches' actual scanner models, modes and barcode sources must be tested before real use.
- Offline use by other devices, automatic offline replacement of a failed counter and autonomous AI actions.
- Replenishment forecasting as a committed first-release feature.

Any simple demo receipt is not a GST-compliant invoice. Consult the shop's accountant and qualified advisers about billing, GST and applicable privacy obligations before real operational use. Printer and scanner compatibility are not assumed and will require separate testing when those features are prioritized.

## 5. Functional Requirements

### 5.1 Dashboard and Reporting

Show sales, stock, inventory value, low-stock alerts and recent activity for an authorized branch or consolidated view. Show each branch's last successful sync and mark stale information. Reports can be filtered by branch and date, with permission-controlled CSV export. The inventory valuation basis must be selected and documented before production.

### 5.2 Catalog and Inventory

Maintain SKU, name, brand, category/subcategory, barcode/EAN, HSN, GST rate, IMEI tracking, UOM, cost, MRP, selling price and branch reorder level. UTF-8 CSV preview supports add/update by SKU, row errors, duplicate rejection and a visible selected atomicity; it never overwrites stock. Lock SKU/IMEI tracking/UOM/HSN/GST after stock or transaction history. Owner alone archives, blocked by stock, in-transit quantity or open POs. Seed branch-level reorder defaults: accessories 15, budget/mid-tier phones 4, flagship/tablets/laptops 1, order-on-demand 0. Record all stock changes in an immutable ledger.

### 5.3 Purchasing and Receiving

Maintain supplier legal/trade identity, tax/contact details, authorized brands, terms and protected bank data. Normal GRN requires a PO; Spot GRN requires Manager/Owner override and invoice attachment. Block over-delivery without Owner PO amendment; shortages stay backordered unless supplier-confirmed short-close. Auto-accept only price differences within both ₹2/unit and ₹10/invoice; otherwise require Manager/Owner PIN before stock is sellable. Log variances. Reject missing/zero cost; zero-receipt POs may be cancelled with reason; partial POs are short-closed, never deleted. Posted cost corrections use audited financial documents. Ordinary goods use branch WAC; phones use landed cost per IMEI.

### 5.4 Billing and Returns

Cashiers record one Cash/UPI/Card tender per sale, with optional UPI/Card reference; no split tender. Discounts are capped by role: cashier 0%, manager 10%, owner 100%. Current prices apply to new carts; active/parked carts revalidate and prompt on resume/checkout. Same-day invoice void is manager/owner-PIN approved before Z-Close with reason; later reversals require Return + Credit Note. A voided number is retired. Completing a sale atomically saves immutable price/cost/tax snapshots, deducts local stock and queues sync.

Under the owner-proposed policy, exchange/credit-note requests are at the original branch within 7 days, require the original invoice and Manager/Owner approval, and cannot be processed as standalone cashier returns. The system records amount, tax reversal and intended payout method only; it does not execute payments. IMEI returns must match the original sale and enter quarantine. Manager/authorized Technician inspection assigns sealed resale, Open-Box/Demo, RMA/Service, or Owner-approved write-off. A qualified adviser must review customer wording and legal/tax treatment before live use.

### 5.5 Transfers

Inventory Staff prepare; Sending Manager approves/dispatches with Transfer Memo/Delivery Challan; Receiving Manager scans/counts and confirms. Dispatch moves stock to In-Transit; IMEIs must match scans at dispatch and receipt. Discrepancies block completion and are investigated by both Managers within 24 hours; Owner approves resolution and Accountant posts its financial entry. BR1/BR2, CN1/CN2, TR1/TR2 and GRN1/GRN2 sequences are configured per branch/FY, subject to accountant/legal approval. E-Way Bill threshold is configurable, default ₹50,000, and requires adviser confirmation.

### 5.6 Administration

Manage users, roles, branch identity/configuration, registered counters and settings. Audit sales, returns, receiving, transfers, adjustments, permission changes and sync failures. Capture hardware readiness metadata. Cloud snapshots run every 15 minutes; encrypted local backup runs at Z-Close. Verify RPO <=15 minutes, RTO <2 hours and zero loss of committed offline bills after reconnect. Daily IMEI/tender reconciliation and close-of-day queue review are required.

### 5.7 AI Capabilities

1. **Business assistant:** answer authorized questions using server-controlled, scoped business data and identify the period and evidence used.
2. **Anomaly alerts:** flag explainable unusual discounts, adjustments or sales patterns for human review; an alert is not proof of misconduct.
3. **Product entry:** extract proposed fields from user-supplied descriptions or documents. Validate and show a draft; a person approves before saving.

AI is disabled by default, must not run arbitrary SQL, bypass permissions or autonomously change records. External enterprise requests require PII redaction (names, phones, addresses, GSTINs, supplier names) and approved zero-retention/no-training terms. Only Owner has AI tools. AI outage cannot block billing; demo responses remain labeled simulated.

## 6. Offline and Multi-Device Requirements

Each branch's counter has a locally installed application and database. Provisioning, first synchronization and new-user setup require connectivity; an agreed bounded offline session policy allows previously authorized users to continue working. Catalog and price changes are versioned and do not rewrite completed sales.

Other devices use the central online application. Each branch counter is the single writer for its branch's operational inventory while offline. The central view can be stale; timestamps must make this visible. On reconnect, durable operations synchronize in order, retry safely and surface failures for authorized reconciliation. A local counter failure does not automatically transfer its offline workload to a second device.

## 7. Demo Requirements

- Use fictional, internally consistent product, branch and transaction data; clearly label samples and simulated capabilities.
- Demonstrate product setup, receiving, sale, stock change, transfer dispatch and receipt, return and AI preview.
- Provide a confirmed reset and persistence across reloads for the demo.
- Work on desktop and mobile layouts, with counter workflows optimized for keyboard use.
- Do not imply the current browser prototype provides live multi-device synchronization, secure offline operations, real AI or production audit guarantees.

## 8. Delivery and Acceptance

1. **Discovery:** confirm actual branch names, hardware and operating systems, staff workflows, import data and approval policies.
2. **Demo:** refine the sample interface and show the end-to-end journey with simulated AI and sync clearly labeled.
3. **Offline proof:** test atomic local sale, durable queue, reconnect, duplicate-safe replay and crash recovery.
4. **Production core:** implement permissions, inventory ledger, sales, receiving, returns, transfers, synchronization, reporting and backups.
5. **AI integration:** add scoped tools, alert evaluation and human-approved product drafts.
6. **Pilot:** reconcile opening balances, test an outage and backup restore, train staff and roll out branch by branch.

Production pilot exit requires reconciled stock at both branches, no lost or duplicated transactions during agreed outage tests, successful backup restoration, permission review and staff signoff. See [test and acceptance](TEST_AND_ACCEPTANCE.md) for traceable cases.

## 9. Open Decisions

- Actual branch names, counter OS and specifications, printer use and expected catalog size.
- Offline session duration, staff permission matrix and discount/refund approval limits.
- Serial-number scope, returns/payment policy, receipt needs, opening balance and import format.
- AI provider and budget, data retention and confidentiality terms; applicable legal and tax obligations.