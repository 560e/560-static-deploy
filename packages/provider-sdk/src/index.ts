export interface Credentials {
  token: string;
  accountId?: string;
  region?: "china" | "global";
  area?: "mainland" | "overseas" | "global";
}

export type RoutingMode = "STATIC" | "SPA";
export type DeployMode = "PRODUCTION" | "PREVIEW";
export type RemoteStatus = "SUCCESS" | "PENDING" | "FAILED" | "UNKNOWN";

export interface DeployInput {
  credentials: Credentials;
  name: string;
  directory: string;
  routing: RoutingMode;
  mode: DeployMode;
  marker: string;
  remoteProjectId?: string;
  previousDeploymentId?: string;
  previousVersionId?: string;
  remoteDeploymentId?: string;
  remoteVersionId?: string;
  beforeRemoteWrite?: () => Promise<void>;
  checkpoint?: (release: Partial<RemoteRelease>) => Promise<void>;
}

export interface RollbackInput extends DeployInput {
  rollbackRemoteDeploymentId?: string;
  rollbackRemoteVersionId?: string;
}

export interface RemoteRelease {
  remoteProjectId: string;
  remoteDeploymentId?: string;
  remoteVersionId?: string;
  status: RemoteStatus;
  /** Observed environment when a provider assigns a different target. */
  actualMode?: DeployMode;
  url?: string;
  previewUrl?: string;
  /** Provider URL for immediate verification only. It may contain a short-lived signature. */
  verificationUrl?: string;
}

export interface RemoteProject {
  id: string;
  name: string;
  source: "STATIC" | "EXTERNAL" | "UNKNOWN";
  url?: string;
}

export interface ProjectLimit {
  limit: number | null;
  source: "PROVIDER_API" | "PLAN_REFERENCE";
}

export interface RemoteDomain {
  id: string;
  hostname: string;
  status: "PENDING" | "ACTIVE" | "FAILED" | "UNKNOWN";
  dns?: { name: string; type: "A" | "CNAME" | "TXT"; value: string }[];
}

export interface HostingProvider {
  id: string;
  capabilities: {
    production: boolean;
    preview: boolean;
    history: boolean;
    import: boolean;
    domains: boolean;
    nativeRollback: boolean;
    deleteProject?: boolean;
  };
  test(credentials: Credentials): Promise<unknown>;
  listProjects(credentials: Credentials): Promise<RemoteProject[]>;
  projectLimit?(credentials: Credentials): Promise<ProjectLimit | undefined>;
  deploy(input: DeployInput): Promise<RemoteRelease>;
  reconcile(input: RollbackInput): Promise<RemoteRelease | null>;
  rollback?(input: RollbackInput): Promise<RemoteRelease>;
  deleteProject?(credentials: Credentials, remoteProjectId: string, name?: string): Promise<void>;
  listDeployments?(credentials: Credentials, remoteProjectId: string, name?: string): Promise<RemoteRelease[]>;
  listDomains?(credentials: Credentials, remoteProjectId: string, name?: string): Promise<RemoteDomain[]>;
  bindDomain?(credentials: Credentials, remoteProjectId: string, hostname: string,
    options?: { name?: string; zoneId?: string }): Promise<RemoteDomain>;
  removeDomain?(credentials: Credentials, remoteProjectId: string, domain: RemoteDomain, name?: string): Promise<void>;
  verifyDomain?(credentials: Credentials, remoteProjectId: string, domain: RemoteDomain, name?: string): Promise<RemoteDomain>;
}

export type ProviderErrorCode = "CONFIGURATION" | "AUTHORIZATION" | "RATE_LIMITED" | "INPUT_REJECTED"
  | "NOT_FOUND" | "CONFLICT" | "UNAVAILABLE" | "UNKNOWN_RESULT" | "UNSUPPORTED";

export class ProviderError extends Error {
  readonly retryable: boolean;
  readonly unknownResult: boolean;

  constructor(readonly code: ProviderErrorCode, message: string) {
    super(message);
    this.name = "ProviderError";
    this.retryable = code === "UNAVAILABLE" || code === "RATE_LIMITED";
    this.unknownResult = code === "UNKNOWN_RESULT";
  }
}

export function projectName(value: string): string {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value)) {
    throw new ProviderError("INPUT_REJECTED", "Remote project name must be a lowercase DNS label.");
  }
  return value;
}

export function hostname(value: string): string {
  const host = value.toLowerCase();
  if (host.length > 253 || !host.includes(".") || /^[0-9.]+$/.test(host)
    || host.split(".").some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new ProviderError("INPUT_REJECTED", "Domain must be a fully qualified hostname.");
  }
  return host;
}

export function remoteHttps(value: string | undefined, allowsHost: (host: string) => boolean): URL | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password && !url.port
      && !url.hash && url.pathname === "/" && allowsHost(url.hostname)) return url;
  } catch {
    return undefined;
  }
}

export function remoteSegment(value: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)) {
    throw new ProviderError("INPUT_REJECTED", "Remote resource identifier is invalid.");
  }
  return value;
}
