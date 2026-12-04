-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "device" (
    "id" TEXT NOT NULL,
    "branch_id" TEXT NOT NULL,
    "secret_hash" BYTEA NOT NULL,
    "last_sequence" INTEGER NOT NULL DEFAULT 0,
    "paused_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "enrolled_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "device_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sync_operation" (
    "operation_id" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "schema_version" INTEGER NOT NULL,
    "payload_hash" BYTEA NOT NULL,
    "status" TEXT NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sync_operation_pkey" PRIMARY KEY ("operation_id")
);

-- CreateTable
CREATE TABLE "sync_issue" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "device_id" TEXT NOT NULL,
    "operation_id" TEXT NOT NULL,
    "sequence" INTEGER,
    "kind" TEXT NOT NULL,
    "cause" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(3),

    CONSTRAINT "sync_issue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale" (
    "id" TEXT NOT NULL,
    "operation_id" TEXT NOT NULL,
    "branch_id" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "checkout_id" TEXT NOT NULL,
    "invoice_number" TEXT NOT NULL,
    "total_paise" BIGINT NOT NULL,
    "payment_method" TEXT NOT NULL,
    "tendered_paise" BIGINT,
    "change_paise" BIGINT NOT NULL,
    "test_bill" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sale_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_line" (
    "sale_id" TEXT NOT NULL,
    "line_no" INTEGER NOT NULL,
    "sku" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit_price_paise" BIGINT NOT NULL,
    "price_version" INTEGER NOT NULL,
    "hsn_code" TEXT NOT NULL,
    "gst_rate_bp" INTEGER NOT NULL,
    "discount_paise" BIGINT NOT NULL,
    "taxable_paise" BIGINT NOT NULL,
    "cgst_paise" BIGINT NOT NULL,
    "sgst_paise" BIGINT NOT NULL,
    "amount_paise" BIGINT NOT NULL,
    "cost_paise" BIGINT,
    "phones" JSONB,

    CONSTRAINT "sale_line_pkey" PRIMARY KEY ("sale_id","line_no")
);

-- CreateIndex
CREATE UNIQUE INDEX "sync_operation_device_id_sequence_key" ON "sync_operation"("device_id", "sequence");

-- CreateIndex
CREATE INDEX "sync_issue_device_id_status_idx" ON "sync_issue"("device_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "sale_operation_id_key" ON "sale"("operation_id");

-- CreateIndex
CREATE INDEX "sale_branch_id_invoice_number_idx" ON "sale"("branch_id", "invoice_number");

-- AddForeignKey
ALTER TABLE "sync_operation" ADD CONSTRAINT "sync_operation_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "device"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sync_issue" ADD CONSTRAINT "sync_issue_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "device"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_line" ADD CONSTRAINT "sale_line_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sale"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
