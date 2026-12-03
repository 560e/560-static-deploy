import { createHash } from "node:crypto";
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  hostname, projectName, ProviderError, remoteHttps, remoteSegment,
  type DeployInput, type HostingProvider, type RemoteDomain, type RemoteProject, type RemoteRelease, type RemoteStatus,
} from "@560/provider-sdk";
import { prepare404, stageStaticSite, withStaging } from "@560/provider-sdk/staging";
import { client, optional, type VercelApi } from "./api.ts";
import { describeDomain, domainPath, requireDomain, type ProjectDomain } from "./domains.ts";

type Project = {
  id: string; name: string; accountId?: string; framework?: string | null; link?: unknown;
  targets?: { production?: { id?: string } };
};
type Deployment = {
  id?: string; uid?: string; projectId?: string; project?: { id?: string };
  target?: string | null; customEnvironment?: unknown; readyState?: string; state?: string;
  alias?: string[]; automaticAliases?: string[]; url?: string;
  meta?: Record<string, string | undefined>;
};
type Pagination = { next?: number | null };
type Alias = { alias: string; deploymentId: string; projectId: string; redirect?: string | null; deletedAt?: number | null };

const label = "staticDeployMarker";
const projectPath = (id: string) => `/v9/projects/${remoteSegment(id)}`;
const deploymentPath = (id: string) => `/v13/deployments/${remoteSegment(id)}`;
const hash = (marker: string) => createHash("sha256").update(marker).digest("hex");
const outputDirectory = ".vercel/output";

function requireProject(project: Project, name?: string, id?: string) {
  if (!project?.id?.startsWith("prj_") || (id && project.id !== id) || (name && project.name !== name)) {
    throw new ProviderError("CONFLICT", "Vercel returned a different project.");
  }
  if (project.framework || project.link) throw new ProviderError("UNSUPPORTED", "Vercel requires an unlinked static project for this target.");
  return project;
}

async function getProject(api: VercelApi, id: string, name?: string) {
  return requireProject(await api<Project>(projectPath(id)), name, id);
}

function deploymentId(deployment: Deployment) { return deployment.id ?? deployment.uid; }
function idOfProject(deployment: Deployment) { return deployment.projectId ?? deployment.project?.id; }
function remoteMode(deployment: Deployment): DeployInput["mode"] | undefined {
  if (deployment.customEnvironment) return undefined;
  if (deployment.target === "production") return "PRODUCTION";
  if (!deployment.target || deployment.target === "preview") return "PREVIEW";
}

function statusOf(deployment: Deployment): RemoteStatus {
  switch (deployment.readyState ?? deployment.state) {
    case "READY": return "SUCCESS";
    case "ERROR": case "CANCELED": return "FAILED";
    case "QUEUED": case "INITIALIZING": case "BUILDING": case "BLOCKED": return "PENDING";
    default: return "UNKNOWN";
  }
}

function platformUrl(host?: string) {
  if (!host || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.vercel\.app$/i.test(host)) return undefined;
  return remoteHttps(`https://${host}`, value => value === host.toLowerCase())?.href;
}

async function productionAlias(api: VercelApi, project: Project, deployment: Deployment) {
  const aliases = new Set([...(deployment.alias ?? []), ...(deployment.automaticAliases ?? [])]);
  const preferred = `${project.name}.vercel.app`;
  const candidates = [preferred, ...aliases].filter((host, index, all) => host !== deployment.url && all.indexOf(host) === index && platformUrl(host));
  for (const host of candidates.slice(0, 12)) {
    const alias = await optional(api<Alias>(`/v4/aliases/${hostname(host)}`, { query: { projectId: project.id } }));
    if (alias?.alias === host && alias.projectId === project.id && !alias.redirect && !alias.deletedAt) {
      if (alias.deploymentId === deploymentId(deployment)) return platformUrl(host);
      if (host === preferred) return undefined;
    }
  }
  return undefined;
}

