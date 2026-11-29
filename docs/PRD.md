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

Success means the agreed demo journey can be shown end to end and, before production rollout, offline sales survive restart, synchronize without duplication, and reconcile with branch stock. Numerical performance targets will be agreed after counter hardware and representative catalog size are known.

## 3. Users and Permissions

| User | Core responsibilities |
| --- | --- |
| Owner | View both branches, reports, audit activity, AI features and business settings. |
| Manager | Maintain catalog, purchasing, receiving, transfers and permitted adjustments. |
| Cashier | Make sales and handle permitted returns at an assigned branch. |

Permission assignments, discount limits, refund limits and approval rules must be confirmed. Access is checked on the server and, for offline counter operations, against locally cached authorization.

## 4. Scope and Exclusions

### Included

- Catalog, branch stock, suppliers, purchasing and receiving.
- Sales, recorded payments, returns, transfers and inventory adjustments.
- Dashboard, reports, activity history, roles and synchronization status.
- Offline billing on one pre-provisioned counter per branch.
- AI business assistant, explainable anomaly alerts and assisted product entry.

### Deferred

- GST invoicing and automated payment processing or UPI confirmation.
- Production barcode scanning. The demo supports keyboard-wedge scanners (added 2026-11-24 at the project lead's request); the branches' actual scanner models, modes and barcode sources must be tested before real use.
- Offline use by other devices, automatic offline replacement of a failed counter and autonomous AI actions.
- Replenishment forecasting as a committed first-release feature.

Any simple demo receipt is not a GST-compliant invoice. Consult the shop's accountant and qualified advisers about billing, GST and applicable privacy obligations before real operational use. Printer and scanner compatibility are not assumed and will require separate testing when those features are prioritized.

## 5. Functional Requirements

### 5.1 Dashboard and Reporting

Show sales, stock, inventory value, low-stock alerts and recent activity for an authorized branch or consolidated view. Show each branch's last successful sync and mark stale information. Reports can be filtered by branch and date, with permission-controlled CSV export. The inventory valuation basis must be selected and documented before production.

### 5.2 Catalog and Inventory

Maintain product, variant, SKU, category, attributes, purchase cost, selling price, status and per-branch reorder level. Support searching, filtering, create/edit, safe archiving and validated CSV import. Optional serial or IMEI tracking must be defined per product when required. Record every stock change in a movement ledger; adjustments require a reason and appropriate permission. Negative stock is prohibited by default.

### 5.3 Purchasing and Receiving

Maintain suppliers and purchase orders with product quantities and expected cost. Record partial or complete deliveries, mismatches and closure. An authorized user can also receive stock without a purchase order. Each accepted quantity creates a branch inventory movement and activity record.

### 5.4 Billing and Returns

Allow a cashier to find products, build a cart, change quantities, apply authorized discounts and record payment method and amount. Completing a sale must atomically save the sale and its lines, deduct local stock and queue synchronization. Recorded UPI is a payment entry, not proof of provider confirmation.

Returns reference an original sale and cannot exceed its remaining returnable quantity. The operator specifies whether each item is fit for resale; only eligible stock is returned to the sellable balance. Refund and approval policies remain to be confirmed.

### 5.5 Transfers

Transfer status moves through draft, dispatched and received, including partial receipt or discrepancy. Dispatch deducts source stock and creates in-transit stock; receipt adds only accepted quantities to the destination. A draft can be canceled before dispatch. Later corrections use authorized, audited operations. A destination cannot receive a dispatch that has not yet synchronized to it.

### 5.6 Administration

Manage users, roles, assigned branches, registered counters and settings. Audit sales, returns, receiving, transfers, adjustments, permission changes and synchronization failures. Show device connectivity, queue backlog and backup health to authorized administrators.

### 5.7 AI Capabilities

1. **Business assistant:** answer authorized questions using server-controlled, scoped business data and identify the period and evidence used.
2. **Anomaly alerts:** flag explainable unusual discounts, adjustments or sales patterns for human review; an alert is not proof of misconduct.
3. **Product entry:** extract proposed fields from user-supplied descriptions or documents. Validate and show a draft; a person approves before saving.

AI must not run arbitrary SQL, bypass permissions or autonomously change records. Cloud AI may be unavailable offline; billing must continue independently. AI vendor, cost, retention and data-use terms require approval. Demo responses are identified as simulated unless a real service is connected.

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