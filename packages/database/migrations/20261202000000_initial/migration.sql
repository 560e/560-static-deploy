-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('ADMIN', 'DEVELOPER', 'MEMBER', 'VIEWER');

-- CreateEnum
CREATE TYPE "Routing" AS ENUM ('STATIC', 'SPA');

-- CreateEnum
CREATE TYPE "DeploymentMode" AS ENUM ('PRODUCTION', 'PREVIEW');

-- CreateEnum
CREATE TYPE "DeploymentStatus" AS ENUM ('QUEUED', 'VALIDATING', 'PREPARING', 'UPLOADING', 'DEPLOYING', 'VERIFYING', 'SUCCESS', 'FAILED', 'CANCELED', 'UNKNOWN');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "globalAdmin" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_sessions" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "digest" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ NOT NULL,
    "revokedAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workspaces" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workspaces_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workspace_members" (
    "workspaceId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "role" "Role" NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workspace_members_pkey" PRIMARY KEY ("workspaceId","userId")
);

-- CreateTable
CREATE TABLE "project_categories" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "project_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "creatorId" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "categoryId" UUID,
    "routing" "Routing" NOT NULL DEFAULT 'STATIC',
    "archivedAt" TIMESTAMPTZ,
    "deletedAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_favorites" (
    "projectId" UUID NOT NULL,
    "userId" UUID NOT NULL,

    CONSTRAINT "project_favorites_pkey" PRIMARY KEY ("projectId","userId")
);

-- CreateTable
CREATE TABLE "uploads" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "filename" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "stagedKey" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ NOT NULL,
    "writtenAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "uploads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "artifacts" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "uploadId" UUID NOT NULL,
    "filename" TEXT NOT NULL,
    "originalKey" TEXT NOT NULL,
    "contentKey" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "fileCount" INTEGER NOT NULL,
    "totalBytes" INTEGER NOT NULL,
    "manifest" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "artifacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_versions" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "artifactId" UUID NOT NULL,
    "uploaderId" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "routing" "Routing" NOT NULL,
    "message" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMPTZ,

    CONSTRAINT "project_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provider_accounts" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "accountId" TEXT,
    "region" TEXT,
    "area" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "connection" TEXT NOT NULL DEFAULT 'UNTESTED',
    "lastCheckedAt" TIMESTAMPTZ,
    "deletedAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provider_credentials" (
    "accountId" UUID NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "tag" TEXT NOT NULL,
    "keyVersion" INTEGER NOT NULL,
    "masked" TEXT NOT NULL,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "provider_credentials_pkey" PRIMARY KEY ("accountId")
);

