-- AlterTable
ALTER TABLE "sync_issue" ADD COLUMN     "resolution" TEXT,
ADD COLUMN     "resolved_by" TEXT;

-- CreateTable
CREATE TABLE "product" (
    "branch_id" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "price_paise" BIGINT NOT NULL,
    "gst_rate_bp" INTEGER NOT NULL,
    "hsn_code" TEXT NOT NULL,
    "price_version" INTEGER NOT NULL,
    "serial_tracked" BOOLEAN NOT NULL,
    "imeis_per_unit" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "product_pkey" PRIMARY KEY ("branch_id","sku")
);

-- CreateTable
CREATE TABLE "product_version" (
    "operation_id" TEXT NOT NULL,
    "branch_id" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "price_version" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "price_paise" BIGINT NOT NULL,
    "gst_rate_bp" INTEGER NOT NULL,
    "hsn_code" TEXT NOT NULL,
    "serial_tracked" BOOLEAN NOT NULL,
    "imeis_per_unit" INTEGER,
    "changes" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "product_version_pkey" PRIMARY KEY ("operation_id")
);

-- CreateTable
CREATE TABLE "product_barcode" (
    "branch_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "linked_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "product_barcode_pkey" PRIMARY KEY ("branch_id","code")
);

-- CreateTable
CREATE TABLE "stock_receipt" (
    "id" TEXT NOT NULL,
    "operation_id" TEXT NOT NULL,
    "branch_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "reference" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "stock_receipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_receipt_line" (
    "receipt_id" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit_cost_paise" BIGINT NOT NULL,
    "units" JSONB,

    CONSTRAINT "stock_receipt_line_pkey" PRIMARY KEY ("receipt_id","sku")
);

-- CreateTable
CREATE TABLE "stock_adjustment" (
    "id" TEXT NOT NULL,
    "operation_id" TEXT NOT NULL,
    "branch_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "note" TEXT,
    "cost_paise" BIGINT,
    "remove_imeis" JSONB,
    "restore_imeis" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "stock_adjustment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_movement" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "branch_id" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "cost_paise" BIGINT,
    "operation_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "inventory_movement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_balance" (
    "branch_id" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "inventory_balance_pkey" PRIMARY KEY ("branch_id","sku")
);

-- CreateTable
CREATE TABLE "serial_unit" (
    "imei" TEXT NOT NULL,
    "imei2" TEXT,
    "branch_id" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "serial_unit_pkey" PRIMARY KEY ("imei")
);

-- CreateIndex
CREATE INDEX "product_version_branch_id_sku_idx" ON "product_version"("branch_id", "sku");

-- CreateIndex
CREATE INDEX "product_barcode_branch_id_sku_idx" ON "product_barcode"("branch_id", "sku");

-- CreateIndex
CREATE UNIQUE INDEX "stock_receipt_operation_id_key" ON "stock_receipt"("operation_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_adjustment_operation_id_key" ON "stock_adjustment"("operation_id");

-- CreateIndex
CREATE INDEX "inventory_movement_branch_id_sku_idx" ON "inventory_movement"("branch_id", "sku");

-- CreateIndex
CREATE INDEX "inventory_movement_operation_id_idx" ON "inventory_movement"("operation_id");

-- CreateIndex
CREATE UNIQUE INDEX "serial_unit_imei2_key" ON "serial_unit"("imei2");

-- AddForeignKey
ALTER TABLE "stock_receipt_line" ADD CONSTRAINT "stock_receipt_line_receipt_id_fkey" FOREIGN KEY ("receipt_id") REFERENCES "stock_receipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
