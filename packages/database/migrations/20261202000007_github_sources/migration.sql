ALTER TABLE "project_versions" ADD COLUMN "githubSourceKey" TEXT;
CREATE UNIQUE INDEX "project_versions_githubSourceKey_key" ON "project_versions" ("githubSourceKey");

CREATE TABLE "github_sources" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "configuredBy" UUID NOT NULL,
    "authorizedTokenId" UUID,
    "owner" TEXT NOT NULL,
    "repository" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "directory" TEXT NOT NULL,
    "token" JSONB,
    "targetIds" UUID[] NOT NULL,
    "mode" "DeploymentMode" NOT NULL,
    "autoSync" BOOLEAN NOT NULL DEFAULT false,
    "lastStatus" TEXT NOT NULL DEFAULT 'NOT_RUN' CHECK ("lastStatus" IN ('NOT_RUN','SYNCING','UNCHANGED','QUEUED','FAILED')),
    "lastErrorCode" TEXT,
    "lastCommitSha" TEXT,
    "lastReleaseKey" TEXT,
    "lastVersionId" UUID,
    "lastBatchId" UUID,
    "lastSyncAt" TIMESTAMPTZ,
    "nextSyncAt" TIMESTAMPTZ,
    "leaseToken" UUID,
    "leaseUntil" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "github_sources_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "github_sources_workspaceId_projectId_fkey" FOREIGN KEY ("workspaceId", "projectId")
      REFERENCES "projects" ("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "github_sources_workspaceId_projectId_key" ON "github_sources" ("workspaceId", "projectId");
CREATE INDEX "github_sources_autoSync_nextSyncAt_leaseUntil_idx" ON "github_sources" ("autoSync", "nextSyncAt", "leaseUntil");
