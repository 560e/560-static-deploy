import { afterEach, expect, test, vi } from "vitest";
import { workers } from "./index.ts";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DeployInput } from "@560/provider-sdk";
import { runWrangler } from "@560/provider-sdk/cloudflare";
import { withStaging } from "@560/provider-sdk/staging";

afterEach(() => vi.unstubAllGlobals());

const input: DeployInput = {
  credentials: { accountId: "a".repeat(32), token: "fixture" },
  name: "example-site", directory: "/unused", routing: "STATIC", mode: "PRODUCTION", marker: "run-123",
  remoteProjectId: "b".repeat(32),
};
const version = "20e99ef0-aa8e-44eb-8dc2-4a916598bb5f";
const tag = "560-" + createHash("sha256").update(input.marker).digest("hex");
const record = { id: input.remoteProjectId, name: input.name, tags: ["560-static-deploy"],
  subdomain: { enabled: true, url: "https://example-site.fixture.workers.dev" } };

function respond(payload: unknown) {
  return new Response(JSON.stringify({ success: true, result: payload }));
}

test("reconciles a Workers release from its unique version tag and 100% traffic deployment", async () => {
  vi.stubGlobal("fetch", vi.fn((url: URL) => {
    if (url.pathname.endsWith("/workers/subdomain")) return respond({ subdomain: "fixture" });
    if (url.pathname.endsWith("/versions")) return respond([{ id: version, annotations: { "workers/tag": tag } }]);
    if (url.pathname.endsWith("/deployments")) return respond({ deployments: [{ id: "deploy-release",
      versions: [{ version_id: version, percentage: 100 }] }] });
    return respond(record);
  }));
  await expect(workers.reconcile(input)).resolves.toEqual({
    remoteProjectId: input.remoteProjectId, remoteVersionId: version,
    remoteDeploymentId: "deploy-release", status: "SUCCESS", url: "https://example-site.fixture.workers.dev",
  });
});

