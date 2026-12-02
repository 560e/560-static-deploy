CREATE TABLE "webhook_deliveries" (
    "id" UUID NOT NULL,
    "endpointId" UUID NOT NULL,
    "event" TEXT NOT NULL,
    "deploymentId" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextRunAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseToken" UUID,
    "leaseUntil" TIMESTAMPTZ,
    "finishedAt" TIMESTAMPTZ,
    CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "webhook_delivery_pair" CHECK (("leaseToken" IS NULL) = ("leaseUntil" IS NULL)),
    CONSTRAINT "webhook_delivery_deployment_fkey" FOREIGN KEY ("deploymentId") REFERENCES "deployments" ("id") ON DELETE RESTRICT,
    CONSTRAINT "webhook_deliveries_endpointId_fkey" FOREIGN KEY ("endpointId") REFERENCES "webhook_endpoints" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "webhook_deliveries_endpointId_event_deploymentId_key" ON "webhook_deliveries"("endpointId", "event", "deploymentId");
CREATE INDEX "webhook_deliveries_finishedAt_nextRunAt_leaseUntil_idx" ON "webhook_deliveries"("finishedAt", "nextRunAt", "leaseUntil");
