DROP INDEX "deployments_targetId_remoteDeploymentId_key";
CREATE INDEX "deployments_targetId_remoteDeploymentId_idx" ON "deployments" ("targetId", "remoteDeploymentId");
CREATE UNIQUE INDEX "deployments_targetId_unique_published_remote_id"
  ON "deployments" ("targetId", "remoteDeploymentId")
  WHERE "rollbackRemoteDeploymentId" IS NULL AND "rollbackRemoteVersionId" IS NULL;
