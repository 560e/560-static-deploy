import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { withStaging } from "@560/provider-sdk/staging";
import { vercel } from "./index.ts";

const credentials = { accountId: "team_fixture123", token: "synthetic-token" };
const project = { id: "prj_fixture", name: "test-site", accountId: credentials.accountId, framework: null };
const content = "<!doctype html><p>静态入口</p>";
const json = (value: unknown, status = 200) => Response.json(value, { status });
const notFound = () => json({ error: { code: "not_found" } }, 404);

afterEach(() => vi.unstubAllGlobals());

test.each([
  ["hobby", 200], ["pro", null], ["enterprise", null], ["unknown", undefined],
] as const)("maps the confirmed Vercel %s team plan to its documented project limit", async (plan, limit) => {
  vi.stubGlobal("fetch", vi.fn(async (url: URL) => {
    expect(url.pathname).toBe(`/v2/teams/${credentials.accountId}`);
    return json({ id: credentials.accountId, billing: { plan } });
  }));
  expect(await vercel.projectLimit!(credentials)).toEqual(limit === undefined ? undefined : { limit, source: "PLAN_REFERENCE" });
});

test("Vercel deploys only a generated prebuilt static output and verifies the production alias", async () => {
  await withStaging(async root => {
    const source = join(root, "source");
    await mkdir(source);
    await writeFile(join(source, "index.html"), content);
    const assets = new Map<string, string>();
    const checkpoint = vi.fn();
    const beforeRemoteWrite = vi.fn();
    let meta: Record<string, string>;
    vi.stubGlobal("fetch", vi.fn(async (input: URL, init: RequestInit) => {
      const url = new URL(input);
      expect(url.origin).toBe("https://api.vercel.com");
      expect(url.searchParams.get("teamId")).toBe(credentials.accountId);
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer synthetic-token");
      switch (`${init.method} ${url.pathname}`) {
        case "GET /v9/projects/test-site": return notFound();
        case "POST /v11/projects": return json(project, 201);
        case "POST /v2/files": {
          const bytes = Buffer.from(init.body as Uint8Array);
          const digest = createHash("sha1").update(bytes).digest("hex");
          expect(new Headers(init.headers).get("x-vercel-digest")).toBe(digest);
          assets.set(digest, bytes.toString());
          return new Response(null, { status: 200 });
        }
        case "POST /v13/deployments": {
          expect(url.searchParams.get("prebuilt")).toBe("1");
          expect(beforeRemoteWrite).toHaveBeenCalledTimes(2);
          const payload = JSON.parse(String(init.body));
          expect(payload).toMatchObject({ project: project.id, target: "production" });
          const references = Object.fromEntries(payload.files.map((file: { file: string; sha: string }) => [file.file, assets.get(file.sha)]));
          expect(references[".vercel/output/static/index.html"]).toBe(content);
          expect(JSON.parse(references[".vercel/output/config.json"] as string)).toEqual({ version: 3, routes: [
            { src: "^/$", dest: "/index.html" }, { handle: "filesystem" },
            { src: "^/(.+)/$", dest: "/$1/index.html", check: true }, { src: "/(.*)", dest: "/index.html" },
          ] });
          meta = payload.meta;
          return json({ id: "dpl_new", projectId: project.id }, 201);
        }
        case "GET /v13/deployments/dpl_new": return json({ id: "dpl_new", projectId: project.id, target: "production", readyState: "READY", aliasAssigned: true, alias: ["test-site.vercel.app"], meta });
        case "GET /v9/projects/prj_fixture": return json(project);
        case "GET /v4/aliases/test-site.vercel.app": return json({ alias: "test-site.vercel.app", projectId: project.id, deploymentId: "dpl_new" });
        default: throw Error(`Unexpected route ${init.method} ${url.pathname}`);
      }
    }));
    const input = { credentials, name: project.name, directory: source, routing: "SPA" as const, mode: "PRODUCTION" as const, marker: "release-1", beforeRemoteWrite, checkpoint };
    expect(await vercel.deploy(input)).toMatchObject({ status: "PENDING", remoteProjectId: project.id, remoteDeploymentId: "dpl_new" });
    expect(checkpoint).toHaveBeenCalledWith({ remoteProjectId: project.id, remoteDeploymentId: "dpl_new" });
    expect(await vercel.reconcile({ ...input, remoteProjectId: project.id, remoteDeploymentId: "dpl_new" })).toMatchObject({ status: "SUCCESS", url: "https://test-site.vercel.app/" });
  });
});

