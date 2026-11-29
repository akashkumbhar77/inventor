# Project Instructions

- The current browser application is a demo, not a production inventory system. Do not present simulated data, synchronization or AI as live.
- Before implementation, consult [product requirements](docs/PRD.md), [technology stack](docs/TECH_STACK.md) and the relevant [acceptance tests](docs/TEST_AND_ACCEPTANCE.md). The [documentation index](docs/README.md) lists the rest.
- The selected production direction is TypeScript, React, Electron, SQLite, NestJS and PostgreSQL; Electron is subject to the Windows proof-of-concept gate. Preserve the existing demo unless the task requires changing it.
- Branch counters are the single writers for their local stock. A local sale, ledger change and synchronization outbox entry must commit atomically; retries must not duplicate business effects.
- Keep GST invoicing, barcode scanning and automated payment confirmation out of scope unless explicitly approved. Use fictional data and do not commit secrets or customer data.
- Treat unresolved business policies as decisions to confirm, not permission to invent rules. See [business decisions](docs/BUSINESS_DECISIONS.md) and [delivery plan](docs/DELIVERY_PLAN.md).
- Make focused changes, add relevant tests, run the narrowest applicable checks first and report anything unverified. No production application build or test commands exist yet; do not claim otherwise.
- Do not apply agent-generated database migrations or deploy to production without explicit human approval. Human review is required for security, financial logic, synchronization and recovery.