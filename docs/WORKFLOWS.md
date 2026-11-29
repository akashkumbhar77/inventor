# Operational Workflows

These are proposed production workflows. Operations on a branch's stock are committed by that branch's registered counter. See [architecture](ARCHITECTURE.md) for offline authority and [data flows](DATA_FLOW_DIAGRAMS.md) for system boundaries.

## 1. Sale and Offline Synchronization

```mermaid
sequenceDiagram
  actor Cashier
  participant UI as Counter UI
  participant Local as Local service and SQLite
  participant Central as Central sync service
  Cashier->>UI: Build cart and complete sale
  UI->>Local: Submit sale with cached authorization
  Local->>Local: Validate available stock and price version
  alt Invalid or unauthorized
    Local-->>UI: Reject with reason and no transaction
  else Valid
    Local->>Local: Atomically commit sale, movements, audit and outbox
    Local-->>UI: Confirm local sale
    opt Internet available now or later
      Local->>Central: Send ordered operation and unique ID
      alt First valid delivery
        Central->>Central: Commit business effect and deduplication outcome
        Central-->>Local: Acknowledge
      else Duplicate delivery
        Central-->>Local: Return prior outcome without reapplying
      else Gap or invalid operation
        Central-->>Local: Reject with reason
        Local-->>UI: Show unresolved sync issue
      end
    end
  end
```

If the counter is interrupted, committed transactions and the outbox survive restart; an uncommitted transaction has no partial effect. Retry transient errors; retain rejected records for an authorized, audited resolution. An expired offline session blocks new protected operations until authorization can be renewed online.

## 2. Returns

1. Locate the original sale at the appropriate branch and verify permission and remaining returnable quantity.
2. Record returned quantity, condition, refund method and authorized amount. An item marked unsellable does not increase sellable stock.
3. Atomically write the return, eligible stock movement, audit and outbox entry. Reject excess returns or unauthorized refunds without changing stock.

## 3. Purchasing and Partial Receiving

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> Issued: authorize order
  Draft --> Canceled: cancel
  Issued --> PartiallyReceived: receive some units
  Issued --> Received: receive all units
  PartiallyReceived --> PartiallyReceived: receive more units
  PartiallyReceived --> Received: receive remaining units
  PartiallyReceived --> ClosedWithDiscrepancy: approve outstanding difference
  Received --> Closed: close order
```

Each accepted receipt creates its own document and positive inventory movement. The operator records discrepancies rather than silently treating ordered quantity as received. Direct receiving is allowed without a purchase order when authorized.

## 4. Branch Transfer

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> Canceled: cancel before dispatch
  Draft --> Dispatched: source commits stock deduction
  Dispatched --> PartiallyReceived: destination confirms some units
  Dispatched --> Received: destination confirms all units
  PartiallyReceived --> PartiallyReceived: confirm further units
  PartiallyReceived --> Received: all quantities accounted for
  Dispatched --> Discrepancy: shortage or damage reported
  PartiallyReceived --> Discrepancy: unresolved difference
  Discrepancy --> Resolved: authorized audited resolution
```

At dispatch, quantity leaves source sellable stock and is recorded as in transit. Destination can only confirm a dispatch it has received through synchronization. Partial receipts add accepted units only; remaining units stay in transit or enter a documented discrepancy process. After dispatch, reversal is an audited business operation, not deletion.

## 5. AI-Assisted Product Entry

1. An authorized user submits a description or document while online.
2. The service sends only approved data to the selected provider and validates returned fields as an untrusted draft.
3. The user reviews and edits the draft. The system checks SKU uniqueness and other catalog rules.
4. On explicit approval, an authorized catalog operation saves the product and is audited. A rejected or unavailable AI request changes nothing.

## 6. Failure Handling

- **Internet outage:** local authorized billing continues; central reports show stale branch data. AI provider features may be unavailable.
- **Counter failure:** recover using the approved backup or reconnect procedure; no automatic offline failover is assumed. The recovery point depends on the latest usable backup or sync.
- **Rejected synchronization:** preserve the operation and details, alert the operator, and use an authorized audited reconciliation procedure. Never silently discard a sale.
- **Security or authorization expiry:** deny protected actions when the locally cached session expires; provision or renew online according to the agreed policy.