test("refuses to overwrite an existing Worker selected only by name", async () => {
  const fetch = vi.fn(() => respond(record));
  vi.stubGlobal("fetch", fetch);
  await expect(workers.deploy({ ...input, remoteProjectId: undefined })).rejects.toMatchObject({ code: "CONFLICT" });
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("the isolated pinned Wrangler process dry-runs an assets-only configuration", async () => {
  const require = createRequire(import.meta.url);
  await withStaging(async (root) => {
    await mkdir(join(root, "public"));
    await writeFile(join(root, "public", "index.html"), "<h1>fixture</h1>");
    await writeFile(join(root, "wrangler.json"), JSON.stringify({
      name: input.name, compatibility_date: "2026-06-01",
      workers_dev: true, preview_urls: false,
      assets: { directory: "./public", not_found_handling: "404-page" },
    }));
    const result = await runWrangler(require.resolve("wrangler"), root,
      ["deploy", "--dry-run", "--config", "wrangler.json", "--autoconfig=false", "--strict", "--tag", tag],
      input.credentials);
    expect(result).toContainEqual(expect.objectContaining({ type: "deploy", worker_name: input.name, version_id: null }));
  });
}, 15_000);

test.each([false, true])("Workers rollback reconciles 100% traffic by annotation, lost receipt %s", async (lostReceipt) => {
  expect(typeof workers.rollback).toBe("function");
  const targetVersion = "10e99ef0-aa8e-44eb-8dc2-4a916598bb5f";
  const current = { id: "current-release", versions: [{ version_id: version, percentage: 100 }] };
  const old = { id: "earlier-release", versions: [{ version_id: targetVersion, percentage: 100 }] };
  const rollbackTag = "560-rollback-" + createHash("sha256").update(input.marker).digest("hex");
  const resulting = { id: "rollback-release", versions: old.versions, annotations: { "workers/message": rollbackTag } };
  const checkpoint = vi.fn();
  const rollback = {
    ...input, checkpoint, previousVersionId: version, previousDeploymentId: current.id,
    rollbackRemoteVersionId: targetVersion, rollbackRemoteDeploymentId: old.id,
  };
  const writes: RequestInit[] = [];
  vi.stubGlobal("fetch", vi.fn((url: URL, request: RequestInit) => {
    if (request.method === "POST") {
      expect(url.pathname).toMatch(/\/workers\/scripts\/example-site\/deployments$/);
      expect(url.search).toBe("");
      writes.push(request);
      if (lostReceipt) throw new Error("connection closed before response");
      return respond(resulting);
    }
    if (url.pathname.endsWith("/workers/subdomain")) return respond({ subdomain: "fixture" });
    if (url.pathname.endsWith("/deployments")) return respond({ deployments: [...(writes.length ? [resulting] : []), current, old] });
    if (url.pathname.endsWith("/deployments/earlier-release")) return respond(old);
    if (url.pathname.endsWith("/versions/" + version)) return respond({ id: version, annotations: { "workers/tag": tag } });
    if (url.pathname.endsWith("/versions/" + targetVersion)) return respond({
      id: targetVersion, annotations: { "workers/tag": "560-" + "f".repeat(64) },
    });
    return respond(record);
  }));
  const write = workers.rollback!(rollback);
  const release = {
    remoteProjectId: input.remoteProjectId, remoteVersionId: targetVersion, remoteDeploymentId: "rollback-release",
    status: "SUCCESS", url: "https://example-site.fixture.workers.dev",
  };
  if (lostReceipt) await expect(write).rejects.toMatchObject({ code: "UNKNOWN_RESULT" });
  else {
    await expect(write).resolves.toEqual(release);
    expect(checkpoint).toHaveBeenCalledWith({
      remoteProjectId: input.remoteProjectId, remoteVersionId: targetVersion, remoteDeploymentId: "rollback-release",
    });
  }
  expect(writes).toHaveLength(1);
  expect(JSON.parse(String(writes[0].body))).toEqual({
    strategy: "percentage", versions: old.versions, annotations: { "workers/message": rollbackTag },
  });
  await expect(workers.reconcile(rollback)).resolves.toEqual(release);
  expect(writes).toHaveLength(1);
});

test("Workers rollback rejects a stale live version before any provider write", async () => {
  expect(typeof workers.rollback).toBe("function");
  const oldVersion = "30e99ef0-aa8e-44eb-8dc2-4a916598bb5f";
  const fetch = vi.fn((url: URL, request: RequestInit) => url.pathname.endsWith("/deployments") && request.method !== "POST"
    ? respond({ deployments: [{ id: "different-deployment", versions: [{ version_id: version, percentage: 100 }] }] })
    : respond(record));
  vi.stubGlobal("fetch", fetch);
  const beforeRemoteWrite = vi.fn();
  await expect(workers.rollback!({ ...input, previousVersionId: oldVersion, rollbackRemoteVersionId: oldVersion, beforeRemoteWrite }))
    .rejects.toMatchObject({ code: "CONFLICT" });
  expect(beforeRemoteWrite).not.toHaveBeenCalled();
  expect(fetch.mock.calls).toHaveLength(2);
  expect(fetch.mock.calls.every(([, request]) => request.method !== "POST")).toBe(true);
});

test.each([true, false])("Worker deletion requires the managed tag, tag present %s", async (managed) => {
  expect(typeof workers.deleteProject).toBe("function");
  const fetch = vi.fn((url: URL, request: RequestInit) => {
    expect(url.pathname).toMatch(new RegExp(`/workers/workers/${input.remoteProjectId}$`));
    expect(url.search).toBe("");
    return request.method === "DELETE"
      ? respond(null)
      : respond({ ...record, tags: managed ? record.tags : [] });
  });
  vi.stubGlobal("fetch", fetch);
  const deletion = workers.deleteProject!(input.credentials, input.remoteProjectId!, input.name);
  if (managed) {
    await expect(deletion).resolves.toBeUndefined();
    expect(fetch.mock.calls.map(([, options]) => options.method)).toEqual([undefined, "DELETE"]);
  } else {
    await expect(deletion).rejects.toMatchObject({ code: "UNSUPPORTED" });
    expect(fetch.mock.calls.map(([, options]) => options.method)).toEqual([undefined]);
  }
});

test("keeps superseded Workers versions out of production success", async () => {
  vi.stubGlobal("fetch", vi.fn((url: URL) => {
    if (url.pathname.endsWith("/workers/subdomain")) return respond({ subdomain: "fixture" });
    if (url.pathname.endsWith("/versions")) return respond([{ id: version, annotations: { "workers/tag": tag } }]);
    if (url.pathname.endsWith("/deployments")) return respond({ deployments: [
      { id: "current", versions: [{ version_id: "other-version", percentage: 100 }] },
      { id: "superseded", versions: [{ version_id: version, percentage: 100 }] },
    ] });
    return respond(record);
  }));
  await expect(workers.reconcile(input)).resolves.toEqual({
    remoteProjectId: input.remoteProjectId, remoteVersionId: version,
    remoteDeploymentId: "superseded", status: "PENDING",
  });
});
