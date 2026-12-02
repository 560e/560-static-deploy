CREATE TABLE "project_migrations" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "fromTargetId" UUID NOT NULL,
    "toTargetId" UUID NOT NULL,
    "versionId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "oldUrl" TEXT,
    "domainHostname" TEXT,
    "completedAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "project_migrations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "project_migrations_workspaceId_projectId_fkey" FOREIGN KEY ("workspaceId", "projectId")
        REFERENCES "projects" ("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "project_migrations_workspaceId_projectId_versionId_batchId_fkey" FOREIGN KEY ("workspaceId", "projectId", "versionId", "batchId")
        REFERENCES "deployment_batches" ("workspaceId", "projectId", "versionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "project_migrations_batchId_key" ON "project_migrations" ("batchId");
CREATE UNIQUE INDEX "project_migrations_workspaceId_projectId_versionId_batchId_key" ON "project_migrations" ("workspaceId", "projectId", "versionId", "batchId");
CREATE INDEX "project_migrations_workspaceId_projectId_createdAt_idx" ON "project_migrations" ("workspaceId", "projectId", "createdAt");
