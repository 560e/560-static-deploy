import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import {
  hostname, projectName, ProviderError, remoteHttps, remoteSegment,
  type HostingProvider, type RemoteDomain, type RemoteProject, type RemoteRelease, type RemoteStatus, type RollbackInput,
} from "@560/provider-sdk";
import {
  cloudflare, markerHash, nullOnMissing, rollbackWrite, runWrangler, type Cloudflare,
} from "@560/provider-sdk/cloudflare";
import { prepare404, stageStaticSite, withStaging } from "@560/provider-sdk/staging";

const require = createRequire(import.meta.url);
const collection = "/pages/projects";
const projectPageSize = 10;
const domainPageSize = 25;

interface Project {
  id: string;
  name: string;
  subdomain?: string;
  production_branch: string;
  source?: { type?: string } | null;
  uses_functions?: boolean;
  canonical_deployment?: Deployment | null;
  latest_deployment?: Deployment | null;
}

interface Stage {
  name?: string;
  status?: string;
}

interface Deployment {
  id: string;
  project_id: string;
  project_name: string;
  environment: string;
  url?: string;
  latest_stage?: Stage;
  stages?: Stage[];
  deployment_trigger?: { metadata?: { commit_hash?: string } };
  source?: { type?: string } | null;
  is_skipped?: boolean;
  uses_functions?: boolean;
}

interface PagesDomain {
  id: string;
  domain_id?: string;
  name: string;
  status: string;
  validation_data?: { txt_name?: string; txt_value?: string };
}

function path(name: string) { return `${collection}/${projectName(name)}`; }
function commit(marker: string) { return markerHash(marker).slice(0, 40); }
function isDirectUpload(project: Project) { return project.source == null; }

function requireDirectUpload(project: Project) {
  if (!isDirectUpload(project)) throw new ProviderError("UNSUPPORTED", "The Pages project is Git-integrated.");
}

function classifySource(project: Project): RemoteProject["source"] {
  const deployments = [project.canonical_deployment, project.latest_deployment].filter((release) => release != null);
  if (!isDirectUpload(project) || project.uses_functions === true
    || deployments.some((release) => release.source != null || release.uses_functions === true)) return "EXTERNAL";
  if (project.uses_functions === false
    || (deployments.length > 0 && deployments.every((release) => release.uses_functions === false))) return "STATIC";
  return "UNKNOWN";
}

function requireStaticProject(project: Project) {
  requireDirectUpload(project);
  const source = classifySource(project);
  if (source === "EXTERNAL" || (source === "UNKNOWN" && (project.canonical_deployment || project.latest_deployment))) {
    throw new ProviderError("UNSUPPORTED", "Cloudflare Pages requires deployments confirmed as assets-only.");
  }
}

async function byId(api: Cloudflare, id: string, name?: string) {
  const project = name ? await api<Project>(path(name))
    : (await api.paged<Project>(collection, projectPageSize)).find((item) => item.id === id);
  if (!project) throw new ProviderError("NOT_FOUND", "The Pages project could not be found.");
  if (project.id !== id || (name && project.name !== name)) {
    throw new ProviderError("CONFLICT", "The remote Pages project identity differs from the stored project.");
  }
  return project;
}

function platformUrl(project: Project, deployment?: Deployment) {
  const base = remoteHttps(project.subdomain ? `https://${project.subdomain}` : undefined, (host) =>
    /^[a-z0-9][a-z0-9-]*\.pages\.dev$/.test(host));
  if (!base || base.search) return undefined;
  if (!deployment) return base.origin;
  const url = remoteHttps(deployment.url, (host) => host.endsWith(`.${base.hostname}`));
  return url && !url.search ? url.origin : undefined;
}

function statusOf(deployment: Deployment): RemoteStatus {
  const latest = deployment.latest_stage;
  const stages = deployment.stages ?? [];
  if ([latest, ...stages].some((stage) => stage?.status === "failure" || stage?.status === "canceled")) return "FAILED";
  if ([latest, ...stages].some((stage) => stage?.name === "deploy" && stage.status === "success")) return "SUCCESS";
  if (!latest || latest.status === "idle" || latest.status === "active" || latest.status === "success") return "PENDING";
  return "UNKNOWN";
}

