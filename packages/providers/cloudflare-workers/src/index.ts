import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import {
  hostname, projectName, ProviderError, remoteHttps, remoteSegment, type Credentials,
  type DeployInput, type HostingProvider, type RemoteDomain, type RemoteRelease, type RollbackInput,
} from "@560/provider-sdk";
import {
  cloudflare, markerHash, nullOnMissing, rollbackWrite, runWrangler, type Cloudflare,
} from "@560/provider-sdk/cloudflare";
import { stageStaticSite, withStaging } from "@560/provider-sdk/staging";

const require = createRequire(import.meta.url);
const workerCollection = "/workers/workers";
const managedTag = "560-static-deploy";

interface Worker {
  id: string;
  name: string;
  tags?: string[];
  subdomain?: { enabled?: boolean; url?: string };
}

interface Version {
  id: string;
  annotations?: { "workers/tag"?: string };
}

interface Deployment {
  id: string;
  versions: { version_id: string; percentage: number }[];
  annotations?: { "workers/message"?: string };
}

interface WorkerDomain {
  id: string;
  hostname: string;
  service: string;
  enabled: boolean;
  cert_id?: string;
}

function recordPath(id: string) { return `${workerCollection}/${remoteSegment(id)}`; }
function deploymentsPath(name: string) { return `/workers/scripts/${projectName(name)}/deployments`; }
function releaseTag(marker: string) { return `560-${markerHash(marker)}`; }
function rollbackTag(marker: string) { return `560-rollback-${markerHash(marker)}`; }
function creationTag(marker: string) { return `create-${markerHash(marker).slice(0, 32)}`; }
function isManaged(worker: Worker) { return worker.tags?.includes(managedTag) === true; }
function sameId(left: string | undefined, right: string | undefined) {
  return !!left && !!right && left.replaceAll("-", "").toLowerCase() === right.replaceAll("-", "").toLowerCase();
}

async function getWorker(api: Cloudflare, id: string, name?: string) {
  const worker = await api<Worker>(recordPath(id));
  if (!worker?.id || !sameId(worker.id, id) || (name && worker.name !== name)) {
    throw new ProviderError("CONFLICT", "The stored Worker identity differs from the remote resource.");
  }
  return worker;
}

async function registeredSubdomain(api: Cloudflare): Promise<string | undefined> {
  const response = await nullOnMissing(api<{ subdomain?: string }>("/workers/subdomain"));
  if (!response?.subdomain) return undefined;
  return projectName(response.subdomain);
}

function publicUrl(worker: Worker, subdomain: string | undefined) {
  if (!subdomain || worker.subdomain?.enabled !== true) return undefined;
  return remoteHttps(worker.subdomain.url, (host) => host === `${worker.name}.${subdomain}.workers.dev`)?.origin;
}

async function deployments(api: Cloudflare, name: string) {
  const result = await nullOnMissing(api<{ deployments: Deployment[] }>(deploymentsPath(name)));
  if (!result) return [];
  if (!Array.isArray(result.deployments)) throw new ProviderError("UNAVAILABLE", "Workers deployment history is unavailable.");
  return result.deployments;
}

function isSoleVersion(deployment: Deployment, versionId: string) {
  return deployment.versions?.length === 1 && deployment.versions[0].percentage === 100
    && sameId(deployment.versions[0].version_id, versionId);
}

async function getVersion(api: Cloudflare, worker: Worker, versionId: string) {
  return nullOnMissing(api<Version>(`${recordPath(worker.id)}/versions/${remoteSegment(versionId)}`));
}

function isProviderVersion(version: Version | null) {
  return /^560-[a-f0-9]{64}$/.test(version?.annotations?.["workers/tag"] ?? "");
}

async function requireSafeUpdate(api: Cloudflare, worker: Worker, input: RollbackInput) {
  if (!isManaged(worker)) throw new ProviderError("UNSUPPORTED", "The Worker is managed outside this platform.");
  const active = (await deployments(api, worker.name))[0];
  if (!active && !input.previousVersionId) return false;
  const versionId = active?.versions?.[0]?.version_id;
  if (!active || !versionId || !isSoleVersion(active, versionId)
    || (input.previousDeploymentId && active.id !== input.previousDeploymentId)
    || (input.previousVersionId && !sameId(versionId, input.previousVersionId))
    || !isProviderVersion(await getVersion(api, worker, versionId))) {
    throw new ProviderError("CONFLICT", "The Worker's active deployment changed outside this target.");
  }
  return true;
}

function matchesRollback(deployment: Deployment, input: RollbackInput) {
  return !!input.rollbackRemoteVersionId && !!deployment.id
    && isSoleVersion(deployment, input.rollbackRemoteVersionId)
    && deployment.annotations?.["workers/message"] === rollbackTag(input.marker)
    && (!input.remoteDeploymentId || deployment.id === input.remoteDeploymentId);
}

