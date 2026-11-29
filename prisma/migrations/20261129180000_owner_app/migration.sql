-- AlterTable
ALTER TABLE "device" ADD COLUMN     "app_version" TEXT,
ADD COLUMN     "last_seen_at" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "sync_issue" ADD COLUMN     "resolved_by_owner_id" UUID;

-- CreateTable
CREATE TABLE "owner_account" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "password_hash" TEXT,
    "totp_secret_enc" BYTEA,
    "totp_last_step" BIGINT NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT false,
    "failed_attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "owner_account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "owner_setup_link" (
    "token_hash" BYTEA NOT NULL,
    "owner_id" UUID NOT NULL,
    "pending_totp_enc" BYTEA,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),

    CONSTRAINT "owner_setup_link_pkey" PRIMARY KEY ("token_hash")
);

-- CreateTable
CREATE TABLE "owner_session" (
    "token_hash" BYTEA NOT NULL,
    "owner_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "owner_session_pkey" PRIMARY KEY ("token_hash")
);

-- CreateTable
CREATE TABLE "enrolment_code" (
    "code_hash" BYTEA NOT NULL,
    "branch_id" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "used_by_device" TEXT,

    CONSTRAINT "enrolment_code_pkey" PRIMARY KEY ("code_hash")
);

-- CreateIndex
CREATE UNIQUE INDEX "owner_account_email_key" ON "owner_account"("email");

-- CreateIndex
CREATE INDEX "owner_setup_link_owner_id_idx" ON "owner_setup_link"("owner_id");

-- CreateIndex
CREATE INDEX "owner_session_owner_id_idx" ON "owner_session"("owner_id");