function normalize(project: Project, deployment: Deployment, viewHistory = false): RemoteRelease {
  const status = statusOf(deployment);
  const previewUrl = status === "SUCCESS" ? platformUrl(project, deployment) : undefined;
  const url = status !== "SUCCESS" ? undefined : deployment.environment === "production" && !viewHistory
    ? platformUrl(project) : previewUrl;
  return {
    remoteProjectId: project.id,
    remoteDeploymentId: deployment.id,
    status,
    ...(url ? { url } : {}),
    ...(previewUrl ? { previewUrl } : {}),
  };
}

function sameProject(deployment: Deployment, project: Project) {
  return deployment.project_id === project.id && deployment.project_name === project.name;
}

function isRestorable(deployment: Deployment, project: Project, id: string) {
  return deployment.id === id && sameProject(deployment, project) && deployment.environment === "production"
    && deployment.source == null && deployment.is_skipped !== true && deployment.uses_functions !== true
    && statusOf(deployment) === "SUCCESS";
}

function reconcileRollback(project: Project, input: RollbackInput): RemoteRelease | null {
  const active = project.canonical_deployment;
  const restoreId = input.rollbackRemoteDeploymentId;
  if (!active || !restoreId || (input.remoteDeploymentId && input.remoteDeploymentId !== restoreId)
    || !isRestorable(active, project, restoreId)) return null;
  return normalize(project, active);
}

function domainUrl(project: Project, domain?: string) {
  const base = `${path(project.name)}/domains`;
  return domain ? `${base}/${hostname(domain)}` : base;
}

function normalizeDomain(project: Project, domain: PagesDomain): RemoteDomain {
  const status = domain.status === "active" ? "ACTIVE" : ["deactivated", "blocked", "error"].includes(domain.status)
    ? "FAILED" : ["initializing", "pending"].includes(domain.status) ? "PENDING" : "UNKNOWN";
  const dns: NonNullable<RemoteDomain["dns"]> = [];
  const target = platformUrl(project);
  if (target) dns.push({ name: domain.name, value: new URL(target).hostname, type: "CNAME" });
  if (domain.validation_data?.txt_name && domain.validation_data.txt_value) {
    dns.push({ name: domain.validation_data.txt_name, value: domain.validation_data.txt_value, type: "TXT" });
  }
  return { id: domain.domain_id || domain.id, hostname: domain.name, status, ...(dns.length ? { dns } : {}) };
}

async function domainFor(api: Cloudflare, project: Project, domain: RemoteDomain) {
  const actual = normalizeDomain(project, await api<PagesDomain>(domainUrl(project, domain.hostname)));
  if (actual.id !== domain.id || actual.hostname !== hostname(domain.hostname)) {
    throw new ProviderError("CONFLICT", "The remote Pages domain identity differs from the stored domain.");
  }
  return actual;
}

