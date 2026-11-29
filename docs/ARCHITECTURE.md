# System Architecture

This is the proposed production design, not the current browser-only prototype. The prototype stores demo data in one browser and has no production sync, server authorization or connected AI.

## 1. Deployment and Boundaries

```mermaid
flowchart LR
  subgraph BranchA["Branch A - one counter"]
    AU["Cashier / manager"] --> AUI["Installed counter UI"]
    AUI --> AService["Local application service"]
    AService --> ADB[("SQLite: ledger + outbox")]
  end
  subgraph BranchB["Branch B - one counter"]
    BU["Cashier / manager"] --> BUI["Installed counter UI"]
    BUI --> BService["Local application service"]
    BService --> BDB[("SQLite: ledger + outbox")]
  end
  subgraph Central["Central hosted environment"]
    API["Authenticated API + sync service"] --> DB[("PostgreSQL")]
    API --> AI["Permission-scoped AI orchestration"]
    DB --> Backup[("Encrypted backups")]
  end
  AService <-->|"HTTPS when online"| API
  BService <-->|"HTTPS when online"| API
  Owner["Owner / authorized online device"] --> Web["Responsive web UI"]
  Web --> API
  AI --> Provider["Approved AI provider"]
```

The selected direction is React and TypeScript for the UI, Electron for the installed Windows counter, and SQLite for local data. A Windows proof of concept on the actual hardware is required before the counter choice is final. A Node.js and NestJS API owns authorization, central reporting, synchronization and AI orchestration; PostgreSQL holds central consolidated records. Online devices use the central web application; they are not independent offline writers. See [technology stack and agent guidelines](TECH_STACK.md).

## 2. Authority and Consistency

- The provisioned counter is the single writer for its branch's operational inventory. A central user submits an authorized command that requires counter acknowledgement; it does not bypass local stock authority.
- The central service owns user access, master catalog and price versions. Counters apply accepted versions at a defined boundary; completed sales preserve their original snapshots.
- A branch's local sale and stock balance are authoritative for that counter's committed work. Central reports and the other branch see only acknowledged synchronized operations, with freshness indicators.
- Transfers deduct at source dispatch, remain in transit and add at destination receipt. Receipt cannot occur until the dispatch has reached the destination through synchronization.
- Device registration, first data sync, new user setup and server-side revocation require internet. Offline sessions use cached grants with an agreed expiry. A disconnected device cannot receive immediate revocation.

## 3. Atomic Operations and Sync

1. For a sale, validate cached authorization, price version and available local stock.
2. In one SQLite transaction write the sale and lines, inventory movements, balance projection, audit event and outbox operation. Commit all or none.
3. Give each operation a UUID or ULID, branch ID, device ID, monotonic device sequence, schema version and recorded timestamp. Device sequence, not wall-clock order, controls per-device ordering.
4. On reconnect, send pending operations in sequence over authenticated HTTPS. Retry transient failures with bounded exponential backoff; retain the queue through restarts.
5. In one central transaction validate branch/device authority, expected sequence and schema; persist deduplication and apply the business effect. A duplicate operation ID returns its prior outcome without applying the effect again.
6. Persist acknowledgement and cursor locally. Reject gaps and invalid operations visibly by pausing that device's queue; accept and flag business anomalies in work the counter already committed (decided 2026-11-29, [sync plan](SYNC_PLAN.md) §4.3). Never discard rejected work or silently overwrite finalized sales. An authorized reconciliation workflow records the reason and resolution.

Clock skew and unsupported versions are observable. The operator sees last successful sync, pending count and failures. Reconciliation is a business process, not automatic last-write-wins replacement.

## 4. Security, Resilience and Operations

- TLS in transit, least-privilege roles, proven password hashing, platform-protected device credentials and scoped APIs. Avoid secrets in browser localStorage.
- Encrypt local and central backups; monitor success and periodically test restore. Set recovery point/time objectives after hardware discovery. A local failure during an outage can lose work since the last usable backup; recovery is not automatic failover.
- Use versioned schema migrations, signed builds, tested upgrades/rollback and health metrics for sync age, rejection count, queue depth, disk and backup status. Prefer India-region hosting subject to provider and legal review.
- AI has no direct unrestricted database access. A server-owned allowlist provides scoped, auditable data; AI output is untrusted. Provider availability must not affect local sales.

## 5. Tradeoffs and Open Decisions

Offline billing survives internet loss, not an unpowered or failed counter. A UPS, local backup routine and recovery drill are recommended. Counter OS, packaging, offline-session duration, central command UX, conflict resolution authority, hosting, valuation and retention require discovery. See [data model](DATABASE_DESIGN.md), [data flows](DATA_FLOW_DIAGRAMS.md) and [workflows](WORKFLOWS.md).