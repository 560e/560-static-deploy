import { expect, test } from "vitest";
import { projectReleaseStatus } from "./project-release-status";

test("distinguishes a verified public address or live version from a successful release attempt", () => {
  expect(projectReleaseStatus([])).toBe("unpublished");
  expect(projectReleaseStatus([], true)).toBe("online");
  expect(projectReleaseStatus([{ currentVersionId: "version-1" }])).toBe("online");
  expect(projectReleaseStatus([{ deployments: [{ status: "SUCCESS", finishedAt: "2026-12-03" }] }])).toBe("success");
});

test("keeps the project online when a formal release is live and another attempt fails or is pending", () => {
  const successful = { currentVersionId: "version-1" };
  const failed = { deployments: [{ status: "FAILED" }] };
  expect(projectReleaseStatus([successful, failed])).toBe("online");
  expect(projectReleaseStatus([{ ...successful, ...failed }])).toBe("online");
  expect(projectReleaseStatus([successful, { deployments: [{ status: "UNKNOWN", finishedAt: null }] }])).toBe("online");
  expect(projectReleaseStatus([failed], true)).toBe("online");
  expect(projectReleaseStatus([{ ...successful, remoteState: "DELETED" }, failed])).toBe("failed");
});

test("reports the target error or in-progress state when the project has no live release", () => {
  const successful = { currentVersionId: "version-1" };
  expect(projectReleaseStatus([{ deployments: [{ status: "FAILED" }] }])).toBe("failed");
  expect(projectReleaseStatus([{ deployments: [{ status: "UNKNOWN", finishedAt: null }] }])).toBe("reconciling");
  expect(projectReleaseStatus([{ deployments: [{ status: "UNKNOWN", finishedAt: "2026-12-03" }] }])).toBe("unknown");
  expect(projectReleaseStatus([{ deployments: [{ status: "CANCELED" }] }])).toBe("canceled");
  expect(projectReleaseStatus([{ deployments: [{ status: "VERIFYING" }] }])).toBe("verifying");
  expect(projectReleaseStatus([{ remoteState: "UNKNOWN" }])).toBe("unknown");
  expect(projectReleaseStatus([{ remoteState: "DELETED", ...successful }])).toBe("removed");
});
