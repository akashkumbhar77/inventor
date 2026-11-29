# Conceptual Class Diagrams

These Mermaid UML-style diagrams describe proposed domain responsibilities, not classes implemented in the prototype. Persistence and foreign keys are specified in [database design](DATABASE_DESIGN.md). IDs are UUID/ULID values; money values are integer paise.

## 1. Catalog and Inventory

```mermaid
classDiagram
  class Branch {
    +id: UUID
    +name: string
  }
  class Product {
    +id: UUID
    +name: string
    +status: ProductStatus
    +archive(): void
  }
  class ProductVariant {
    +id: UUID
    +sku: string
    +serialTracked: boolean
  }
  class BranchProductSetting {
    +reorderLevel: int
  }
  class InventoryBalance {
    +quantity: int
    +available(): int
  }
  class InventoryMovement {
    +id: UUID
    +signedQuantity: int
    +reason: string
    +recordedAt: datetime
  }
  class InventoryService {
    +receive(branchId, variantId, quantity): Movement
    +adjust(branchId, variantId, quantity, reason): Movement
    +reconcile(branchId, variantId): Result
  }
  Product "1" *-- "1..*" ProductVariant
  Branch "1" -- "0..*" InventoryBalance
  ProductVariant "1" -- "0..*" InventoryBalance
  Branch "1" -- "0..*" BranchProductSetting
  ProductVariant "1" -- "0..*" BranchProductSetting
  InventoryBalance "1" .. "0..*" InventoryMovement : projected from
  InventoryService ..> InventoryMovement : creates
```

## 2. Purchasing, Sales and Returns

```mermaid
classDiagram
  class Supplier {
    +id: UUID
    +name: string
  }
  class PurchaseOrder {
    +id: UUID
    +status: OrderStatus
    +close(): void
  }
  class PurchaseOrderLine {
    +variantId: UUID
    +orderedQuantity: int
    +expectedCostPaise: int
  }
  class GoodsReceipt {
    +id: UUID
    +branchId: UUID
    +record(): void
  }
  class GoodsReceiptLine {
    +variantId: UUID
    +quantity: int
  }
  class Sale {
    +id: UUID
    +branchId: UUID
    +totalPaise: int
    +complete(): void
  }
  class SaleLine {
    +variantId: UUID
    +descriptionSnapshot: string
    +quantity: int
    +unitPricePaise: int
  }
  class Payment {
    +method: string
    +amountPaise: int
  }
  class SaleReturn {
    +id: UUID
    +record(): void
  }
  class ReturnLine {
    +quantity: int
    +sellable: boolean
  }
  Supplier "1" -- "0..*" PurchaseOrder
  PurchaseOrder "1" *-- "1..*" PurchaseOrderLine
  PurchaseOrder "0..1" -- "0..*" GoodsReceipt
  GoodsReceipt "1" *-- "1..*" GoodsReceiptLine
  Sale "1" *-- "1..*" SaleLine
  Sale "1" *-- "0..*" Payment
  Sale "1" -- "0..*" SaleReturn
  SaleReturn "1" *-- "1..*" ReturnLine
  SaleLine "1" -- "0..*" ReturnLine
```

## 3. Transfers, Synchronization and AI

```mermaid
classDiagram
  class Transfer {
    +id: UUID
    +sourceBranchId: UUID
    +destinationBranchId: UUID
    +status: TransferStatus
    +dispatch(): void
    +receive(): void
  }
  class TransferLine {
    +variantId: UUID
    +dispatchedQuantity: int
    +receivedQuantity: int
  }
  class SyncOperation {
    +id: UUID
    +deviceId: UUID
    +branchId: UUID
    +sequence: int
    +status: SyncStatus
  }
  class SyncService {
    +submit(operation): SyncOutcome
    +reconcile(operationId, decision): void
  }
  class AuditEvent {
    +id: UUID
    +actorId: UUID
    +action: string
    +recordedAt: datetime
  }
  class AIInsight {
    +id: UUID
    +type: string
    +evidence: EvidenceReference
    +status: ReviewStatus
  }
  class AIProductDraft {
    +fields: DraftFields
    +status: ReviewStatus
    +approve(): void
  }
  class AIService {
    +answer(scopedQuestion): GroundedAnswer
    +suggestProduct(input): AIProductDraft
  }
  Transfer "1" *-- "1..*" TransferLine
  SyncService ..> SyncOperation : submits
  SyncService ..> AuditEvent : records resolution
  AIService ..> AIInsight : presents
  AIService ..> AIProductDraft : proposes
```

Methods illustrate domain boundaries; authorization, transactionality, validation and audit are mandatory even when not shown on every method. AI draft approval is an authorized human action, not an autonomous AI operation.