async function reconcileRollback(api: Cloudflare, worker: Worker, input: RollbackInput): Promise<RemoteRelease | null> {
  const history = await deployments(api, worker.name);
  const match = history.find((item) => matchesRollback(item, input));
  if (!match) return null;
  const progress = {
    remoteProjectId: worker.id, remoteDeploymentId: match.id, remoteVersionId: input.rollbackRemoteVersionId,
  };
  if (history[0]?.id !== match.id) return { ...progress, status: "PENDING" };
  const url = publicUrl(worker, await registeredSubdomain(api));
  return { ...progress, status: "SUCCESS", ...(url ? { url } : {}) };
}

async function historicalVersion(api: Cloudflare, worker: Worker, versionId: string, deploymentId?: string) {
  const historic = deploymentId
    ? [await nullOnMissing(api<Deployment>(`${deploymentsPath(worker.name)}/${remoteSegment(deploymentId)}`))]
    : await deployments(api, worker.name);
  const deployment = historic.find((item) => item && (!deploymentId || item.id === deploymentId));
  if (deploymentId && !deployment) throw new ProviderError("NOT_FOUND", "The historical Cloudflare deployment is unavailable.");
  if (!historic.some((item) => item && (!deploymentId || item.id === deploymentId) && isSoleVersion(item, versionId))) {
    throw new ProviderError("INPUT_REJECTED", "The selected version did not serve all traffic in the historical deployment.");
  }
  const version = await getVersion(api, worker, versionId);
  if (!version) throw new ProviderError("NOT_FOUND", "The historical Cloudflare version is unavailable.");
  if (!sameId(version.id, versionId) || !isProviderVersion(version)) {
    throw new ProviderError("INPUT_REJECTED", "The historical version does not belong to a static release on this platform.");
  }
  return version;
}

async function findVersion(api: Cloudflare, worker: Worker, input: DeployInput): Promise<Version | undefined> {
  const tag = releaseTag(input.marker);
  if (input.remoteVersionId) {
    const version = await getVersion(api, worker, input.remoteVersionId);
    if (version && sameId(version.id, input.remoteVersionId) && version.annotations?.["workers/tag"] === tag) return version;
    return undefined;
  }
  const versions = await nullOnMissing(api.paged<Version>(`${recordPath(worker.id)}/versions`));
  const matches = versions?.filter((version) => version.annotations?.["workers/tag"] === tag);
  return matches?.length === 1 ? matches[0] : undefined;
}

async function getVersionRelease(api: Cloudflare, worker: Worker, input: DeployInput): Promise<RemoteRelease | null> {
  const version = await findVersion(api, worker, input);
  if (!version?.id) return null;
  const history = await deployments(api, worker.name);
  const deployment = history.find((item) =>
    (!input.remoteDeploymentId || item.id === input.remoteDeploymentId) && isSoleVersion(item, version.id));
  if (!deployment?.id || history[0]?.id !== deployment.id) {
    return { remoteProjectId: worker.id, remoteVersionId: version.id, ...(deployment?.id ? { remoteDeploymentId: deployment.id } : {}), status: "PENDING" };
  }
  const url = publicUrl(worker, await registeredSubdomain(api));
  return {
    remoteProjectId: worker.id,
    remoteVersionId: version.id,
    remoteDeploymentId: deployment.id,
    status: "SUCCESS",
    ...(url ? { url } : {}),
  };
}

function unknownRelease(worker: Worker, remoteVersionId?: string): RemoteRelease {
  return { remoteProjectId: worker.id, remoteVersionId, status: "UNKNOWN" };
}

function normalizeDomain(domain: WorkerDomain): RemoteDomain {
  return { id: domain.id, hostname: domain.hostname, status: domain.enabled && domain.cert_id ? "ACTIVE" : "PENDING" };
}

async function domainsFor(api: Cloudflare, worker: Worker) {
  const domains = await api<WorkerDomain[]>(`/workers/domains?service=${worker.name}`);
  return domains.filter((domain) => domain.service === worker.name);
}

async function getDomain(api: Cloudflare, worker: Worker, domain: RemoteDomain) {
  const actual = await api<WorkerDomain>(`/workers/domains/${remoteSegment(domain.id)}`);
  if (actual.service !== worker.name || actual.hostname !== hostname(domain.hostname)) {
    throw new ProviderError("CONFLICT", "The domain is attached to a different Worker.");
  }
  return actual;
}

