# Data Flow Diagrams

These diagrams describe the proposed production design. Rectangles are external actors or services, rounded boxes are processes, and cylinders are data stores. Local and central trust boundaries are shown where relevant. See [architecture](ARCHITECTURE.md) for security and authority rules.

## 1. Context: Level 0

```mermaid
flowchart LR
  Staff["Cashier / manager"] -->|"Sales, receipts, transfers"| System(["Retail system"])
  System -->|"Local stock and transaction status"| Staff
  Owner["Owner"] -->|"Reports and authorized questions"| System
  System -->|"Reports, freshness, answers"| Owner
  Supplier["Supplier"] -->|"Goods and delivery details"| Staff
  System -->|"Scoped AI request, online only"| AI["Approved AI provider"]
  AI -->|"Untrusted response"| System
```

The supplier is a real-world external actor; no supplier software integration is assumed. The AI provider sees only data permitted by the approved integration and policy.

## 2. Main Processes: Level 1

```mermaid
flowchart LR
  Staff["Branch staff"] --> POS(["1. Sell and return"])
  Staff --> Receiving(["2. Receive / adjust"])
  Staff --> Transfer(["3. Dispatch / receive transfer"])
  subgraph Branch["Branch counter trust boundary"]
    POS --> Local[("Local SQLite: transactions + ledger")]
    Receiving --> Local
    Transfer --> Local
    Local --> Queue[("Durable outbox")]
  end
  Queue -->|"Authenticated HTTPS when online"| Sync(["4. Validate and synchronize"])
  subgraph Central["Central service trust boundary"]
    Sync --> CentralDB[("PostgreSQL: consolidated records")]
    CentralDB --> Reports(["5. Reports and authorized AI tools"])
  end
  Reports --> Owner["Owner / authorized user"]
  Reports -->|"Approved scoped request"| Provider["AI provider"]
  Provider --> Reports
```

The ledger and outbox are committed in the same local transaction. The diagram separates them logically; they reside in SQLite. Central results represent synchronized data and may lag.

## 3. Offline Sale and Synchronization: Level 2

```mermaid
flowchart TD
  Cashier["Cashier"] --> Cart(["Select products and payment"])
  Cart --> Validate(["Validate cached permission, price and local stock"])
  Validate -->|"Valid"| Commit(["Commit sale, movements, audit and outbox atomically"])
  Validate -->|"Invalid"| Error["Show actionable error"]
  Commit --> Local[("Local SQLite")]
  Local --> Receipt["Show completed local sale"]
  Local -->|"When online, ordered operations"| Server(["Authenticate, validate sequence and deduplicate"])
  Server -->|"New valid operation"| Central[("Central records + deduplication outcome")]
  Server -->|"Previously applied"| Ack["Return existing outcome"]
  Central --> Ack
  Ack --> Mark(["Persist acknowledgement and cursor locally"])
  Server -->|"Gap or invalid operation"| Reconcile["Visible reconciliation queue"]
  Reconcile -->|"Authorized audited decision"| Server
```

The central transaction persists deduplication and business effects together. A rejection is retained and cannot be reported as a successful sync.

## 4. Receiving and Branch Transfers: Level 2

```mermaid
flowchart LR
  Supplier["Supplier / delivery"] --> Receive(["Validate received quantities"])
  PO[("Purchase order, optional")] --> Receive
  Receive --> SourceDB[("Receiving branch ledger + outbox")]
  Manager["Authorized staff"] --> Dispatch(["Dispatch transfer"])
  Dispatch --> SourceDB
  SourceDB -->|"Synced dispatch"| Central[("Central transfer in transit")]
  Central -->|"Synced to destination"| Dest(["Confirm quantities at destination"])
  Dest --> DestDB[("Destination ledger + outbox")]
  DestDB -->|"Synced receipt"| Central
  Dest -->|"Shortage / discrepancy"| Review["Authorized review"]
```

Receiving and dispatch are written by the relevant branch counter. The destination cannot receive an unknown dispatch while disconnected; it must wait for synchronization. Partial receipts do not make the remaining quantity available.

## 5. AI Request: Level 2

```mermaid
flowchart LR
  User["Authorized user"] --> Request(["Submit question or product input"])
  Request --> Auth(["Check user, branch, intent and permissions"])
  Auth --> Tools(["Query allowlisted data or prepare draft"])
  Tools --> Data[("Scoped central data")]
  Data --> Tools
  Tools --> Provider["Approved AI provider"]
  Provider --> Validate(["Validate untrusted response and attach evidence"])
  Validate --> Result["Answer / alert / proposed product draft"]
  Result -->|"Explicit authorized approval only"| Save(["Validate and save product"])
```

The provider has no unrestricted database access or action capability. Business answers display data period and freshness; offline cloud-AI unavailability does not block counter billing. Product approval uses normal authorized catalog commands and validation.