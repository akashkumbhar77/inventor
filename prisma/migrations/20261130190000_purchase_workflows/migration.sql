-- Purchase orders and receipts reported by counters. This migration is proposed for review and is not applied automatically.
CREATE TABLE "purchase_order" (
  "id" TEXT NOT NULL,
  "operation_id" TEXT NOT NULL,
  "branch_id" TEXT NOT NULL,
  "supplier_name" TEXT NOT NULL,
  "reference" TEXT,
  "status" TEXT NOT NULL DEFAULT 'open',
  "created_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "purchase_order_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "purchase_order_status_check" CHECK ("status" IN ('open', 'closed'))
);

CREATE TABLE "purchase_order_line" (
  "purchase_order_id" TEXT NOT NULL,
  "sku" TEXT NOT NULL,
  "ordered_quantity" INTEGER NOT NULL,
  "received_quantity" INTEGER NOT NULL DEFAULT 0,
  "unit_cost_paise" BIGINT NOT NULL,
  CONSTRAINT "purchase_order_line_quantity_check" CHECK ("ordered_quantity" > 0 AND "received_quantity" >= 0 AND "received_quantity" <= "ordered_quantity"),
  CONSTRAINT "purchase_order_line_cost_check" CHECK ("unit_cost_paise" >= 0),
  CONSTRAINT "purchase_order_line_pkey" PRIMARY KEY ("purchase_order_id", "sku")
);

CREATE TABLE "purchase_receipt" (
  "id" TEXT NOT NULL,
  "operation_id" TEXT NOT NULL,
  "purchase_order_id" TEXT NOT NULL,
  "branch_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "purchase_receipt_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "purchase_receipt_line" (
  "receipt_id" TEXT NOT NULL,
  "sku" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "unit_cost_paise" BIGINT NOT NULL,
  CONSTRAINT "purchase_receipt_line_pkey" PRIMARY KEY ("receipt_id", "sku"),
  CONSTRAINT "purchase_receipt_line_quantity_check" CHECK ("quantity" > 0),
  CONSTRAINT "purchase_receipt_line_cost_check" CHECK ("unit_cost_paise" >= 0)
);

CREATE UNIQUE INDEX "purchase_order_operation_id_key" ON "purchase_order"("operation_id");
CREATE UNIQUE INDEX "purchase_receipt_operation_id_key" ON "purchase_receipt"("operation_id");
CREATE INDEX "purchase_order_branch_id_created_at_idx" ON "purchase_order"("branch_id", "created_at");
CREATE INDEX "purchase_receipt_purchase_order_id_created_at_idx" ON "purchase_receipt"("purchase_order_id", "created_at");

ALTER TABLE "purchase_order_line" ADD CONSTRAINT "purchase_order_line_purchase_order_id_fkey" FOREIGN KEY ("purchase_order_id") REFERENCES "purchase_order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_receipt" ADD CONSTRAINT "purchase_receipt_purchase_order_id_fkey" FOREIGN KEY ("purchase_order_id") REFERENCES "purchase_order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_receipt_line" ADD CONSTRAINT "purchase_receipt_line_receipt_id_fkey" FOREIGN KEY ("receipt_id") REFERENCES "purchase_receipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
