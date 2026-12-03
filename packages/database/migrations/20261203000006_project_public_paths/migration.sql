CREATE TABLE "project_public_paths" (
    "slug" VARCHAR(48) NOT NULL,
    "projectId" UUID NOT NULL,
    "state" VARCHAR(12) NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "project_public_paths_pkey" PRIMARY KEY ("slug"),
    CONSTRAINT "project_public_paths_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "project_public_paths_state_check" CHECK ("state" IN ('ACTIVE', 'REDIRECT', 'RETIRED'))
);
CREATE INDEX "project_public_paths_projectId_idx" ON "project_public_paths"("projectId");
CREATE UNIQUE INDEX "project_public_paths_project_active_key" ON "project_public_paths"("projectId") WHERE "state" = 'ACTIVE';
