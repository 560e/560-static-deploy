CREATE TYPE "BackendEnvironment" AS ENUM ('PREVIEW', 'PRODUCTION');
CREATE TYPE "BackendCheckStatus" AS ENUM ('REACHABLE', 'AUTH_REQUIRED', 'HTTP_ERROR', 'UNREACHABLE');

CREATE TABLE "project_backend_endpoints" (
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "environment" "BackendEnvironment" NOT NULL,
    "revision" UUID NOT NULL,
    "url" VARCHAR(2048) NOT NULL,
    "status" "BackendCheckStatus",
    "httpStatus" INTEGER,
    "checkedAt" TIMESTAMPTZ,

    CONSTRAINT "project_backend_endpoints_pkey" PRIMARY KEY ("workspaceId", "projectId", "environment"),
    CONSTRAINT "project_backend_endpoints_workspaceId_projectId_fkey" FOREIGN KEY ("workspaceId", "projectId")
        REFERENCES "projects"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