export const workers: HostingProvider = {
  id: "cloudflare-workers",
  capabilities: { production: true, preview: false, history: true, import: true, domains: true, nativeRollback: true, deleteProject: true },

  async test(credentials) {
    await cloudflare(credentials)<Worker[]>(`${workerCollection}?per_page=1`);
    return { readable: true };
  },

  async listProjects(credentials) {
    const api = cloudflare(credentials);
    const [projects, subdomain] = await Promise.all([api.paged<Worker>(workerCollection), registeredSubdomain(api)]);
    return projects.map((project) => ({
      id: project.id,
      name: project.name,
      source: isManaged(project) ? "STATIC" : "UNKNOWN",
      url: publicUrl(project, subdomain),
    }));
  },

  async deploy(input) {
    if (input.mode !== "PRODUCTION") throw new ProviderError("UNSUPPORTED", "Workers previews are not enabled for this provider.");
    const api = cloudflare(input.credentials);
    const name = projectName(input.name);
    let worker: Worker | null = input.remoteProjectId
      ? await getWorker(api, input.remoteProjectId, name) : await nullOnMissing(api<Worker>(recordPath(name)));
    if (!input.remoteProjectId && worker) throw new ProviderError("CONFLICT", "That Worker name is already in use.");
    const hasActiveDeployment = worker ? await requireSafeUpdate(api, worker, input) : false;
    if (!await registeredSubdomain(api)) {
      throw new ProviderError("CONFIGURATION", "Register the account's workers.dev subdomain before deploying.");
    }

    return withStaging(async (root) => {
      const entry = require.resolve("wrangler");
      await stageStaticSite(input.directory, join(root, "public"));
      const config = {
        name,
        compatibility_date: "2026-06-01",
        workers_dev: true,
        preview_urls: false,
        assets: {
          directory: "./public",
          not_found_handling: input.routing === "SPA" ? "single-page-application" : "404-page",
        },
      };
      await writeFile(join(root, "wrangler.json"), JSON.stringify(config), { mode: 0o600 });

      if (!worker) {
        await input.beforeRemoteWrite?.();
        worker = await api<Worker>(workerCollection, {
          method: "POST",
          body: JSON.stringify({ name, tags: [managedTag, creationTag(input.marker)] }),
        });
        if (!worker?.id || worker.name !== name || !isManaged(worker)) {
          throw new ProviderError("UNKNOWN_RESULT", "Cloudflare did not confirm the newly reserved Worker.");
        }
      }
      await input.checkpoint?.({ remoteProjectId: worker.id });

      await input.beforeRemoteWrite?.();
      const output = await runWrangler(entry, root, [
        "deploy", "--config", "wrangler.json", "--autoconfig=false",
        "--strict", "--tag", releaseTag(input.marker), "--message", releaseTag(input.marker),
      ], input.credentials, hasActiveDeployment ? worker.id : undefined);
      const receipt = output.find((row) =>
        row.type === "deploy" && row.worker_name === name && typeof row.worker_tag === "string"
        && sameId(row.worker_tag, worker?.id));
      const versionId = typeof receipt?.version_id === "string" ? remoteSegment(receipt.version_id) : undefined;
      try {
        if (versionId) await input.checkpoint?.({ remoteProjectId: worker.id, remoteVersionId: versionId });
        const result = await workers.reconcile({ ...input, remoteProjectId: worker.id, remoteVersionId: versionId });
        return result ?? unknownRelease(worker, versionId);
      } catch {
        return unknownRelease(worker, versionId);
      }
    });
  },

  async reconcile(input) {
    if (input.mode !== "PRODUCTION") return null;
    const api = cloudflare(input.credentials);
    const name = projectName(input.name);
    const worker = input.remoteProjectId
      ? await nullOnMissing(getWorker(api, input.remoteProjectId, name))
      : await nullOnMissing(api<Worker>(recordPath(name)));
    if (!worker || worker.name !== name || !isManaged(worker)) return null;
    if (!input.remoteProjectId && !worker.tags?.includes(creationTag(input.marker))) return null;
    if (input.rollbackRemoteVersionId || input.rollbackRemoteDeploymentId) return reconcileRollback(api, worker, input);
    return getVersionRelease(api, worker, input);
  },

  async rollback(input) {
    if (input.mode !== "PRODUCTION" || !input.remoteProjectId || !input.previousVersionId || !input.rollbackRemoteVersionId) {
      throw new ProviderError("INPUT_REJECTED", "Workers rollback requires a known production target, live version, and historical version.");
    }
    const api = cloudflare(input.credentials);
    const worker = await getWorker(api, input.remoteProjectId, projectName(input.name));
    await requireSafeUpdate(api, worker, input);
    const version = await historicalVersion(api, worker, input.rollbackRemoteVersionId, input.rollbackRemoteDeploymentId);
    await input.beforeRemoteWrite?.();
    const result = await rollbackWrite<Deployment>(api, deploymentsPath(worker.name), JSON.stringify({
      strategy: "percentage",
      versions: [{ version_id: version.id, percentage: 100 }],
      annotations: { "workers/message": rollbackTag(input.marker) },
    }));
    if (!result || !matchesRollback(result, input)) {
      throw new ProviderError("UNKNOWN_RESULT", "Cloudflare did not confirm the identity of the new rollback deployment.");
    }
    const receipt = { remoteProjectId: worker.id, remoteDeploymentId: result.id, remoteVersionId: version.id };
    try {
      await input.checkpoint?.(receipt);
      return await reconcileRollback(api, worker, { ...input, remoteDeploymentId: result.id }) ?? { ...receipt, status: "PENDING" };
    } catch {
      return { ...receipt, status: "UNKNOWN" };
    }
  },

  async listDeployments(credentials: Credentials, remoteProjectId: string, name?: string) {
    const api = cloudflare(credentials);
    const worker = await getWorker(api, remoteProjectId, name);
    const [history, subdomain] = await Promise.all([deployments(api, worker.name), registeredSubdomain(api)]);
    const url = publicUrl(worker, subdomain);
    return history.map((deployment, index) => ({
      remoteProjectId: worker.id,
      remoteDeploymentId: deployment.id,
      remoteVersionId: deployment.versions?.length === 1 ? deployment.versions[0].version_id : undefined,
      status: "SUCCESS",
      ...(url && index === 0 ? { url } : {}),
    }));
  },

  async deleteProject(credentials, remoteProjectId, name) {
    if (!/^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(remoteProjectId)) {
      throw new ProviderError("INPUT_REJECTED", "Worker deletion requires an immutable Worker ID.");
    }
    const api = cloudflare(credentials);
    const worker = await getWorker(api, remoteProjectId, name);
    if (!isManaged(worker)) throw new ProviderError("UNSUPPORTED", "The Worker is managed outside this platform.");
    await api(recordPath(worker.id), { method: "DELETE" });
  },

  async listDomains(credentials, remoteProjectId, name) {
    const api = cloudflare(credentials);
    return (await domainsFor(api, await getWorker(api, remoteProjectId, name))).map(normalizeDomain);
  },

  async bindDomain(credentials, remoteProjectId, destination, options) {
    const api = cloudflare(credentials);
    const worker = await getWorker(api, remoteProjectId, options?.name);
    if (!isManaged(worker)) throw new ProviderError("UNSUPPORTED", "The Worker is managed outside this platform.");
    const host = hostname(destination);
    if (!options?.zoneId) throw new ProviderError("INPUT_REJECTED", "A Cloudflare zone ID is required.");
    const zoneId = remoteSegment(options.zoneId);
    const zone = await api<{ name: string; account?: { id?: string } }>(`/zones/${zoneId}`);
    if (zone.account?.id !== credentials.accountId || (host !== zone.name && !host.endsWith(`.${zone.name}`))) {
      throw new ProviderError("CONFLICT", "The domain does not belong to the configured Cloudflare account and zone.");
    }
    const existing = await api<WorkerDomain[]>(`/workers/domains?hostname=${host}`);
    const attached = existing.find((domain) => domain.hostname === host);
    if (attached?.service === worker.name) return normalizeDomain(attached);
    if (attached) throw new ProviderError("CONFLICT", "The domain is attached to a different Worker.");
    const records = await api<unknown[]>(`/zones/${zoneId}/dns_records?name=${host}`);
    if (records.length) throw new ProviderError("CONFLICT", "Existing DNS records require separate review.");
    const domain = await api<WorkerDomain>("/workers/domains", {
      method: "PUT",
      body: JSON.stringify({ hostname: host, service: worker.name, zone_id: zoneId, enabled: true }),
    });
    if (domain.hostname !== host || domain.service !== worker.name) {
      throw new ProviderError("UNKNOWN_RESULT", "Cloudflare did not confirm the Worker domain attachment.");
    }
    return normalizeDomain(domain);
  },

  async removeDomain(credentials, remoteProjectId, domain, name) {
    const api = cloudflare(credentials);
    const worker = await getWorker(api, remoteProjectId, name);
    if (!isManaged(worker)) throw new ProviderError("UNSUPPORTED", "The Worker is managed outside this platform.");
    const actual = await getDomain(api, worker, domain);
    await api(`/workers/domains/${remoteSegment(actual.id)}`, { method: "DELETE" });
  },

  async verifyDomain(credentials, remoteProjectId, domain, name) {
    const api = cloudflare(credentials);
    return normalizeDomain(await getDomain(api, await getWorker(api, remoteProjectId, name), domain));
  },
};
