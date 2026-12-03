ALTER TABLE "provider_accounts" ADD COLUMN "transferId" UUID;
CREATE UNIQUE INDEX "provider_accounts_workspaceId_transferId_key" ON "provider_accounts"("workspaceId", "transferId");
