import { createHash } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import { pages } from "./index.ts";
import type { DeployInput } from "@560/provider-sdk";

afterEach(() => vi.unstubAllGlobals());

const input: DeployInput = {
  credentials: { accountId: "a".repeat(32), token: "fixture" },
  name: "example-site", directory: "/unused", routing: "STATIC", mode: "PRODUCTION",
  marker: "test-marker", remoteProjectId: "project-id",
};
const project = { id: "project-id", name: "example-site", subdomain: "example-site.pages.dev", production_branch: "main" };

function respond(payload: unknown) {
  return new Response(JSON.stringify({ success: true, result: payload }));
}

test("reconciles Pages using commit marker, project identity, environment and stage", async () => {
  vi.stubGlobal("fetch", vi.fn((url: URL) => {
    if (!url.pathname.endsWith("/deployments")) return respond({ ...project, canonical_deployment: { id: "receipt" } });
    const commit = createHash("sha256").update(input.marker).digest("hex").slice(0, 40);
    return respond([
      { id: "unrelated", project_id: project.id, project_name: project.name, environment: "production",
        deployment_trigger: { metadata: { commit_hash: "else" } }, latest_stage: { name: "deploy", status: "success" } },
      { id: "receipt", project_id: project.id, project_name: project.name, environment: "production",
        deployment_trigger: { metadata: { commit_hash: commit } }, latest_stage: { name: "deploy", status: "success" } },
    ]);
  }));
  await expect(pages.reconcile(input)).resolves.toEqual({
    remoteProjectId: "project-id", remoteDeploymentId: "receipt",
    status: "SUCCESS", url: "https://example-site.pages.dev",
  });
});

