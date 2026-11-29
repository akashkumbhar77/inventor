# Software Requirements Specification

Status: proposed production requirements. The existing browser prototype is not an implementation of this specification. See [PRD](PRD.md) and [test matrix](TEST_AND_ACCEPTANCE.md).

## 1. Actors and Permission Boundaries

| Capability | Owner | Manager | Cashier |
| --- | --- | --- | --- |
| View authorized branch data | All branches | Assigned branches | Assigned branch |
| Manage users and device registration | Yes | No by default | No |
| Manage products and purchasing | Yes | Configurable | No by default |
| Receive, transfer and adjust stock | Yes | Configurable | No by default |
| Complete sale | Yes | Configurable | Assigned branch |
| Return, discount, export | Configurable | Configurable | Configurable |
| Use AI on authorized data | Configurable | Configurable | Configurable |

Default roles are starting points, not final policy. All actions require explicit effective permissions and branch scope. Offline access uses cached grants and expires under an agreed policy.

## 2. Functional Requirements

All requirements below are first-release production requirements unless marked as a future option. P0 is required for a pilot; P1 is required for the planned release but may follow the initial pilot if agreed.

| ID | Priority | Requirement and acceptance condition |
| --- | --- | --- |
| FR-01 | P0 | A registered user signs in and may only access assigned branches and permitted actions. A denied action leaves no business mutation. |
| FR-02 | P0 | Staff can search catalog by name or SKU; authorized staff create, edit and archive products with organization-unique SKU. Existing finalized transaction snapshots do not change. |
| FR-03 | P1 | Authorized staff import a validated CSV; errors identify rows and invalid rows do not silently alter records. Import atomicity is chosen and displayed before execution. |
| FR-04 | P0 | Inventory is maintained per branch and SKU. Every committed change creates an immutable signed movement with source, actor and time. Default available stock cannot become negative. |
| FR-05 | P0 | Authorized receiving records quantity, branch, optional supplier/reference and optional purchase-order line. Partial deliveries update only received quantities. |
| FR-06 | P1 | Authorized users create purchase orders, record partial receipts and close orders with outstanding discrepancies visible. |
| FR-07 | P0 | A cashier adds available products to a cart, records an allowed payment method and completes a sale. Sale, lines, stock movements and durable outbox commit together or not at all. |
| FR-08 | P0 | A return references original lines, rejects quantities beyond net sold quantities and increases sellable stock only for items marked eligible. Refund authorization is enforced. |
| FR-09 | P0 | Transfers move from draft to dispatched to received; dispatch deducts source stock, receipt adds actual destination stock, and missing quantities remain visible in transit or as discrepancies. |
| FR-10 | P0 | Staff may adjust stock only with the required permission and reason; record the adjustment and its actor in the ledger and audit trail. |
| FR-11 | P0 | Each pre-provisioned counter can complete authorized sales during internet loss and after restart within the agreed offline session policy. |
| FR-12 | P0 | Counter operations have stable unique identifiers, branch/device identities and ordered device sequences. Local commits survive restart and remain queued until acknowledged or explicitly reconciled. |
| FR-13 | P0 | Repeated delivery of an operation has one business effect. The server persists deduplication and business changes atomically, rejects gaps/invalid operations and reports actionable reconciliation status. |
| FR-14 | P0 | Each branch counter is the sole writer for branch operational stock while offline. Other devices submit authorized commands for counter acknowledgement rather than directly changing its stock. |
| FR-15 | P0 | Reports and screens identify the branch, data period and latest successful sync; an offline or stale state is visible. |
| FR-16 | P1 | Reports provide authorized branch/date filters and CSV export; inventory-value methodology is explicit and approved. |
| FR-17 | P1 | An AI assistant uses only permitted, allowlisted data tools, cites period and evidence, and cannot issue arbitrary SQL or modify business data. |
| FR-18 | P1 | Anomaly alerts include rule or method, evidence and period, and support human review without presenting an alert as proof of wrongdoing. |
| FR-19 | P1 | Assisted product entry validates suggested fields and requires explicit human approval before saving. |
| FR-20 | P0 | Authorized administrators can inspect sync status, failure details, device registration and backup health; audit records include actor, branch, device, operation and timestamp where available. |
| FR-21 | P1 | Where serial tracking is enabled, receipt, sale, return and transfer must preserve the identity and valid state of each tracked item; duplicate active identifiers are rejected. |
| FR-22 | P0 | The demonstration labels sample data, simulated synchronization and simulated AI; reset requires confirmation and only affects the demo. |

## 3. Nonfunctional Requirements

| ID | Requirement / verification |
| --- | --- |
| NFR-01 | Local counter transactions must remain durable across application restart and abrupt termination; run fault-injection tests at transaction boundaries. |
| NFR-02 | Synchronization must use authenticated encrypted transport, persistent retries and idempotent application; test duplicate requests, gaps, rejected operations and reconnect. |
| NFR-03 | Enforce least privilege, secure password hashing, device credential storage, branch scoping and auditability; conduct authorization and security tests. |
| NFR-04 | Encrypt backups, define retention and access, monitor backup success and demonstrate restoration. Agree recovery point and recovery time targets after hardware is assessed. |
| NFR-05 | Support approximately 100 customers daily across both branches with headroom; set measurable latency and availability targets after representative hardware and dataset tests. |
| NFR-06 | Provide keyboard-friendly counter operations, visible error states, readable contrast and responsive online management screens; verify on agreed devices. |
| NFR-07 | Minimize and restrict personal data, define retention and obtain legal review; do not claim regulatory compliance from this design alone. |
| NFR-08 | Release versioned migrations and signed counter builds; test upgrade, backup and rollback. Monitor queue age, failures, storage capacity and backup health. |
| NFR-09 | All AI is non-authoritative: protect against prompt injection, scope data, log relevant decisions and require human approval for product creation. AI outages cannot block POS. |

## 4. Explicit Boundaries and Open Decisions

GST invoicing and payment-provider confirmation are deferred. Barcode scanning exists in the demo only and needs hardware testing before production use. A non-GST demo receipt must not be presented as a compliant invoice. The counter must be provisioned online; revocation cannot reach a disconnected device until it reconnects. Define offline session expiration, refund and discount thresholds, serial tracking, stock valuation, catalog size, hardware and data retention before production commitment.

Requirements are traced to verification in [test and acceptance](TEST_AND_ACCEPTANCE.md); architecture and ownership are specified in [architecture](ARCHITECTURE.md).