async function* deployments(api: VercelApi, project: Project, extra: Record<string, string> = {}) {
  let cursor: number | null | undefined;
  const seen = new Set<number>();
  do {
    const result: { deployments: Deployment[]; pagination?: Pagination } = await api("/v7/deployments", {
      query: { projectId: project.id, limit: "50", ...extra, ...(cursor ? { until: String(cursor) } : {}) },
    });
    if (!Array.isArray(result.deployments)) throw new ProviderError("UNAVAILABLE", "Vercel returned an invalid deployment list.");
    for (const item of result.deployments) if (idOfProject(item) === project.id || !idOfProject(item)) yield item;
    cursor = result.pagination?.next;
    if (cursor && seen.has(cursor)) throw new ProviderError("UNAVAILABLE", "Vercel repeated a deployment page.");
    if (cursor) seen.add(cursor);
  } while (cursor);
}

async function readRelease(api: VercelApi, project: Project, input: DeployInput): Promise<RemoteRelease | null> {
  const marker = hash(input.marker);
  const matchesMode = (deployment: Deployment) => {
    const mode = remoteMode(deployment);
    return mode === input.mode || (mode === "PRODUCTION" && input.mode === "PREVIEW");
  };
  let id = input.remoteDeploymentId;
  if (!id) {
    for await (const item of deployments(api, project, { sha: marker.slice(0, 40) })) {
      if (item.meta?.[label] !== marker || !matchesMode(item) || !deploymentId(item)) continue;
      if (id) return null;
      id = deploymentId(item);
    }
  }
  if (!id) return null;
  const deployment = await optional(api<Deployment>(deploymentPath(id)));
  if (!deployment || deploymentId(deployment) !== id || idOfProject(deployment) !== project.id
    || deployment.meta?.[label] !== marker || !matchesMode(deployment)) return null;
  const mode = remoteMode(deployment);
  const result: RemoteRelease = { remoteProjectId: project.id, remoteDeploymentId: id, status: statusOf(deployment) };
  if (result.status !== "SUCCESS") return result;
  if (mode === "PRODUCTION") {
    // The first Git-less preview can be assigned to production by Vercel.
    if (input.mode === "PREVIEW" && project.targets?.production?.id !== id) return { ...result, status: "PENDING" };
    const url = await productionAlias(api, project, deployment);
    return url ? { ...result, url, ...(input.mode === "PREVIEW" ? { actualMode: mode } : {}) } : { ...result, status: "PENDING" };
  }
  const previewUrl = platformUrl(deployment.url);
  return previewUrl ? { ...result, previewUrl } : { ...result, status: "PENDING" };
}

async function filesIn(directory: string, prefix: string) {
  const files: { path: string; name: string }[] = [];
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, item.name);
    const name = `${prefix}/${item.name}`;
    if (item.isDirectory()) files.push(...await filesIn(path, name));
    else files.push({ path, name });
  }
  return files;
}

async function uploadFiles(api: VercelApi, root: string) {
  const assets = await filesIn(root, outputDirectory);
  const references: { file: string; sha: string; size: number }[] = [];
  for (let index = 0; index < assets.length; index += 4) {
    references.push(...await Promise.all(assets.slice(index, index + 4).map(async ({ path, name }) => {
      const bytes = await readFile(path);
      const digest = createHash("sha1").update(bytes).digest("hex");
      await api("/v2/files", { method: "POST", file: { bytes, digest } });
      return { file: name, sha: digest, size: bytes.length };
    })));
  }
  return references;
}

async function requireCurrentProduction(api: VercelApi, project: Project, id: string) {
  const previous = await optional(api<Deployment>(deploymentPath(id)));
  if (!previous || idOfProject(previous) !== project.id || previous.target !== "production"
    || !await productionAlias(api, project, previous)) {
    throw new ProviderError("CONFLICT", "The current Vercel production deployment differs from the stored release.");
  }
}

