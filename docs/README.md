# Stockroom Documentation

This directory contains the planning and requirements documents for a two-branch electronics retail system. The existing browser application is a **prototype**; the production architecture, offline synchronization and connected AI described here are proposed, not implemented.

## Documents

1. [Product requirements](PRD.md): scope, users, workflows, demo goals and rollout.
2. [Software requirements](SOFTWARE_REQUIREMENTS.md): numbered functional and nonfunctional requirements and permissions.
3. [Architecture](ARCHITECTURE.md): counter, central service, offline ownership, synchronization and security.
4. [Database design](DATABASE_DESIGN.md): logical entities, Mermaid ER diagrams, constraints and ledger.
5. [Class diagrams](CLASS_DIAGRAM.md): conceptual domain classes and relationships.
6. [Data-flow diagrams](DATA_FLOW_DIAGRAMS.md): context, system processes, offline sales, receiving, transfers and AI.
7. [Operational workflows](WORKFLOWS.md): sequences, state transitions and failure handling.
8. [AI requirements](AI_REQUIREMENTS.md): assistant, anomaly alerts, product drafts and safeguards.
9. [Test and acceptance plan](TEST_AND_ACCEPTANCE.md): requirement-linked verification and pilot exit criteria.
10. [Technology stack and agent guidelines](TECH_STACK.md): selected stack, Windows proof of concept and development safeguards.
11. [Business decisions](BUSINESS_DECISIONS.md): permissions, workflows, hardware and open offline policies for owner review.
12. [Delivery plan](DELIVERY_PLAN.md): milestones and concrete offline acceptance scenarios.
13. [Fictional sample data](SAMPLE_DATA.md): synthetic products, stock, purchase order and sale examples.
14. [ECC installation](ECC.md): installed Copilot adapter, VS Code prompts and limitations.
15. [Windows test install](WINDOWS_POC.md): building the test installer, recording each laptop and the proof-of-concept checks.
16. [Central server and sync plan](SYNC_PLAN.md): proposed sync protocol, rejection and restore handling, delivery slices and open decisions.
17. [Hosting on Railway](HOSTING_RAILWAY.md): the central server's Railway configuration, first deployment steps and open gaps.

## Reading the Diagrams

Diagrams use Mermaid code blocks, which render in compatible Markdown viewers. Data-flow diagrams use rectangles for external actors/services, rounded shapes for processes and cylinders for data stores. Diagrams are conceptual: exact implementation classes, table names and deployment packaging remain subject to engineering validation.

## Agreed Boundaries

- Two branches, one counter each, approximately 100 customers daily across both; actual branch names and hardware remain unconfirmed.
- Billing must work without internet on each previously provisioned counter. Other devices use the online central system.
- GST invoicing is deferred. A demo receipt is not a GST-compliant invoice. Barcode scanning is in the demo only; production use needs testing with the branches' scanners.
- AI assistance is permission-scoped and requires human approval for product creation; demo AI is simulated unless clearly identified otherwise.
- Local and cross-branch data may differ while disconnected. A failed counter does not automatically fail over to another offline device.

Resolve the open decisions in the PRD and obtain appropriate legal and accounting review before production use.