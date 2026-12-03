export type ProjectReleaseTarget = {
  currentVersionId?: string | null;
  url?: string | null;
  remoteState?: string;
  deployments?: { status: string; finishedAt?: string | null }[];
};

const priority = ["failed", "unknown", "reconciling", "verifying", "publishing", "canceled", "success", "removed", "unpublished"] as const;
export type ProjectReleaseStatus = typeof priority[number];

function targetStatus(target: ProjectReleaseTarget): ProjectReleaseStatus {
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

export function projectReleaseStatus(targets: readonly ProjectReleaseTarget[] = []): ProjectReleaseStatus {
  const statuses = new Set(targets.map(targetStatus));
  return priority.find(status => statuses.has(status)) ?? "unpublished";
}