export const vercel: HostingProvider = {
  id: "vercel",
  capabilities: { production: true, preview: true, history: true, import: false, domains: true, nativeRollback: false },

  async test(credentials) {
    const result = await client(credentials)<Project[] | { projects: Project[] }>("/v10/projects", { query: { limit: "1" } });
    if (!(Array.isArray(result) || Array.isArray(result?.projects))) throw new ProviderError("UNAVAILABLE", "Vercel returned an invalid project list.");
    return { readable: true };
  },

  async listProjects(credentials) {
    const api = client(credentials);
    const projects: RemoteProject[] = [];
    let cursor: number | null | undefined;
    const seen = new Set<number>();
    do {
      const result: Project[] | { projects: Project[]; pagination?: Pagination } = await api("/v10/projects", {
        query: { limit: "50", ...(cursor ? { until: String(cursor) } : {}) },
      });
      const rows = Array.isArray(result) ? result : result.projects;
      for (const row of rows) projects.push({ id: row.id, name: row.name, source: row.framework || row.link ? "EXTERNAL" : "UNKNOWN" });
      cursor = Array.isArray(result) ? null : result.pagination?.next;
      if (cursor && seen.has(cursor)) throw new ProviderError("UNAVAILABLE", "Vercel repeated a project page.");
      if (cursor) seen.add(cursor);
    } while (cursor);
    return projects;
  },

  async projectLimit(credentials) {
    const api = client(credentials);
    const team = await api<{ id?: string; billing?: { plan?: string } }>(`/v2/teams/${remoteSegment(credentials.accountId!)}`);
    if (team.id !== credentials.accountId) return undefined;
    switch (team.billing?.plan) {
      case "hobby": return { limit: 200, source: "PLAN_REFERENCE" };
      case "pro": case "enterprise": return { limit: null, source: "PLAN_REFERENCE" };
      default: return undefined;
    }
  },

  async deploy(input) {
    const api = client(input.credentials);
    const name = projectName(input.name);
    let project: Project | undefined;
    if (input.remoteProjectId) project = await getProject(api, input.remoteProjectId, name);
    else if (await optional(api<Project>(projectPath(name)))) throw new ProviderError("CONFLICT", "That Vercel project name is already in use.");

    return withStaging(async root => {
      const output = join(root, "output");
      await mkdir(output);
      const site = join(output, "static");
      await stageStaticSite(input.directory, site);
      await prepare404(site, input.routing);
      const routes = [
        { src: "^/$", dest: "/index.html" },
        { handle: "filesystem" },
        { src: "^/(.+)/$", dest: "/$1/index.html", check: true },
        input.routing === "SPA" ? { src: "/(.*)", dest: "/index.html" } : { src: "/(.*)", dest: "/404.html", status: 404 },
      ];
      await writeFile(join(output, "config.json"), JSON.stringify({ version: 3, routes }), { flag: "wx" });
      const files = await uploadFiles(api, output);
      if (!project) {
        await input.beforeRemoteWrite?.();
        const created = await api<Project>("/v11/projects", { method: "POST", json: { name, framework: null }, write: true });
        if (!created?.id || created.name !== name || (created.accountId && created.accountId !== input.credentials.accountId)) {
          throw new ProviderError("UNKNOWN_RESULT", "Vercel did not confirm the new project.");
        }
        project = requireProject(created, name);
        await input.checkpoint?.({ remoteProjectId: project.id });
      }
      if (input.mode === "PRODUCTION" && input.previousDeploymentId) await requireCurrentProduction(api, project, input.previousDeploymentId);
      const marker = hash(input.marker);
      await input.beforeRemoteWrite?.();
      const deployment = await api<Deployment>("/v13/deployments", {
        method: "POST", query: { prebuilt: "1", forceNew: "1", skipAutoDetectionConfirmation: "1" }, write: true,
        json: { name, project: project.id, files, meta: { [label]: marker, gitCommitSha: marker.slice(0, 40) }, ...(input.mode === "PRODUCTION" ? { target: "production" } : {}) },
      });
      const id = deploymentId(deployment);
      if (!id?.startsWith("dpl_") || (idOfProject(deployment) && idOfProject(deployment) !== project.id)) {
        throw new ProviderError("UNKNOWN_RESULT", "Vercel did not confirm the deployment identifier.");
      }
      const receipt = { remoteProjectId: project.id, remoteDeploymentId: remoteSegment(id) };
      await input.checkpoint?.(receipt);
      return { ...receipt, status: "PENDING" };
    });
  },

  async reconcile(input) {
    if (!input.remoteProjectId) return null;
    const api = client(input.credentials);
    const project = await optional(getProject(api, input.remoteProjectId, input.name));
    return project ? readRelease(api, project, input) : null;
  },

  async listDeployments(credentials, remoteProjectId, name) {
    const api = client(credentials);
    const project = await getProject(api, remoteProjectId, name);
    const result: RemoteRelease[] = [];
    for await (const item of deployments(api, project)) {
      const id = deploymentId(item);
      if (!id || !item.meta?.[label]) continue;
      const status = statusOf(item);
      result.push({ remoteProjectId: project.id, remoteDeploymentId: id, status,
        ...(status === "SUCCESS" ? { url: platformUrl(item.url) } : {}) });
    }
    return result;
  },

  async listDomains(credentials, remoteProjectId) {
    const api = client(credentials);
    const project = await getProject(api, remoteProjectId);
    const domains: RemoteDomain[] = [];
    let cursor: number | null | undefined;
    const seen = new Set<number>();
    do {
      const result: { domains: ProjectDomain[]; pagination?: Pagination } = await api(`/v9/projects/${remoteSegment(project.id)}/domains`, {
        query: { limit: "100", ...(cursor ? { until: String(cursor) } : {}) },
      });
      if (!Array.isArray(result.domains)) throw new ProviderError("UNAVAILABLE", "Vercel returned an invalid domain list.");
      for (const domain of result.domains) {
        if (!domain.gitBranch && !domain.customEnvironmentId && !domain.redirect && (!domain.projectId || domain.projectId === project.id)) {
          domains.push({ id: domain.name, hostname: domain.name, status: "PENDING" });
        }
      }
      cursor = result.pagination?.next;
      if (cursor && seen.has(cursor)) throw new ProviderError("UNAVAILABLE", "Vercel repeated a domain page.");
      if (cursor) seen.add(cursor);
    } while (cursor);
    return domains;
  },

  async bindDomain(credentials, remoteProjectId, destination, options) {
    const api = client(credentials);
    const project = await getProject(api, remoteProjectId, options?.name);
    const name = hostname(destination);
    const existing = await optional(api<ProjectDomain>(domainPath(project.id, name)));
    const domain = existing ?? await api<ProjectDomain>(`/v10/projects/${remoteSegment(project.id)}/domains`, {
      method: "POST", json: { name }, write: true,
    });
    return describeDomain(api, project.id, domain, name);
  },

  async verifyDomain(credentials, remoteProjectId, current, name) {
    const api = client(credentials);
    const project = await getProject(api, remoteProjectId, name);
    const path = domainPath(project.id, current.hostname);
    const domain = requireDomain(await api<ProjectDomain>(path), project.id, current.hostname);
    let observed = domain;
    if (!domain.verified) {
      try { observed = await api<ProjectDomain>(`${path}/verify`, { method: "POST", write: true }); }
      catch (error) {
        if (!(error instanceof ProviderError) || error.code !== "INPUT_REJECTED") throw error;
      }
    }
    return describeDomain(api, project.id, observed, current.hostname);
  },

  async removeDomain(credentials, remoteProjectId, domain, name) {
    const api = client(credentials);
    const project = await getProject(api, remoteProjectId, name);
    const path = domainPath(project.id, domain.hostname);
    const current = await optional(api<ProjectDomain>(path));
    if (!current) return;
    requireDomain(current, project.id, domain.hostname);
    await api(path, { method: "DELETE", write: true });
  },
};
