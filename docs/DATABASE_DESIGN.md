# Database Design

Status: logical production model. Names and fields guide implementation; this is not a deployed schema. See [architecture](ARCHITECTURE.md) for storage ownership and synchronization.

## 1. Design Principles

- PostgreSQL stores consolidated central records; each counter uses SQLite for its branch's working data, durable ledger and outbox.
- Use UUID or ULID identifiers. Store money as integer paise and define rounding before implementation. Quantities are positive integers for individual retail units; movements have signed integer quantities.
- Finalized sale lines snapshot SKU, description, unit price and discount. Historical sales do not change when the catalog changes.
- Inventory balance is a projection of immutable movements, not an independently editable source of truth. Audit corrections through compensating entries.
- The branch counter is the only writer of local operational stock. Central data is eventually consistent and includes sync freshness.

## 2. Organization and Catalog

```mermaid
erDiagram
  ORGANIZATION ||--o{ BRANCH : contains
  ORGANIZATION ||--o{ APP_USER : employs
  APP_USER ||--o{ USER_BRANCH_GRANT : receives
  BRANCH ||--o{ USER_BRANCH_GRANT : scopes
  BRANCH ||--o{ DEVICE : registers
  ORGANIZATION ||--o{ PRODUCT : owns
  CATEGORY ||--o{ PRODUCT : groups
  PRODUCT ||--|{ PRODUCT_VARIANT : has
  PRODUCT_VARIANT ||--o{ PRICE_VERSION : priced_by
  BRANCH ||--o{ BRANCH_PRODUCT_SETTING : configures
  PRODUCT_VARIANT ||--o{ BRANCH_PRODUCT_SETTING : configured_for
  PRODUCT_VARIANT ||--o{ SERIAL_ITEM : optionally_tracks
  ORGANIZATION {
    uuid id PK
    string name
  }
  BRANCH {
    uuid id PK
    uuid organization_id FK
    string name
  }
  APP_USER {
    uuid id PK
    uuid organization_id FK
    string status
  }
  USER_BRANCH_GRANT {
    uuid user_id FK
    uuid branch_id FK
    uuid role_id FK
  }
  DEVICE {
    uuid id PK
    uuid branch_id FK
    string status
    datetime last_sync_at
  }
  CATEGORY {
    uuid id PK
    string name
  }
  PRODUCT {
    uuid id PK
    uuid organization_id FK
    uuid category_id FK
    string name
    string status
  }
  PRODUCT_VARIANT {
    uuid id PK
    uuid product_id FK
    string sku
    string attributes
    boolean serial_tracked
  }
  PRICE_VERSION {
    uuid id PK
    uuid variant_id FK
    int sale_price_paise
    int cost_paise
    datetime effective_at
  }
  BRANCH_PRODUCT_SETTING {
    uuid branch_id FK
    uuid variant_id FK
    int reorder_level
  }
  SERIAL_ITEM {
    uuid id PK
    uuid variant_id FK
    uuid branch_id FK
    string serial_number
    string status
  }
```

Additional authorization records include `Role`, role permissions and sessions. `UserBranchGrant` references a role; exact permission granularity is pending policy decisions. SKU is unique within an organization, including archived variants; implementation can denormalize organization ID or enforce uniqueness through a suitable constraint. Serial/IMEI uniqueness and privacy handling require product-policy confirmation.

## 3. Inventory and Commercial Documents

