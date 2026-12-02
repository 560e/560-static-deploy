CREATE TABLE "github_archives" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "owner" TEXT NOT NULL,
    "ownerType" TEXT NOT NULL CHECK ("ownerType" IN ('USER', 'ORG')),
    "repository" TEXT NOT NULL,
    "visibility" TEXT NOT NULL CHECK ("visibility" IN ('PRIVATE', 'PUBLIC')),
    "repositoryId" TEXT,
    "branch" TEXT,
    "url" TEXT,
    "status" TEXT NOT NULL CHECK ("status" IN ('ARCHIVING', 'SUCCESS', 'FAILED', 'UNKNOWN')),
    "lastVersionId" UUID,
    "pendingVersionId" UUID,
    "commit" TEXT,
    "lastError" TEXT,
    "operationId" UUID NOT NULL,
    "leaseToken" UUID,
    "leaseUntil" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "github_archives_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "github_archives_workspaceId_projectId_fkey" FOREIGN KEY ("workspaceId", "projectId")
      REFERENCES "projects" ("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "github_archives_workspaceId_projectId_key" ON "github_archives" ("workspaceId", "projectId");
