import { afterEach, expect, test, vi } from "vitest";
import { Deployments, Projects } from "@edgeone/makers-sdk";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import JSZip from "jszip";
import type { DeployInput } from "@560/provider-sdk";
import { withStaging } from "@560/provider-sdk/staging";
import { edgeone } from "./index.ts";

afterEach(() => vi.restoreAllMocks());

const input: DeployInput = {
  credentials: { token: "placeholder", region: "global" }, name: "site", directory: "/unused",
  routing: "STATIC", mode: "PRODUCTION", marker: "test-run", remoteProjectId: "edge-project",
};

test("EdgeOne reconciles only from a saved deployment ID", async () => {
  const list = vi.spyOn(Deployments.prototype, "list");
  const get = vi.spyOn(Deployments.prototype, "get");
  await expect(edgeone.reconcile(input)).resolves.toBeNull();
  expect(list).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
});

test.each(["edgeone.site", "edgeone.cool", "edgeone.app"])("EdgeOne keeps signed %s URLs separate from durable URLs", async (suffix) => {
  const release = { projectId: "edge-project", deploymentId: "edge-release", env: "Production", status: "Success" };
  const accessUrl = `https://site.${suffix}/?eo_token=placeholder&eo_time=100`;
  vi.spyOn(Deployments.prototype, "get").mockResolvedValue(release);
  vi.spyOn(Deployments.prototype, "wait").mockResolvedValue({
    ...release, previewUrl: accessUrl,
  });
  await expect(edgeone.reconcile({ ...input, remoteDeploymentId: "edge-release" })).resolves.toEqual({
    remoteProjectId: "edge-project", remoteDeploymentId: "edge-release", status: "SUCCESS",
    verificationUrl: accessUrl,
  });
});

test.each([
  ["https://site.edgeone.app/", "https://site.edgeone.app"],
  ["https://site.edgeone.app.example.com/", undefined],
  ["https://site-notedgeone.app/", undefined],
  ["https://edgeone.app/", undefined],
] as const)("EdgeOne accepts only genuine unsigned preview hosts for %s", async (previewUrl, expected) => {
  const release = { projectId: "edge-project", deploymentId: "edge-release", env: "Preview", status: "Success" };
  vi.spyOn(Deployments.prototype, "get").mockResolvedValue(release);
  vi.spyOn(Deployments.prototype, "wait").mockResolvedValue({ ...release, previewUrl });
  await expect(edgeone.reconcile({ ...input, mode: "PREVIEW", remoteDeploymentId: "edge-release" })).resolves.toEqual({
    remoteProjectId: "edge-project", remoteDeploymentId: "edge-release", status: "SUCCESS",
    ...(expected ? { previewUrl: expected, url: expected } : {}),
  });
});

test("EdgeOne ZIP keeps root files intact and stages only server-generated routing", async () => {
  const beforeRemoteWrite = vi.fn(async () => {});
  vi.spyOn(Projects.prototype, "list").mockResolvedValue({
    items: [], page: 0, pageSize: 10, total: 0, hasNext: false,
  });
  vi.spyOn(Projects.prototype, "create").mockImplementation(async () => {
    expect(beforeRemoteWrite).toHaveBeenCalledTimes(1);
    return { projectId: "edge-project" };
  });
  vi.spyOn(Deployments.prototype, "deploy").mockImplementation(async (options) => {
    expect(beforeRemoteWrite).toHaveBeenCalledTimes(2);
    expect(options).toMatchObject({ projectId: "edge-project", env: "Production", wait: false });
    const artifact = options.artifact;
    if (!("archive" in artifact) || typeof artifact.archive !== "string") throw new Error("An archive path is required");
    const zip = await JSZip.loadAsync(await readFile(artifact.archive));
    expect(await zip.file("index.html")?.async("string")).toBe("<h1>exact source</h1>");
    expect(JSON.parse(await zip.file("edgeone.json")?.async("string") ?? "")).toEqual({
      rewrites: [{ source: "/*", destination: "/index.html" }],
    });
    return { projectId: "edge-project", deploymentId: "edge-release", env: "Production" };
  });
  const checkpoint = vi.fn(async () => {});
  await withStaging(async (directory) => {
    await writeFile(join(directory, "index.html"), "<h1>exact source</h1>");
    await expect(edgeone.deploy({ ...input, remoteProjectId: undefined, directory, routing: "SPA", checkpoint, beforeRemoteWrite }))
      .resolves.toEqual({ remoteProjectId: "edge-project", remoteDeploymentId: "edge-release", status: "PENDING" });
    expect(checkpoint).toHaveBeenNthCalledWith(1, { remoteProjectId: "edge-project" });
    expect(checkpoint).toHaveBeenNthCalledWith(2, { remoteProjectId: "edge-project", remoteDeploymentId: "edge-release" });
    expect(await readdir(directory)).toEqual(["index.html"]);
  });
});

test.each([true, false])("EdgeOne deletion requires a matching Direct Upload project, present %s", async (eligible) => {
  expect(typeof edgeone.deleteProject).toBe("function");
  const projectId = "edge-project";
  const item = { projectId, name: input.name, status: "Active", createdOn: "", modifiedOn: "" };
  const list = vi.spyOn(Projects.prototype, "list").mockResolvedValue({
    items: eligible ? [item] : [], page: 0, pageSize: 10, total: eligible ? 1 : 0, hasNext: false,
  });
  const remove = vi.spyOn(Projects.prototype, "delete").mockResolvedValue(undefined);
  const deletion = edgeone.deleteProject!(input.credentials, projectId, input.name);
  if (eligible) {
    await expect(deletion).resolves.toBeUndefined();
    expect(remove).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledWith({ projectId });
  } else {
    await expect(deletion).rejects.toMatchObject({ code: "UNSUPPORTED" });
    expect(remove).not.toHaveBeenCalled();
  }
  expect(list).toHaveBeenCalledWith({ projectIds: [projectId], provider: "Upload", pageSize: 10 });
});
