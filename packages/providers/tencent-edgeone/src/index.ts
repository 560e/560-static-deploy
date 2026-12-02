import { createReadStream, createWriteStream } from "node:fs";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import JSZip from "jszip";
import {
  AuthError, ConflictError, Makers, MakersError, NotFoundError, RateLimitError, UploadError, ValidationError,
  type CustomDomain, type Deployment,
} from "@edgeone/makers-sdk";
import {
  hostname, projectName, ProviderError, remoteHttps, remoteSegment, type Credentials, type DeployInput,
  type HostingProvider, type RemoteDomain, type RemoteRelease, type RemoteStatus,
} from "@560/provider-sdk";
import { prepare404, stageStaticSite, withStaging } from "@560/provider-sdk/staging";

function client(credentials: Credentials) {
  if (!credentials.token.trim() || !["china", "global"].includes(credentials.region ?? "")) {
    throw new ProviderError("CONFIGURATION", "Configure an EdgeOne API token and its issuing site.");
  }
  return new Makers({ token: credentials.token, region: credentials.region, retries: 0, timeout: 30 });
}

function mapError(error: unknown, writing: boolean) {
  if (error instanceof ProviderError) return error;
  if (error instanceof AuthError) return new ProviderError("AUTHORIZATION", "EdgeOne rejected the account or token permissions.");
  if (error instanceof NotFoundError) return new ProviderError("NOT_FOUND", "EdgeOne could not find the resource.");
  if (error instanceof ConflictError || (error instanceof MakersError && error.code === "ResourceUnavailable"
    && /project name exists/i.test(error.message))) {
    return new ProviderError("CONFLICT", "EdgeOne reported a conflicting resource.");
  }
  if (error instanceof ValidationError) return new ProviderError("INPUT_REJECTED", "EdgeOne rejected the request.");
  if (error instanceof UploadError) return new ProviderError("UNAVAILABLE", "EdgeOne could not upload static assets.");
  if (error instanceof RateLimitError && !writing) return new ProviderError("RATE_LIMITED", "EdgeOne rate limited the request.");
  if (writing) return new ProviderError("UNKNOWN_RESULT", "EdgeOne write outcome requires reconciliation.");
  return new ProviderError("UNAVAILABLE", "EdgeOne could not be reached or verified.");
}

async function sdk<T>(action: () => Promise<T>, writing = false): Promise<T> {
  try { return await action(); }
  catch (error) { throw mapError(error, writing); }
}

function env(input: DeployInput) { return input.mode === "PRODUCTION" ? "Production" : "Preview"; }

async function uploadProject(makers: Makers, id: string, name?: string) {
  const result = await sdk(() => makers.projects.list({ projectIds: [remoteSegment(id)], provider: "Upload", pageSize: 10 }));
  const project = result.items.find((item) => item.projectId === id);
  if (!project || (name && project.name !== name)) {
    throw new ProviderError("UNSUPPORTED", "EdgeOne did not confirm a matching Direct Upload project.");
  }
  return project;
}

function allowedTemporaryHost(host: string) {
  return [".edgeone.site", ".edgeone.cool", ".edgeone.app"].some((suffix) => host.endsWith(suffix));
}

function statusOf(status: string | undefined): RemoteStatus {
  switch (status) {
    case "Success": return "SUCCESS";
    case undefined:
    case "Pending":
    case "Process": return "PENDING";
    case "Failed":
    case "Timeout":
    case "Cancelled":
    case "Invalid": return "FAILED";
    default: return "UNKNOWN";
  }
}

function simpleRelease(deployment: Deployment): RemoteRelease {
  return {
    remoteProjectId: deployment.projectId, remoteDeploymentId: deployment.deploymentId, status: statusOf(deployment.status),
  };
}

function fileContents(file: string) {
  return Readable.from((async function* () { yield* createReadStream(file); })());
}

