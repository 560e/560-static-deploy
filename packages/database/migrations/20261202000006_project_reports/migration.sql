CREATE TABLE "project_reports" (
  "id" UUID NOT NULL PRIMARY KEY,
  "workspaceId" UUID NOT NULL,
  "projectId" UUID NOT NULL,
  "reporterId" UUID NOT NULL REFERENCES "users" ("id"),
  "reason" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'OPEN' CHECK ("status" IN ('OPEN','REVIEWING','CLOSED')),
  "resolution" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolvedAt" TIMESTAMPTZ,
  CONSTRAINT "project_reports_project_scope_fk" FOREIGN KEY ("workspaceId", "projectId") REFERENCES "projects" ("workspaceId", "id")
);
CREATE INDEX "project_reports_workspaceId_status_createdAt_idx" ON "project_reports" ("workspaceId", "status", "createdAt");
