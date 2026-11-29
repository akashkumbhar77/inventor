# Test and Acceptance Plan

This plan verifies the proposed production system and the separately labeled demo. Requirement IDs refer to [software requirements](SOFTWARE_REQUIREMENTS.md). Test data must be fictional and non-sensitive. Quantitative latency, availability and recovery objectives remain open until representative hardware and dataset sizes are agreed.

See [delivery plan](DELIVERY_PLAN.md) for concrete given/when/then examples and [sample data](SAMPLE_DATA.md) for fictional fixtures. These scenarios are specifications, not evidence that production tests have already been implemented.

## 1. Functional Test Matrix

| Test | Requirement | Scenario and expected result |
| --- | --- | --- |
| T-01 | FR-01, NFR-03 | Sign in as each role; attempt unauthorized branch and action. Access is denied and no business mutation occurs. |
| T-02 | FR-02, FR-03 | Create and edit a variant, reject duplicate organization SKU, archive it and import a CSV containing invalid rows. Report errors; preserve finalized sale snapshots. |
| T-03 | FR-04, FR-10 | Receive and adjust stock, verify signed ledger entries and rebuild the balance; reject missing reason and unauthorized adjustment. |
| T-04 | FR-05, FR-06 | Receive a partial purchase order, then receive the balance; verify each receipt, outstanding quantities and discrepancy closure. Also test direct receiving. |
| T-05 | FR-07 | Complete a sale and verify price snapshot, payment, stock deduction, audit and outbox. Reject insufficient stock with no partial writes. |
| T-06 | FR-08 | Partially return a sale line, distinguish sellable from unsellable items, and reject return beyond remaining quantity or permission limit. |
| T-07 | FR-09 | Dispatch and partially receive a transfer; verify source, in-transit and destination quantities, delayed sync and discrepancy handling. |
| T-08 | FR-15, FR-16 | Compare branch/date reports with source records, verify valuation label and sync timestamp; restrict export by role. |
| T-09 | FR-20 | Inspect queue backlog, rejected operations, registration and backup health as an authorized administrator; deny other roles. |
| T-10 | FR-21 | For serial-tracked products, reject duplicate active identifiers and verify item identity through receipt, sale, return and transfer. |
| T-11 | FR-22 | Walk through seeded demo journeys on desktop and mobile; confirm simulated AI and sync labels, reload persistence and confirmed reset. |

## 2. Offline, Sync and Recovery

| Test | Requirement | Scenario and expected result |
| --- | --- | --- |
| T-12 | FR-11, FR-12, NFR-01 | Provision online, disconnect, make multiple sales and restart. Committed sales and queue persist, and available stock remains correct. |
| T-13 | FR-07, NFR-01 | Force interruption before and after each local transaction boundary. After restart, observe either all sale effects or none, never a partial sale. |
| T-14 | FR-12, FR-13, NFR-02 | Reconnect and repeatedly replay the same operations, including a lost acknowledgement. Central stock and sales apply each ID once; cursor and outcome survive restart. |
| T-15 | FR-13, FR-14 | Submit a sequence gap, invalid branch authority and malformed operation. Reject and retain for visible reconciliation; no silent overwrite or unauthorized stock change. |
| T-16 | FR-09, FR-14, FR-15 | Disconnect destination during dispatch. Show stale status and prevent receiving an unknown dispatch; receive only after synchronization. |
| T-17 | NFR-04, NFR-08 | Restore encrypted local and central backups into an isolated environment, verify balances and queued operations, and record the actual recovery point/time. |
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
| T-25 | NFR-05, NFR-06 | Run representative workload after hardware discovery; record results against agreed targets. Verify keyboard operation, contrast and desktop/mobile layouts. |
| T-26 | NFR-07, NFR-03 | Review data access, retention, encryption, provider terms and privacy/legal obligations with designated stakeholders; resolve findings before rollout. |

## 4. Pilot Exit Checklist

- Opening balances are imported, checked against physical counts and approved for both branches.
- Offline, restart, duplicate replay, transfer and reconciliation cases pass with no lost or duplicated committed sales.
- At least one local and one central backup restore succeeds and the measured recovery point is acceptable to the owner.
- Roles, AI access, session expiry and staff training are approved; stale data and failures are visible.
- GST/tax and legal requirements are reviewed separately before actual billing; demo receipts are not represented as compliant invoices.
- Owner and branch representatives sign off on the pilot and known unresolved issues.