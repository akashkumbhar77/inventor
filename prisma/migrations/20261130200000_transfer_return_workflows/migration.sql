-- Transfer and return documents reported by counters. Proposed for review and not applied automatically.
CREATE TABLE "transfer" (
  "id" TEXT NOT NULL,
  "dispatch_operation_id" TEXT NOT NULL,
  "source_branch_id" TEXT NOT NULL,
  "destination_branch_id" TEXT NOT NULL,
  "sku" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "accepted_quantity" INTEGER,
  "short_quantity" INTEGER,
  "dispatched_at" TIMESTAMPTZ(3) NOT NULL,
  "received_at" TIMESTAMPTZ(3),
  CONSTRAINT "transfer_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "transfer_branch_check" CHECK ("source_branch_id" <> "destination_branch_id"),
  CONSTRAINT "transfer_quantity_check" CHECK ("quantity" > 0),
  CONSTRAINT "transfer_status_check" CHECK ("status" IN ('dispatched', 'received', 'discrepancy')),
  CONSTRAINT "transfer_received_quantity_check" CHECK (("status" = 'dispatched' AND "accepted_quantity" IS NULL AND "short_quantity" IS NULL AND "received_at" IS NULL) OR ("status" IN ('received', 'discrepancy') AND "accepted_quantity" >= 0 AND "short_quantity" >= 0 AND "accepted_quantity" + "short_quantity" = "quantity"))
);

CREATE TABLE "transfer_receipt" (
  "id" TEXT NOT NULL,
  "operation_id" TEXT NOT NULL,
  "transfer_id" TEXT NOT NULL,
  "branch_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "accepted_quantity" INTEGER NOT NULL,
  "short_quantity" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "transfer_receipt_quantity_check" CHECK ("accepted_quantity" >= 0 AND "short_quantity" >= 0),
  CONSTRAINT "transfer_receipt_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "sale_return" (
  "id" TEXT NOT NULL,
  "operation_id" TEXT NOT NULL,
  "checkout_id" TEXT NOT NULL,
  "branch_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "sale_return_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "sale_return_line" (
  "return_id" TEXT NOT NULL,
  "line_no" INTEGER NOT NULL,
  "sku" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "resaleable" BOOLEAN NOT NULL,
  CONSTRAINT "sale_return_line_pkey" PRIMARY KEY ("return_id", "line_no"),
  CONSTRAINT "sale_return_line_quantity_check" CHECK ("quantity" > 0)
);

CREATE UNIQUE INDEX "transfer_dispatch_operation_id_key" ON "transfer"("dispatch_operation_id");
CREATE UNIQUE INDEX "transfer_receipt_operation_id_key" ON "transfer_receipt"("operation_id");
CREATE UNIQUE INDEX "transfer_receipt_transfer_id_key" ON "transfer_receipt"("transfer_id");
CREATE UNIQUE INDEX "sale_return_operation_id_key" ON "sale_return"("operation_id");
CREATE INDEX "transfer_destination_branch_id_status_idx" ON "transfer"("destination_branch_id", "status");
CREATE INDEX "sale_return_branch_id_created_at_idx" ON "sale_return"("branch_id", "created_at");

ALTER TABLE "transfer_receipt" ADD CONSTRAINT "transfer_receipt_transfer_id_fkey" FOREIGN KEY ("transfer_id") REFERENCES "transfer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sale_return_line" ADD CONSTRAINT "sale_return_line_return_id_fkey" FOREIGN KEY ("return_id") REFERENCES "sale_return"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
