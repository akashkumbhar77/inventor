-- CreateTable
CREATE TABLE "product_command" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "branch_id" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "changes" JSONB NOT NULL,
    "base_version" INTEGER NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reason" TEXT,
    "operation_id" TEXT,
    "resolved_at" TIMESTAMPTZ(3),

    CONSTRAINT "product_command_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "product_command_branch_id_sku_created_at_idx" ON "product_command"("branch_id", "sku", "created_at");