test("Vercel recovers an unacknowledged write by marker without issuing a second deployment", async () => {
  const marker = createHash("sha256").update("uncertain-write").digest("hex");
  const meta = { staticDeployMarker: marker, gitCommitSha: marker.slice(0, 40) };
  const output = { uid: "dpl_preview", projectId: project.id, target: null, state: "READY", meta };
  vi.stubGlobal("fetch", vi.fn(async (input: URL, init: RequestInit) => {
    expect(init.method).toBe("GET");
    const url = new URL(input);
    if (url.pathname === "/v9/projects/prj_fixture") return json(project);
    if (url.pathname === "/v7/deployments") {
      expect(url.searchParams.get("projectId")).toBe(project.id);
      expect(url.searchParams.get("sha")).toBe(marker.slice(0, 40));
      return json({ deployments: [output] });
    }
    if (url.pathname === "/v13/deployments/dpl_preview") return json({ ...output, id: output.uid, url: "preview.fixture.vercel.app" });
    throw Error(`Unexpected ${url.pathname}`);
  }));
  const result = await vercel.reconcile({ credentials, name: project.name, directory: "", routing: "STATIC", mode: "PREVIEW", marker: "uncertain-write", remoteProjectId: project.id });
  expect(result).toMatchObject({ status: "SUCCESS", remoteDeploymentId: "dpl_preview", previewUrl: "https://preview.fixture.vercel.app/" });
});

test("Vercel reconciles a preview request that it assigned to production using the current production alias", async () => {
  const marker = "first-preview";
  const remoteDeploymentId = "dpl_first";
  const host = "assigned-short-name.vercel.app";
  let markerMatches = true;
  let aliasMatches = true;
  vi.stubGlobal("fetch", vi.fn(async (input: URL, init: RequestInit) => {
    expect(init.method).toBe("GET");
    const url = new URL(input);
    if (url.pathname === "/v9/projects/prj_fixture") return json({ ...project, targets: { production: { id: remoteDeploymentId } } });
    if (url.pathname === "/v13/deployments/dpl_first") return json({
      id: remoteDeploymentId, projectId: project.id, target: "production", readyState: "READY",
      meta: { staticDeployMarker: markerMatches ? createHash("sha256").update(marker).digest("hex") : "different" },
      url: "immutable-deployment.vercel.app", alias: [host],
    });
    if (url.pathname === "/v4/aliases/test-site.vercel.app") return notFound();
    if (url.pathname === "/v4/aliases/" + host) return json({
      alias: host, projectId: project.id, deploymentId: aliasMatches ? remoteDeploymentId : "dpl_other",
    });
    throw Error("Unexpected " + url.pathname);
  }));
  const input = { credentials, name: project.name, directory: "", routing: "STATIC" as const, mode: "PREVIEW" as const,
    marker, remoteProjectId: project.id, remoteDeploymentId };
  expect(await vercel.reconcile(input)).toMatchObject({
    status: "SUCCESS", actualMode: "PRODUCTION", url: "https://" + host + "/", remoteDeploymentId,
  });
  aliasMatches = false;
  expect(await vercel.reconcile(input)).toMatchObject({ status: "PENDING" });
  markerMatches = false;
  expect(await vercel.reconcile(input)).toBeNull();
});

test("Vercel binds a subdomain and returns the recommended CNAME and ownership challenge", async () => {
  const name = "demo.example.com";
  const domain = { name, apexName: "example.com", projectId: project.id, verified: false,
    verification: [{ type: "TXT", domain: "_vercel.example.com", value: "vc-domain-verify=demo.example.com,fixture" }] };
  vi.stubGlobal("fetch", vi.fn(async (input: URL, init: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === "/v9/projects/prj_fixture") return json(project);
    if (url.pathname === `/v9/projects/prj_fixture/domains/${name}`) return notFound();
    if (url.pathname === "/v10/projects/prj_fixture/domains") {
      expect(init.method).toBe("POST");
      expect(JSON.parse(String(init.body))).toEqual({ name });
      return json(domain, 201);
    }
    if (url.pathname === `/v6/domains/${name}/config`) {
      expect(url.searchParams.get("projectIdOrName")).toBe(project.id);
      return json({ misconfigured: true, recommendedCNAME: [{ rank: 1, value: "fixture.vercel-dns-017.com." }] });
    }
    throw Error(`Unexpected ${url.pathname}`);
  }));
  expect(await vercel.bindDomain!(credentials, project.id, name, { name: project.name })).toEqual({
    id: name, hostname: name, status: "PENDING", dns: [
      { name, type: "CNAME", value: "fixture.vercel-dns-017.com" },
      { name: "_vercel.example.com", type: "TXT", value: "vc-domain-verify=demo.example.com,fixture" },
    ],
  });
});

test("Vercel domain reconciliation can find bindings past the first API page", async () => {
  const transport = vi.fn(async (input: URL) => {
    const url = new URL(input);
    if (url.pathname === "/v9/projects/prj_fixture") return json(project);
    expect(url.pathname).toBe("/v9/projects/prj_fixture/domains");
    const domain = (name: string) => ({ name, projectId: project.id });
    return url.searchParams.has("until")
      ? json({ domains: [domain("second.example.com")], pagination: { next: null } })
      : json({ domains: [domain("first.example.com")], pagination: { next: 1234 } });
  });
  vi.stubGlobal("fetch", transport);
  expect((await vercel.listDomains!(credentials, project.id)).map(item => item.hostname)).toEqual(["first.example.com", "second.example.com"]);
  expect(new URL(transport.mock.calls[2][0]).searchParams.get("until")).toBe("1234");
});
