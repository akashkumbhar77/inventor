-- AlterTable
ALTER TABLE "product" ADD COLUMN     "group_id" UUID;

-- CreateTable
CREATE TABLE "merge_decision" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "branch_a" TEXT NOT NULL,
    "sku_a" TEXT NOT NULL,
    "branch_b" TEXT NOT NULL,
    "sku_b" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "barcode" TEXT NOT NULL,
    "decided_by" UUID NOT NULL,
    "decided_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "merge_decision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "merge_decision_branch_a_sku_a_branch_b_sku_b_key" ON "merge_decision"("branch_a", "sku_a", "branch_b", "sku_b");

-- CreateIndex
CREATE INDEX "product_group_id_idx" ON "product"("group_id");
