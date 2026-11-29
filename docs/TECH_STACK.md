# Technology Stack and Agent Guidelines

**Status:** Selected direction, subject to the Windows offline proof of concept.  
**Audience:** Developers and AI coding agents working on the product.

The existing browser application is a demo, not the production system. Read [product requirements](PRD.md), [architecture](ARCHITECTURE.md) and [test and acceptance](TEST_AND_ACCEPTANCE.md) before implementing a production workflow.

## 1. Selected Stack

| Area | Choice | Responsibility |
| --- | --- | --- |
| Language | TypeScript | Shared application, API and desktop code where practical. |
| Web UI | React, TypeScript and Vite | Responsive owner and management interface; shared UI with the counter where appropriate. |
| Windows counter | Electron with React and TypeScript | Installed application for the single offline-capable counter at each branch. |
| Counter storage | SQLite | Local inventory, sales, movement ledger and durable synchronization outbox. |
| Central backend | Node.js and NestJS | Authenticated API, permissions, reporting, synchronization and AI orchestration. |
| Central database | PostgreSQL | Consolidated branch records and reporting. |
| Central data access | Prisma | PostgreSQL schema, data access and reviewed migrations. |
| Local schema | Versioned SQLite migrations | Manage counter schema independently; select the SQLite driver after the Windows proof of concept. |
| Automated testing | Vitest and Playwright | Unit/integration and end-to-end coverage, including offline workflows. |
| Product AI | Hosted model API behind the backend | Permission-scoped assistant and human-reviewed product drafts; provider remains to be selected. |
| Anomaly alerts | Explainable rules or validated statistical methods | Provide evidence-based alerts for human review, not autonomous decisions. |

Use supported stable versions and lock dependencies when the production project is initialized. Do not invent exact version pins, packages, repository layout or deployment infrastructure until they are selected and tested. AWS hosting in the Mumbai region is a candidate, not an approved commitment; choose hosting after cost, security and legal review.

## 2. Windows Counter Requirements

- Target the actual Windows 10 or Windows 11 editions installed at the branches. Confirm edition, architecture, RAM, disk space and security-update status. Prefer supported Windows 11 installations where possible; Windows 10 support varies by edition and update arrangement.
- Bundle the assets and application dependencies required to launch and bill without internet. Do not depend on a CDN at runtime for essential UI, fonts or code.
- Provision the counter online before offline use. A bounded offline session policy is required; new-user provisioning and immediate remote revocation are not available while disconnected.
- Package a signed Windows build and test installation, upgrade, restart, backup and recovery. Confirm native SQLite driver compatibility with the chosen Electron and Windows versions.
- Internet loss must not prevent a previously authorized local sale. Power loss, hardware failure and expired offline sessions are separate failure cases; do not claim automatic failover.
- Electron uses more memory than lighter desktop alternatives. Benchmark on both real counters before final approval. Tauri is a fallback if the Electron proof of concept fails hardware or resource requirements; changing the stack requires an explicit decision.

## 3. Offline Data and Synchronization

The branch counter is the sole writer for its branch's operational stock. Other devices use the online central system and see the most recently synchronized data. A central request that affects local stock is an authorized command requiring acknowledgement by that branch's counter.

1. Validate cached authorization, price version and local stock.
2. In one SQLite transaction write the sale and lines, stock movements, balance projection, audit event and durable outbox operation. Commit all or none.
3. Give each operation a stable unique ID, branch/device ID, monotonic device sequence and schema version. Store timestamps for audit, not as the sole ordering mechanism.
4. On reconnect, deliver operations in order over authenticated HTTPS. Persist retries and acknowledgements; server deduplication and business changes must commit atomically.
5. Preserve rejected operations for visible, authorized and audited reconciliation. Never silently discard an operation or overwrite a finalized sale.
6. Dispatch transfers from the source counter, track in-transit stock and receive at the destination only after the dispatch has synchronized there. Show last-sync status and stale cross-branch data.

SQLite and PostgreSQL do not provide this protocol automatically. Implement and test it explicitly; see [architecture](ARCHITECTURE.md) and [workflows](WORKFLOWS.md).

## 4. Security and AI Boundaries

- Use Electron context isolation and sandboxing where supported, disable renderer Node integration, and expose only a minimal, validated preload API. Do not load remote content into privileged windows.
- Keep database and filesystem access behind the desktop process or a carefully isolated local service. Restrict IPC operations by action and input; do not expose unrestricted shell or database access to the renderer.
- Protect credentials with platform-appropriate secure storage, use TLS for network traffic, enforce least-privilege permissions and protect local and central backups. Credential storage alone does not encrypt the SQLite database; decide and verify at-rest protection separately.
- Product AI requests go through the backend with server-controlled, permission-scoped data tools. Do not allow arbitrary SQL or autonomous sales, stock changes or product creation. Validate untrusted model output and require human approval before saving a product draft.
- Product AI and the AI coding agents developing the system are separate concerns. AI provider failure or network loss must not block local billing. Demo AI and sync simulations must be labeled.

## 5. Agent Development Rules

- Read the existing requirements and nearby code before proposing or changing implementation. Keep changes small, scoped and consistent with the approved architecture.
- Add or update tests for changes. Run focused tests first, then any required broader checks; report failures and unverified assumptions clearly.
- Do not apply agent-generated database migrations or deploy to production without explicit human approval. Review migration data impact, backups and rollback or recovery before approval.
- Do not commit credentials, secrets or real customer data. Use fictional seed data and keep privileged operations behind authorization checks.
- Do not claim a feature is production-ready merely because it was generated. Human review is required for security, financial logic, synchronization, migrations and deployment.
- Preserve the existing demo and user changes unless a task explicitly requires modifying them. GST invoicing was approved for development on 2026-11-28 (see [business decisions](BUSINESS_DECISIONS.md) §7) and needs the shop accountant's review before real use. Payment-provider confirmation remains deferred. Barcode scanning was approved for the demo on 2026-11-24; production use needs scanner hardware testing.

## 6. Required Proof of Concept and Acceptance Gate

Before committing to the production counter implementation, run a Windows proof of concept on representative branch hardware:

1. Install the packaged app, provision it online, disconnect the internet and launch it again.
2. Complete several sales and confirm that each sale, stock deduction and outbox record is committed together.
3. Interrupt and restart the app around transaction boundaries; committed work survives and incomplete work has no partial effect.
4. Reconnect and repeatedly replay the queue, including a lost acknowledgement. The central service applies each operation exactly once and exposes rejected events.
5. Test installation, startup, memory usage and responsiveness on both counters; agree measurable thresholds with the owner before signoff.
6. Verify encrypted backup and recovery procedures, device credential handling, offline session expiry and visible sync status.

Windows version and hardware details, Electron packaging and SQLite driver, offline session expiry, AI provider, hosting and security review remain open decisions. See [test and acceptance](TEST_AND_ACCEPTANCE.md) for broader verification.