export const pages: HostingProvider = {
  id: "cloudflare-pages",
  capabilities: { production: true, preview: true, history: true, import: true, domains: true, nativeRollback: true, deleteProject: true },

  async test(credentials) {
    await cloudflare(credentials)<Project[]>(`${collection}?per_page=1`);
    return { readable: true };
  },

  async listProjects(credentials) {
    const projects = await cloudflare(credentials).paged<Project>(collection, projectPageSize);
    return projects.map((project) => ({
      id: project.id,
      name: project.name,
      source: classifySource(project),
      url: platformUrl(project),
    }));
  },

  async projectLimit() {
    // Cloudflare documents a default account limit with possible exceptions.
    return { limit: 100, source: "PLAN_REFERENCE" };
  },

  async deploy(input) {
    const api = cloudflare(input.credentials);
    const name = projectName(input.name);
    let project = input.remoteProjectId
      ? await byId(api, input.remoteProjectId, name) : await nullOnMissing(api<Project>(path(name)));
    if (project) {
      requireStaticProject(project);
      if (!input.remoteProjectId) throw new ProviderError("CONFLICT", "That Pages project name is already in use.");
      const live = project.canonical_deployment;
      if (input.mode === "PRODUCTION" && input.previousDeploymentId && live?.id !== input.previousDeploymentId) {
        throw new ProviderError("CONFLICT", "The live Pages deployment changed outside this target.");
      }
    }

    return withStaging(async (root) => {
      const entry = require.resolve("wrangler");
      await stageStaticSite(input.directory, join(root, "public"));
      await prepare404(join(root, "public"), input.routing);
      await writeFile(join(root, "wrangler.json"), JSON.stringify({
        name, pages_build_output_dir: "./public", compatibility_date: "2026-06-01",
      }), { mode: 0o600 });
      if (!project) {
        await input.beforeRemoteWrite?.();
        project = await api<Project>(collection, {
          method: "POST", body: JSON.stringify({ name, production_branch: "main" }),
        });
        if (!project?.id || project.name !== name || classifySource(project) === "EXTERNAL") {
          throw new ProviderError("UNKNOWN_RESULT", "Cloudflare did not confirm the new Direct Upload Pages project.");
        }
      }
      const branch = input.mode === "PRODUCTION" ? project.production_branch : `preview-${commit(input.marker).slice(0, 16)}`;
      if (!branch || (input.mode === "PREVIEW" && branch === project.production_branch)) {
        throw new ProviderError("CONFIGURATION", "Pages production branch is missing or conflicts with the preview branch.");
      }
      await input.checkpoint?.({ remoteProjectId: project.id });
      await input.beforeRemoteWrite?.();
      const output = await runWrangler(entry, root, [
        "pages", "deploy", "./public", "--force", `--project-name=${name}`,
        `--branch=${branch}`, `--commit-hash=${commit(input.marker)}`, "--commit-dirty=false",
      ], input.credentials);
      const receipt = output.find((row) => row.type === "pages-deploy" && row.pages_project === name);
      const deploymentId = typeof receipt?.deployment_id === "string" ? remoteSegment(receipt.deployment_id) : undefined;
      try {
        if (deploymentId) await input.checkpoint?.({ remoteProjectId: project.id, remoteDeploymentId: deploymentId });
        const result = await pages.reconcile({ ...input, remoteProjectId: project.id, remoteDeploymentId: deploymentId });
        return result ?? { remoteProjectId: project.id, remoteDeploymentId: deploymentId, status: "UNKNOWN" };
      } catch {
        return { remoteProjectId: project.id, remoteDeploymentId: deploymentId, status: "UNKNOWN" };
      }
    });
  },

  async reconcile(input) {
    if (!input.remoteProjectId) return null;
    const api = cloudflare(input.credentials);
    const project = await nullOnMissing(byId(api, input.remoteProjectId, input.name));
    if (!project || !isDirectUpload(project)) return null;
    if (input.rollbackRemoteDeploymentId || input.rollbackRemoteVersionId) {
      return input.mode === "PRODUCTION" ? reconcileRollback(project, input) : null;
    }
    const historyPath = `${path(project.name)}/deployments`;
    const environment = input.mode === "PRODUCTION" ? "production" : "preview";
    const results = input.remoteDeploymentId
      ? [await nullOnMissing(api<Deployment>(`${historyPath}/${remoteSegment(input.remoteDeploymentId)}`))]
      : await api.paged<Deployment>(`${historyPath}?env=${environment}`);
    const matches = results.filter((item): item is Deployment =>
      !!item && sameProject(item, project) && (!input.remoteDeploymentId || item.id === input.remoteDeploymentId)
      && item.environment === environment && item.deployment_trigger?.metadata?.commit_hash === commit(input.marker));
    if (matches.length !== 1) return null;
    const result = normalize(project, matches[0]);
    if (input.mode === "PRODUCTION" && result.status === "SUCCESS" && project.canonical_deployment?.id !== result.remoteDeploymentId) {
      return { remoteProjectId: project.id, remoteDeploymentId: result.remoteDeploymentId, status: "PENDING" };
    }
    return result;
  },

  async rollback(input) {
    if (input.mode !== "PRODUCTION" || !input.remoteProjectId || !input.rollbackRemoteDeploymentId) {
      throw new ProviderError("INPUT_REJECTED", "Pages rollback requires a known production target and historical deployment.");
    }
    const api = cloudflare(input.credentials);
    const project = await byId(api, input.remoteProjectId, input.name);
    requireStaticProject(project);
    const converged = reconcileRollback(project, input);
    if (converged) return converged;
    const active = project.canonical_deployment;
    if (!active || !input.previousDeploymentId || !isRestorable(active, project, input.previousDeploymentId)) {
      throw new ProviderError("CONFLICT", "The Pages production deployment differs from the stored live deployment.");
    }
    const historicalPath = `${path(project.name)}/deployments/${remoteSegment(input.rollbackRemoteDeploymentId)}`;
    const previous = await api<Deployment>(historicalPath);
    if (!previous || !isRestorable(previous, project, input.rollbackRemoteDeploymentId)) {
      throw new ProviderError("INPUT_REJECTED", "Pages rollback requires a successful static production deployment on this project.");
    }
    await input.beforeRemoteWrite?.();
    const updated = await rollbackWrite<Deployment>(api, `${historicalPath}/rollback`);
    if (!updated || !isRestorable(updated, project, previous.id)) {
      throw new ProviderError("UNKNOWN_RESULT", "Cloudflare did not confirm the production deployment restored by rollback.");
    }
    const receipt = { remoteProjectId: project.id, remoteDeploymentId: updated.id };
    try {
      await input.checkpoint?.(receipt);
      const refreshed = await byId(api, project.id, project.name);
      const result = isDirectUpload(refreshed) ? reconcileRollback(refreshed, input) : null;
      return result ?? { ...receipt, status: "PENDING" };
    } catch {
      return { ...receipt, status: "UNKNOWN" };
    }
  },

  async listDeployments(credentials, remoteProjectId, name) {
    const api = cloudflare(credentials);
    const project = await byId(api, remoteProjectId, name);
    return (await api.paged<Deployment>(`${path(project.name)}/deployments`))
      .filter((deployment) => sameProject(deployment, project)).map((deployment) => normalize(project, deployment, true));
  },

  async deleteProject(credentials, remoteProjectId, name) {
    const api = cloudflare(credentials);
    const target = await byId(api, remoteProjectId, name);
    // The Pages API takes a name for DELETE. Verify that it still resolves to the stored ID.
    const project = name ? target : await byId(api, remoteProjectId, target.name);
    requireStaticProject(project);
    await api(path(project.name), { method: "DELETE" });
  },

  async listDomains(credentials, remoteProjectId, name) {
    const api = cloudflare(credentials);
    const project = await byId(api, remoteProjectId, name);
    return (await api.paged<PagesDomain>(domainUrl(project), domainPageSize)).map((domain) => normalizeDomain(project, domain));
  },

  async bindDomain(credentials, remoteProjectId, domain, options) {
    const api = cloudflare(credentials);
    const project = await byId(api, remoteProjectId, options?.name);
    requireDirectUpload(project);
    const host = hostname(domain);
    const existing = await nullOnMissing(api<PagesDomain>(domainUrl(project, host)));
    if (existing) return normalizeDomain(project, existing);
    const attached = await api<PagesDomain>(domainUrl(project), { method: "POST", body: JSON.stringify({ name: host }) });
    if (attached.name !== host) throw new ProviderError("UNKNOWN_RESULT", "Cloudflare did not confirm the Pages domain attachment.");
    return normalizeDomain(project, attached);
  },

  async removeDomain(credentials, remoteProjectId, domain, name) {
    const api = cloudflare(credentials);
    const project = await byId(api, remoteProjectId, name);
    requireDirectUpload(project);
    await domainFor(api, project, domain);
    await api(domainUrl(project, domain.hostname), { method: "DELETE" });
  },

  async verifyDomain(credentials, remoteProjectId, domain, name) {
    const api = cloudflare(credentials);
    const project = await byId(api, remoteProjectId, name);
    return domainFor(api, project, domain);
  },
};