```mermaid
erDiagram
  BRANCH ||--o{ INVENTORY_BALANCE : holds
  PRODUCT_VARIANT ||--o{ INVENTORY_BALANCE : counted_as
  BRANCH ||--o{ INVENTORY_MOVEMENT : records
  PRODUCT_VARIANT ||--o{ INVENTORY_MOVEMENT : moves
  SUPPLIER ||--o{ PURCHASE_ORDER : supplies
  PURCHASE_ORDER ||--|{ PURCHASE_ORDER_LINE : contains
  PURCHASE_ORDER ||--o{ GOODS_RECEIPT : may_receive
  GOODS_RECEIPT ||--|{ GOODS_RECEIPT_LINE : contains
  SALE ||--|{ SALE_LINE : contains
  SALE ||--o{ PAYMENT : records
  SALE ||--o{ SALE_RETURN : references
  SALE_RETURN ||--|{ RETURN_LINE : contains
  SALE_LINE ||--o{ RETURN_LINE : returned_against
  TRANSFER ||--|{ TRANSFER_LINE : contains
  PRODUCT_VARIANT ||--o{ SALE_LINE : sold_as
  PRODUCT_VARIANT ||--o{ TRANSFER_LINE : transferred_as
  INVENTORY_BALANCE {
    uuid branch_id FK
    uuid variant_id FK
    int quantity
  }
  INVENTORY_MOVEMENT {
    uuid id PK
    uuid operation_id
    uuid branch_id FK
    uuid variant_id FK
    int signed_quantity
    string reason
    string source_reference
    uuid actor_id FK
    datetime recorded_at
  }
  SUPPLIER {
    uuid id PK
    string name
  }
  PURCHASE_ORDER {
    uuid id PK
    uuid supplier_id FK
    uuid branch_id FK
    string status
  }
  PURCHASE_ORDER_LINE {
    uuid id PK
    uuid order_id FK
    uuid variant_id FK
    int ordered_quantity
    int expected_cost_paise
  }
  GOODS_RECEIPT {
    uuid id PK
    uuid branch_id FK
    uuid purchase_order_id FK
    datetime received_at
  }
  GOODS_RECEIPT_LINE {
    uuid id PK
    uuid receipt_id FK
    uuid variant_id FK
    uuid purchase_order_line_id FK
    int received_quantity
  }
  SALE {
    uuid id PK
    uuid branch_id FK
    uuid actor_id FK
    int total_paise
    datetime completed_at
  }
  SALE_LINE {
    uuid id PK
    uuid sale_id FK
    uuid variant_id FK
    string sku_snapshot
    string description_snapshot
    int unit_price_paise
    int quantity
    int discount_paise
  }
  PAYMENT {
    uuid id PK
    uuid sale_id FK
    string method
    int amount_paise
  }
  SALE_RETURN {
    uuid id PK
    uuid sale_id FK
    uuid actor_id FK
    datetime created_at
  }
  RETURN_LINE {
    uuid id PK
    uuid return_id FK
    uuid sale_line_id FK
    int quantity
    boolean sellable
  }
  TRANSFER {
    uuid id PK
    uuid source_branch_id FK
    uuid destination_branch_id FK
    string status
  }
  TRANSFER_LINE {
    uuid id PK
    uuid transfer_id FK
    uuid variant_id FK
    int dispatched_quantity
    int received_quantity
  }
```

`GoodsReceipt.purchase_order_id` and its line reference are nullable for direct receiving. A transfer uses distinct source and destination branch foreign keys. A transfer's remaining quantity is dispatched minus received and resolved discrepancies; corrections require explicit audited movements. In-transit quantity is not available at either branch. Model receipt events separately if multiple partial receipts are required; do not overwrite their history.

## 4. Operations, AI and Constraints

| Record | Purpose / essential fields |
| --- | --- |
| AuditEvent | ID, actor, device, branch, action, entity reference, timestamp and before/after references where permitted. |
| SyncOutbox | Operation ID, device, branch, sequence, schema version, payload, status, attempts and created time; durable on counter. |
| SyncInbox / SyncCursor / SyncError | Central deduplication outcome and ordered cursor; persistent errors and reconciliation decisions. |
| BackupRecord | Device or central scope, completion time, outcome, protected location reference and last restore test. |
| AIInsight | Type, evidence references, data period, generation method/version and review status. |
| AIConversation / AIAssistDraft | Authorized user/branch scope, minimal retained content, validated suggestion and review status, subject to retention policy. |

Enforce unique `(organization, SKU)`, `(branch, variant)` balance and settings, `(device, sequence)` and operation IDs. Validate foreign keys, positive document quantities, distinct transfer branches, authorized states and returned quantity not exceeding net sold. The central server records deduplication and business effects in the same transaction. Use indexes on branch/variant, transaction time, source references and sync status; confirm exact indexes against measured queries.

## 5. Lifecycle and Recovery

Use versioned migrations for SQLite and PostgreSQL. Test upgrade and restore with production-like data before deployment. Inventory projections must be rebuildable and reconciled with ledger movements. Opening stock is an authorized movement, not an unexplained balance edit. Define retention, encryption, backup schedule and recovery objectives during discovery. Serial-item associations for specific sale, receipt and transfer lines must be added if serial tracking is enabled; do not infer them from aggregate quantities.