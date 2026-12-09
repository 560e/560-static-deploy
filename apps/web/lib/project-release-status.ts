import type { ProviderId } from "./models";

export type ProjectReleaseTarget = {
  provider?: ProviderId;
  currentVersionId?: string | null;
  url?: string | null;
  remoteState?: string;
  deployments?: { status: string; finishedAt?: string | null }[];
};

const priority = ["failed", "unknown", "reconciling", "verifying", "publishing", "canceled", "success", "removed", "unpublished"] as const;
type TargetReleaseStatus = typeof priority[number];
export type ProjectReleaseStatus = "online" | TargetReleaseStatus;

export function hasPublishedVersion(target: ProjectReleaseTarget) {
  return Boolean(target.currentVersionId && (!target.remoteState || target.remoteState === "ACTIVE"));
}

export function targetReleaseStatus(target: ProjectReleaseTarget): TargetReleaseStatus {
  if (target.remoteState === "DELETED") return "removed";
  if (target.remoteState === "DELETING") return "publishing";
  if (target.remoteState === "UNKNOWN") return "unknown";

  const latest = target.deployments?.[0];
  switch (latest?.status) {
    case "FAILED": return "failed";
    case "UNKNOWN": return latest.finishedAt === null ? "reconciling" : "unknown";
    case "VERIFYING": return "verifying";
    case "CANCELED": return "canceled";
    case "SUCCESS": return "success";
    case undefined: return target.currentVersionId ? "success" : "unpublished";
    default: return "publishing";
  }
}

export function projectReleaseStatus(targets: readonly ProjectReleaseTarget[] = [], hasUnifiedAddress = false): ProjectReleaseStatus {
  if (hasUnifiedAddress || targets.some(hasPublishedVersion)) return "online";
  const statuses = new Set(targets.map(targetReleaseStatus));
  return priority.find(status => statuses.has(status)) ?? "unpublished";
}