async function withAccessUrl(makers: Makers, deployment: Deployment): Promise<RemoteRelease> {
  const result = simpleRelease(deployment);
  if (result.status !== "SUCCESS") return result;
  let ready: Deployment;
  try {
    ready = await makers.deployments.wait({
      projectId: deployment.projectId, deploymentId: deployment.deploymentId, timeout: 10, pollInterval: 1,
    });
  } catch {
    // A provider-side failure to mint an access URL identifies no new deployment state.
    return result;
  }
  if (ready.deploymentId !== deployment.deploymentId || ready.projectId !== deployment.projectId
    || ready.env !== deployment.env || ready.status !== "Success") return result;
  const url = remoteHttps(ready.previewUrl, (host) => {
    try { return hostname(host) === host; } catch { return false; }
  });
  if (!url) return result;
  if (url.search) {
    if (allowedTemporaryHost(url.hostname) && url.searchParams.has("eo_token") && url.searchParams.has("eo_time")
      && [...url.searchParams.keys()].every((key) => key === "eo_token" || key === "eo_time")) {
      return { ...result, verificationUrl: url.href };
    }
    return result;
  }
  return deployment.env === "Preview"
    ? (allowedTemporaryHost(url.hostname) ? { ...result, previewUrl: url.origin, url: url.origin } : result)
    : { ...result, url: url.origin };
}

async function archiveSite(directory: string, output: string, routing: DeployInput["routing"]) {
  await prepare404(directory, routing);
  if (routing === "SPA") {
    await writeFile(join(directory, "edgeone.json"), JSON.stringify({
      rewrites: [{ source: "/*", destination: "/index.html" }],
    }), { flag: "wx" });
  }
  const archive = new JSZip();
  async function append(path: string, prefix: string) {
    for (const item of await readdir(path, { withFileTypes: true })) {
      const file = join(path, item.name);
      const relative = prefix + item.name;
      if (item.isDirectory()) await append(file, relative + "/");
      else archive.file(relative, fileContents(file), { createFolders: false });
    }
  }
  await append(directory, "");
  await pipeline(archive.generateNodeStream({ type: "nodebuffer", streamFiles: true, compression: "DEFLATE" }),
    createWriteStream(output, { mode: 0o600 }));
}

function normalizeDomain(domain: CustomDomain): RemoteDomain | undefined {
  if (!domain.domain) return undefined;
  const host = hostname(domain.domain);
  const status = domain.status === "Pass" ? "ACTIVE" : domain.status === "Failed" ? "FAILED" : "PENDING";
  const dns: NonNullable<RemoteDomain["dns"]> = [];
  if (domain.cname) dns.push({ name: host, type: "CNAME", value: domain.cname });
  const validation = domain.ownershipVerification?.dnsVerification;
  if (validation?.subdomain && validation.recordValue && validation.recordType?.toUpperCase() === "TXT") {
    dns.push({ name: validation.subdomain, type: "TXT", value: validation.recordValue });
  }
  return { id: host, hostname: host, status, ...(dns.length ? { dns } : {}) };
}

async function byDomain(makers: Makers, projectId: string, domain: string) {
  const host = hostname(domain);
  const domains = await sdk(() => makers.domains.list({ projectId, domain: host }));
  const actual = domains.find((item) => item.domain === host);
  return actual ? normalizeDomain(actual) : undefined;
}

