import { expect, test } from "vitest";
import { projectReleaseStatus } from "./project-release-status";

test("classifies a confirmed publication and a project that has never run", () => {
  expect(projectReleaseStatus([])).toBe("unpublished");
  expect(projectReleaseStatus([{ currentVersionId: "version-1" }])).toBe("success");
  expect(projectReleaseStatus([{ deployments: [{ status: "SUCCESS", finishedAt: "2026-12-03" }] }])).toBe("success");
});

test("shows a failure or automatic reconciliation even when another deployment succeeded", () => {
  const successful = { currentVersionId: "version-1" };
  expect(projectReleaseStatus([successful, { deployments: [{ status: "FAILED" }] }])).toBe("failed");
  expect(projectReleaseStatus([successful, { deployments: [{ status: "UNKNOWN", finishedAt: null }] }])).toBe("reconciling");
  expect(projectReleaseStatus([{ deployments: [{ status: "UNKNOWN", finishedAt: "2026-12-03" }] }])).toBe("unknown");
  expect(projectReleaseStatus([{ deployments: [{ status: "CANCELED" }] }])).toBe("canceled");
  expect(projectReleaseStatus([{ deployments: [{ status: "VERIFYING" }] }])).toBe("verifying");
  expect(projectReleaseStatus([{ remoteState: "UNKNOWN" }])).toBe("unknown");
  expect(projectReleaseStatus([{ remoteState: "DELETED", ...successful }])).toBe("removed");
});