test("refuses direct upload into a Git-integrated Pages project", async () => {
  const fetch = vi.fn(() => respond({ ...project, source: { type: "github" } }));
  vi.stubGlobal("fetch", fetch);
  await expect(pages.deploy(input)).rejects.toMatchObject({ code: "UNSUPPORTED" });
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("lists Pages projects with the service-specific maximum page size", async () => {
  vi.stubGlobal("fetch", vi.fn((url: URL) => {
    if (Number(url.searchParams.get("per_page")) > 10) return new Response("", { status: 400 });
    const second = url.searchParams.get("page") === "2";
    return new Response(JSON.stringify({
      success: true,
      result_info: { total_pages: 2 },
      result: [second ? { ...project, id: "project-2", name: "another", source: { type: "gitlab" } } : project],
    }));
  }));
  const projects = await pages.listProjects(input.credentials);
  expect(projects.map((item) => [item.id, item.source])).toEqual([["project-id", "UNKNOWN"], ["project-2", "EXTERNAL"]]);
});

const oldRelease = {
  id: "old-release", project_id: project.id, project_name: project.name, environment: "production",
  latest_stage: { name: "deploy", status: "success" }, uses_functions: false,
};

test.each([false, true])("Pages rollback reconciles canonical production, lost receipt %s", async (lostReceipt) => {
  expect(typeof pages.rollback).toBe("function");
  let writes = 0;
  vi.stubGlobal("fetch", vi.fn((url: URL, request: RequestInit) => {
    if (url.pathname.endsWith("/old-release/rollback")) {
      expect(request.method).toBe("POST");
      writes++;
      if (lostReceipt) throw new Error("connection closed before response");
      return respond(oldRelease);
    }
    if (url.pathname.endsWith("/deployments/old-release")) return respond(oldRelease);
    return respond({ ...project, canonical_deployment: { ...oldRelease, id: writes ? oldRelease.id : "current-release" } });
  }));
  const checkpoint = vi.fn();
  const rollback = { ...input, checkpoint, previousDeploymentId: "current-release", rollbackRemoteDeploymentId: "old-release" };
  const write = pages.rollback!(rollback);
  const release = {
    remoteProjectId: project.id, remoteDeploymentId: oldRelease.id, status: "SUCCESS", url: "https://example-site.pages.dev",
  };
  if (lostReceipt) await expect(write).rejects.toMatchObject({ code: "UNKNOWN_RESULT" });
  else {
    await expect(write).resolves.toEqual(release);
    expect(checkpoint).toHaveBeenCalledWith({ remoteProjectId: project.id, remoteDeploymentId: oldRelease.id });
  }
  await expect(pages.reconcile(rollback)).resolves.toEqual(release);
  expect(writes).toBe(1);
});

test.each([
  { ...oldRelease, environment: "preview" },
  { ...oldRelease, uses_functions: true },
  { ...oldRelease, source: { type: "github" } },
  { ...oldRelease, latest_stage: { name: "deploy", status: "failure" } },
])("Pages rejects an ineligible historical deployment before any write", async (release) => {
  expect(typeof pages.rollback).toBe("function");
  const fetch = vi.fn((url: URL, request: RequestInit) => {
    expect(request.method).toBeUndefined();
    if (url.pathname.endsWith("/deployments/old-release")) return respond(release);
    return respond({ ...project, canonical_deployment: { ...oldRelease, id: "current-release" } });
  });
  vi.stubGlobal("fetch", fetch);
  await expect(pages.rollback!({ ...input, previousDeploymentId: "current-release", rollbackRemoteDeploymentId: "old-release" }))
    .rejects.toMatchObject({ code: "INPUT_REJECTED" });
});

test("Pages deletes the checked Direct Upload project by its API name", async () => {
  expect(typeof pages.deleteProject).toBe("function");
  const fetch = vi.fn((url: URL, request: RequestInit) => {
    expect(url.pathname).toMatch(/\/pages\/projects\/example-site$/);
    return request.method === "DELETE" ? respond(null) : respond({ ...project, uses_functions: false });
  });
  vi.stubGlobal("fetch", fetch);
  await expect(pages.deleteProject!(input.credentials, project.id, project.name)).resolves.toBeUndefined();
  expect(fetch.mock.calls.map(([, options]) => options.method)).toEqual([undefined, "DELETE"]);
});

test.each([
  [{ ...project, id: "different-id" }, "CONFLICT"],
  [{ ...project, uses_functions: true }, "UNSUPPORTED"],
  [{ ...project, canonical_deployment: { ...oldRelease, uses_functions: true } }, "UNSUPPORTED"],
  [{ ...project, source: { type: "github" } }, "UNSUPPORTED"],
])("Pages refuses to delete a replaced or ineligible project", async (candidate, code) => {
  expect(typeof pages.deleteProject).toBe("function");
  const fetch = vi.fn((_url: URL, request: RequestInit) => {
    expect(request.method).toBeUndefined();
    return respond(candidate);
  });
  vi.stubGlobal("fetch", fetch);
  await expect(pages.deleteProject!(input.credentials, project.id, project.name)).rejects.toMatchObject({ code });
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("does not mark an inactive Pages production deployment successful", async () => {
  const commit = createHash("sha256").update(input.marker).digest("hex").slice(0, 40);
  vi.stubGlobal("fetch", vi.fn((url: URL) => url.pathname.endsWith("/deployments") ? respond([{
    ...oldRelease, deployment_trigger: { metadata: { commit_hash: commit } },
  }]) : respond({ ...project, canonical_deployment: { id: "later-release" } })));
  await expect(pages.reconcile(input)).resolves.toEqual({
    remoteProjectId: project.id, remoteDeploymentId: oldRelease.id, status: "PENDING",
  });
});

test("does not permit updating a Direct Upload Pages project with active Functions", async () => {
  const fetch = vi.fn(() => respond({ ...project, canonical_deployment: { ...oldRelease, uses_functions: true } }));
  vi.stubGlobal("fetch", fetch);
  await expect(pages.deploy(input)).rejects.toMatchObject({ code: "UNSUPPORTED" });
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("classifies Pages projects using both the project and deployment Functions fields", async () => {
  vi.stubGlobal("fetch", vi.fn(() => respond([
    { ...project, id: "root-static", uses_functions: false },
    { ...project, id: "root-dynamic", uses_functions: true, canonical_deployment: oldRelease },
    { ...project, id: "latest-dynamic", canonical_deployment: oldRelease, latest_deployment: { ...oldRelease, uses_functions: true } },
    { ...project, id: "latest-static", latest_deployment: oldRelease },
    { ...project, id: "unknown" },
  ])));
  await expect(pages.listProjects(input.credentials)).resolves.toMatchObject([
    { id: "root-static", source: "STATIC" },
    { id: "root-dynamic", source: "EXTERNAL" },
    { id: "latest-dynamic", source: "EXTERNAL" },
    { id: "latest-static", source: "STATIC" },
    { id: "unknown", source: "UNKNOWN" },
  ]);
});

test.each([
  { ...project, uses_functions: true },
  { ...project, uses_functions: false, latest_deployment: { ...oldRelease, uses_functions: true } },
])("Pages rejects project or newest-deployment Functions before recording a write", async (candidate) => {
  vi.stubGlobal("fetch", vi.fn(() => respond(candidate)));
  const beforeRemoteWrite = vi.fn();
  await expect(pages.deploy({ ...input, beforeRemoteWrite })).rejects.toMatchObject({ code: "UNSUPPORTED" });
  expect(beforeRemoteWrite).not.toHaveBeenCalled();
});