-- CreateTable
CREATE TABLE "provider_quota_snapshots" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "metric" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "used" INTEGER,
    "limit" INTEGER,
    "observedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_quota_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deployment_targets" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "identity" TEXT NOT NULL,
    "remoteIdentity" TEXT,
    "remoteProjectId" TEXT,
    "currentDeploymentId" UUID,
    "currentVersionId" UUID,
    "currentRemoteVersionId" TEXT,
    "url" TEXT,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "deployment_targets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deployment_batches" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "versionId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "mode" "DeploymentMode" NOT NULL DEFAULT 'PRODUCTION',
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "deployment_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deployments" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "targetId" UUID NOT NULL,
    "versionId" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "mode" "DeploymentMode" NOT NULL,
    "status" "DeploymentStatus" NOT NULL DEFAULT 'QUEUED',
    "generation" INTEGER NOT NULL DEFAULT 1,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextRunAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseUntil" TIMESTAMPTZ,
    "leaseToken" UUID,
    "writeStarted" BOOLEAN NOT NULL DEFAULT false,
    "remoteProjectId" TEXT,
    "remoteVersionId" TEXT,
    "remoteDeploymentId" TEXT,
    "url" TEXT,
    "previewUrl" TEXT,
    "errorCode" TEXT,
    "verifiedAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,
    "finishedAt" TIMESTAMPTZ,

    CONSTRAINT "deployments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deployment_logs" (
    "id" SERIAL NOT NULL,
    "deploymentId" UUID NOT NULL,
    "stage" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "deployment_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deployment_outbox" (
    "deploymentId" UUID NOT NULL,
    "generation" INTEGER NOT NULL,
    "dueAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMPTZ,

    CONSTRAINT "deployment_outbox_pkey" PRIMARY KEY ("deploymentId","generation")
);

-- CreateTable
CREATE TABLE "domains" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "targetId" UUID NOT NULL,
    "hostname" TEXT NOT NULL,
    "remoteId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "dnsStatus" TEXT NOT NULL DEFAULT 'UNKNOWN',
    "tlsStatus" TEXT NOT NULL DEFAULT 'UNKNOWN',
    "records" JSONB,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "domains_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "api_tokens" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "scopes" TEXT[],
    "expiresAt" TIMESTAMPTZ NOT NULL,
    "revokedAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "api_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_endpoints" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "secret" JSONB NOT NULL,
    "events" TEXT[],
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_endpoints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "workspaceId" UUID,
    "userId" UUID,
    "action" TEXT NOT NULL,
    "resourceId" TEXT,
    "requestId" TEXT,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "system_settings" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "system_settings_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "user_sessions_digest_key" ON "user_sessions"("digest");

-- CreateIndex
CREATE INDEX "user_sessions_userId_expiresAt_idx" ON "user_sessions"("userId", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "workspaces_slug_key" ON "workspaces"("slug");

-- CreateIndex
CREATE INDEX "workspace_members_userId_idx" ON "workspace_members"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "project_categories_workspaceId_name_key" ON "project_categories"("workspaceId", "name");

-- CreateIndex
CREATE INDEX "projects_workspaceId_deletedAt_createdAt_idx" ON "projects"("workspaceId", "deletedAt", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "projects_workspaceId_id_key" ON "projects"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "uploads_stagedKey_key" ON "uploads"("stagedKey");

-- CreateIndex
CREATE INDEX "uploads_workspaceId_expiresAt_idx" ON "uploads"("workspaceId", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "artifacts_uploadId_key" ON "artifacts"("uploadId");

-- CreateIndex
CREATE UNIQUE INDEX "artifacts_originalKey_key" ON "artifacts"("originalKey");

-- CreateIndex
CREATE UNIQUE INDEX "artifacts_contentKey_key" ON "artifacts"("contentKey");

-- CreateIndex
CREATE INDEX "artifacts_workspaceId_createdAt_idx" ON "artifacts"("workspaceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "artifacts_workspaceId_id_key" ON "artifacts"("workspaceId", "id");

-- CreateIndex
CREATE INDEX "project_versions_workspaceId_projectId_deletedAt_idx" ON "project_versions"("workspaceId", "projectId", "deletedAt");

-- CreateIndex
CREATE UNIQUE INDEX "project_versions_projectId_number_key" ON "project_versions"("projectId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "project_versions_projectId_artifactId_key" ON "project_versions"("projectId", "artifactId");

-- CreateIndex
CREATE UNIQUE INDEX "project_versions_workspaceId_projectId_id_key" ON "project_versions"("workspaceId", "projectId", "id");

-- CreateIndex
CREATE INDEX "provider_accounts_workspaceId_deletedAt_idx" ON "provider_accounts"("workspaceId", "deletedAt");

-- CreateIndex
CREATE UNIQUE INDEX "provider_accounts_workspaceId_id_key" ON "provider_accounts"("workspaceId", "id");

-- CreateIndex
CREATE INDEX "provider_quota_snapshots_accountId_metric_observedAt_idx" ON "provider_quota_snapshots"("accountId", "metric", "observedAt");

-- CreateIndex
CREATE UNIQUE INDEX "deployment_targets_identity_key" ON "deployment_targets"("identity");

-- CreateIndex
CREATE UNIQUE INDEX "deployment_targets_remoteIdentity_key" ON "deployment_targets"("remoteIdentity");

-- CreateIndex
CREATE INDEX "deployment_targets_workspaceId_projectId_idx" ON "deployment_targets"("workspaceId", "projectId");

-- CreateIndex
CREATE UNIQUE INDEX "deployment_targets_workspaceId_projectId_id_key" ON "deployment_targets"("workspaceId", "projectId", "id");

-- CreateIndex
CREATE INDEX "deployment_batches_workspaceId_createdAt_idx" ON "deployment_batches"("workspaceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "deployment_batches_workspaceId_projectId_idempotencyKey_key" ON "deployment_batches"("workspaceId", "projectId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "deployment_batches_workspaceId_projectId_versionId_id_key" ON "deployment_batches"("workspaceId", "projectId", "versionId", "id");

-- CreateIndex
CREATE INDEX "deployments_workspaceId_status_createdAt_idx" ON "deployments"("workspaceId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "deployments_status_nextRunAt_leaseUntil_idx" ON "deployments"("status", "nextRunAt", "leaseUntil");

-- CreateIndex
CREATE UNIQUE INDEX "deployments_targetId_id_key" ON "deployments"("targetId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "deployments_batchId_targetId_key" ON "deployments"("batchId", "targetId");

-- CreateIndex
CREATE UNIQUE INDEX "deployments_targetId_remoteDeploymentId_key" ON "deployments"("targetId", "remoteDeploymentId");

-- CreateIndex
CREATE INDEX "deployment_logs_deploymentId_id_idx" ON "deployment_logs"("deploymentId", "id");

-- CreateIndex
CREATE INDEX "deployment_outbox_sentAt_dueAt_idx" ON "deployment_outbox"("sentAt", "dueAt");

-- CreateIndex
CREATE UNIQUE INDEX "domains_hostname_key" ON "domains"("hostname");

-- CreateIndex
CREATE INDEX "domains_workspaceId_targetId_idx" ON "domains"("workspaceId", "targetId");

-- CreateIndex
CREATE UNIQUE INDEX "api_tokens_digest_key" ON "api_tokens"("digest");

-- CreateIndex
CREATE INDEX "api_tokens_workspaceId_expiresAt_idx" ON "api_tokens"("workspaceId", "expiresAt");

-- CreateIndex
CREATE INDEX "webhook_endpoints_workspaceId_idx" ON "webhook_endpoints"("workspaceId");

-- CreateIndex
CREATE INDEX "audit_logs_workspaceId_createdAt_idx" ON "audit_logs"("workspaceId", "createdAt");

-- AddForeignKey
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_categories" ADD CONSTRAINT "project_categories_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "project_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_favorites" ADD CONSTRAINT "project_favorites_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "uploads" ADD CONSTRAINT "uploads_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_uploadId_fkey" FOREIGN KEY ("uploadId") REFERENCES "uploads"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_versions" ADD CONSTRAINT "project_versions_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_versions" ADD CONSTRAINT "project_versions_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "artifacts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_accounts" ADD CONSTRAINT "provider_accounts_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_credentials" ADD CONSTRAINT "provider_credentials_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "provider_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_quota_snapshots" ADD CONSTRAINT "provider_quota_snapshots_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "provider_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deployment_targets" ADD CONSTRAINT "deployment_targets_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deployment_targets" ADD CONSTRAINT "deployment_targets_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "provider_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deployment_batches" ADD CONSTRAINT "deployment_batches_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deployment_batches" ADD CONSTRAINT "deployment_batches_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "project_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deployments" ADD CONSTRAINT "deployments_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "deployment_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deployments" ADD CONSTRAINT "deployments_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "deployment_targets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deployment_logs" ADD CONSTRAINT "deployment_logs_deploymentId_fkey" FOREIGN KEY ("deploymentId") REFERENCES "deployments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deployment_outbox" ADD CONSTRAINT "deployment_outbox_deploymentId_fkey" FOREIGN KEY ("deploymentId") REFERENCES "deployments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "domains" ADD CONSTRAINT "domains_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "deployment_targets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Scope constraints and publish serialization
CREATE UNIQUE INDEX "projects_workspace_active_slug_key" ON "projects" ("workspaceId", "slug") WHERE "deletedAt" IS NULL;
CREATE UNIQUE INDEX "deployments_one_unresolved_per_target" ON "deployments" ("targetId") WHERE "finishedAt" IS NULL OR "status" = 'UNKNOWN';
CREATE UNIQUE INDEX "uploads_workspace_id_key" ON "uploads" ("workspaceId", "id");
CREATE UNIQUE INDEX "categories_workspace_id_key" ON "project_categories" ("workspaceId", "id");
CREATE UNIQUE INDEX "targets_workspace_id_key" ON "deployment_targets" ("workspaceId", "id");

ALTER TABLE "projects" ADD CONSTRAINT "projects_category_scope_fk"
  FOREIGN KEY ("workspaceId", "categoryId") REFERENCES "project_categories" ("workspaceId", "id");
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_upload_scope_fk"
  FOREIGN KEY ("workspaceId", "uploadId") REFERENCES "uploads" ("workspaceId", "id");
ALTER TABLE "project_versions" ADD CONSTRAINT "project_versions_project_scope_fk"
  FOREIGN KEY ("workspaceId", "projectId") REFERENCES "projects" ("workspaceId", "id"),
  ADD CONSTRAINT "project_versions_artifact_scope_fk" FOREIGN KEY ("workspaceId", "artifactId") REFERENCES "artifacts" ("workspaceId", "id"),
  ADD CONSTRAINT "project_versions_number_positive" CHECK ("number" > 0);
ALTER TABLE "deployment_targets" ADD CONSTRAINT "deployment_targets_project_scope_fk"
  FOREIGN KEY ("workspaceId", "projectId") REFERENCES "projects" ("workspaceId", "id"),
  ADD CONSTRAINT "deployment_targets_account_scope_fk" FOREIGN KEY ("workspaceId", "accountId") REFERENCES "provider_accounts" ("workspaceId", "id"),
  ADD CONSTRAINT "deployment_targets_version_scope_fk" FOREIGN KEY ("workspaceId", "projectId", "currentVersionId") REFERENCES "project_versions" ("workspaceId", "projectId", "id"),
  ADD CONSTRAINT "deployment_targets_current_deployment_scope_fk" FOREIGN KEY ("id", "currentDeploymentId") REFERENCES "deployments" ("targetId", "id");
ALTER TABLE "deployment_batches" ADD CONSTRAINT "deployment_batches_version_scope_fk"
  FOREIGN KEY ("workspaceId", "projectId", "versionId") REFERENCES "project_versions" ("workspaceId", "projectId", "id");
ALTER TABLE "deployments" ADD CONSTRAINT "deployments_target_scope_fk"
  FOREIGN KEY ("workspaceId", "projectId", "targetId") REFERENCES "deployment_targets" ("workspaceId", "projectId", "id"),
  ADD CONSTRAINT "deployments_batch_scope_fk" FOREIGN KEY ("workspaceId", "projectId", "versionId", "batchId") REFERENCES "deployment_batches" ("workspaceId", "projectId", "versionId", "id"),
  ADD CONSTRAINT "deployments_lease_pair" CHECK (("leaseToken" IS NULL) = ("leaseUntil" IS NULL));
ALTER TABLE "domains" ADD CONSTRAINT "domains_target_scope_fk"
  FOREIGN KEY ("workspaceId", "targetId") REFERENCES "deployment_targets" ("workspaceId", "id");
