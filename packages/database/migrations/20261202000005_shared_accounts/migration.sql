ALTER TABLE "provider_accounts" ADD COLUMN "sourceAccountId" UUID;
CREATE UNIQUE INDEX "provider_accounts_workspaceId_sourceAccountId_key" ON "provider_accounts" ("workspaceId", "sourceAccountId");
ALTER TABLE "provider_accounts" ADD CONSTRAINT "provider_accounts_share_source_fk" FOREIGN KEY ("sourceAccountId") REFERENCES "provider_accounts" ("id");
ALTER TABLE "provider_accounts" ADD CONSTRAINT "provider_accounts_share_not_self" CHECK ("sourceAccountId" IS DISTINCT FROM "id");