export const edgeone: HostingProvider = {
  id: "tencent-edgeone",
  capabilities: { production: true, preview: true, history: true, import: true, domains: true, nativeRollback: false, deleteProject: true },

  async test(credentials) {
    const makers = client(credentials);
    await sdk(() => makers.projects.list({ pageSize: 1 }));
    return { readable: true };
  },

  async listProjects(credentials) {
    const makers = client(credentials);
    return sdk(async () => {
      const uploads = new Set<string>();
      for await (const item of makers.projects.listAll({ provider: "Upload" })) uploads.add(item.projectId);
      const projects = [];
      for await (const item of makers.projects.listAll()) {
        projects.push({ id: item.projectId, name: item.name, source: uploads.has(item.projectId) ? "STATIC" as const : "EXTERNAL" as const });
      }
      return projects;
    });
  },

  async deploy(input) {
    const makers = client(input.credentials);
    const name = projectName(input.name);
    let projectId = input.remoteProjectId;
    if (projectId) await uploadProject(makers, projectId, name);
    else {
      if (input.mode === "PREVIEW") throw new ProviderError("INPUT_REJECTED", "Deploy to production before creating an EdgeOne preview.");
      const matches = await sdk(() => makers.projects.list({ name, pageSize: 10 }));
      if (matches.items.some((item) => item.name === name)) {
        throw new ProviderError("CONFLICT", "That EdgeOne project name is already in use.");
      }
    }
    if (input.mode === "PREVIEW" && projectId) {
      const confirmedId = projectId;
      const exists = await sdk(async () => {
        for await (const item of makers.deployments.listAll({ projectId: confirmedId, status: ["Success"] })) {
          if (item.env === "Production") return true;
        }
        return false;
      });
      if (!exists) throw new ProviderError("INPUT_REJECTED", "Deploy to production before creating an EdgeOne preview.");
    }

    return withStaging(async (root) => {
      const staged = join(root, "public");
      await stageStaticSite(input.directory, staged);
      const archive = join(root, "site.zip");
      await archiveSite(staged, archive, input.routing);
      if (!projectId) {
        await input.beforeRemoteWrite?.();
        const created = await sdk(() => makers.projects.create({ name, area: input.credentials.area }), true);
        projectId = created.projectId;
        if (!projectId) throw new ProviderError("UNKNOWN_RESULT", "EdgeOne did not confirm the new project.");
      }
      const confirmedId = projectId;
      await input.checkpoint?.({ remoteProjectId: confirmedId });
      await input.beforeRemoteWrite?.();
      const deployment = await sdk(() => makers.deployments.deploy({
        projectId: confirmedId, artifact: { archive }, env: env(input), wait: false,
      }), true);
      if (!deployment.deploymentId || deployment.projectId !== confirmedId || deployment.env !== env(input)) {
        throw new ProviderError("UNKNOWN_RESULT", "EdgeOne did not confirm the remote deployment identity.");
      }
      try {
        await input.checkpoint?.({ remoteProjectId: confirmedId, remoteDeploymentId: deployment.deploymentId });
      } catch {
        return { ...simpleRelease(deployment), status: "UNKNOWN" };
      }
      return { ...simpleRelease(deployment), status: "PENDING" };
    });
  },

  async reconcile(input) {
    const { remoteProjectId, remoteDeploymentId } = input;
    if (!remoteProjectId || !remoteDeploymentId) return null;
    const makers = client(input.credentials);
    let deployment: Deployment;
    try {
      deployment = await sdk(() => makers.deployments.get({
        projectId: remoteSegment(remoteProjectId), deploymentId: remoteSegment(remoteDeploymentId),
      }));
    } catch (error) {
      if (error instanceof ProviderError && error.code === "NOT_FOUND") return null;
      throw error;
    }
    if (deployment.projectId !== remoteProjectId || deployment.deploymentId !== remoteDeploymentId
      || deployment.env !== env(input)) return null;
    return withAccessUrl(makers, deployment);
  },

  async listDeployments(credentials, remoteProjectId) {
    const makers = client(credentials);
    return sdk(async () => {
      const history = [];
      for await (const item of makers.deployments.listAll({ projectId: remoteSegment(remoteProjectId) })) {
        if (item.projectId === remoteProjectId) history.push(simpleRelease(item));
      }
      return history;
    });
  },

  async deleteProject(credentials, remoteProjectId, name) {
    const makers = client(credentials);
    const project = await uploadProject(makers, remoteProjectId, name);
    await sdk(() => makers.projects.delete({ projectId: project.projectId }), true);
  },

  async listDomains(credentials, remoteProjectId) {
    const makers = client(credentials);
    const domains = await sdk(() => makers.domains.list({ projectId: remoteSegment(remoteProjectId) }));
    return domains.map(normalizeDomain).filter((domain): domain is RemoteDomain => !!domain);
  },

  async bindDomain(credentials, remoteProjectId, destination, options) {
    const makers = client(credentials);
    await uploadProject(makers, remoteProjectId, options?.name);
    const host = hostname(destination);
    const existing = await byDomain(makers, remoteProjectId, host);
    if (existing) return existing;
    const created = await sdk(() => makers.domains.create({ projectId: remoteProjectId, domain: host }), true);
    if (created.domain !== host) throw new ProviderError("UNKNOWN_RESULT", "EdgeOne did not confirm the domain attachment.");
    return { id: host, hostname: host, status: "PENDING" };
  },

  async removeDomain(credentials, remoteProjectId, domain, name) {
    const makers = client(credentials);
    await uploadProject(makers, remoteProjectId, name);
    const actual = await byDomain(makers, remoteProjectId, domain.hostname);
    if (!actual || actual.id !== domain.id) throw new ProviderError("NOT_FOUND", "The EdgeOne project does not have that domain.");
    await sdk(() => makers.domains.delete({ projectId: remoteProjectId, domains: [actual.hostname] }), true);
  },

  async verifyDomain(credentials, remoteProjectId, domain) {
    const actual = await byDomain(client(credentials), remoteSegment(remoteProjectId), domain.hostname);
    if (!actual || actual.id !== domain.id) throw new ProviderError("NOT_FOUND", "The EdgeOne project does not have that domain.");
    return actual;
  },
};
