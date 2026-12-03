export type Routing = 'STATIC' | 'SPA';
export type DeployMode = 'PRODUCTION' | 'PREVIEW';
export type IdRecord = { id: string; [key: string]: unknown };
export type List<T = IdRecord> = { items: T[]; nextCursor?: string | null };
export type ProjectInput = { name: string; slug: string; description?: string; routing?: Routing };
export type Deployment = IdRecord & { status: string; url?: string | null; targetId?: string; finishedAt?: string | null };
export type Batch = IdRecord & { status: string; deployments: Deployment[] };
export type Page = { cursor?: string; limit?: number };
type Session = { user: IdRecord; workspaces: IdRecord[] };

type ClientOptions = {
  origin: string;
  token: string;
  workspaceId: string;
  fetch?: typeof fetch;
};

type Upload = { id: string; uploadUrl: string; headers?: Record<string, string>; uploadHeaders?: Record<string, string> };

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId?: string;

  constructor(status: number, code: string, message: string, requestId?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

export function apiOrigin(value: string) {
  const url = new URL(value);
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('The API origin must be an HTTPS origin or a loopback HTTP origin.');
  }
  return url.origin;
}

function segment(value: string) {
  if (!/^[A-Za-z0-9_-]{1,255}$/.test(value)) throw new Error('Invalid resource ID.');
  return value;
}

function pageQuery(options: Page = {}) {
  const query = new URLSearchParams();
  if (options.cursor !== undefined) query.set('cursor', options.cursor);
  if (options.limit !== undefined) query.set('limit', String(options.limit));
  return query.size ? '?' + query : '';
}

export function errorDetails(error: unknown) {
  if (error instanceof ApiError) {
    return { code: error.code, message: error.message, requestId: error.requestId, status: error.status };
  }
  return { code: 'CLIENT_ERROR', message: error instanceof Error ? error.message : 'Unexpected client error.' };
}

export class DeployClient {
  readonly origin: string;
  readonly #token: string;
  readonly #workspace: string;
  readonly #fetch: typeof fetch;

  constructor(options: ClientOptions) {
    this.origin = apiOrigin(options.origin);
    if (!options.token || /\s/.test(options.token)) throw new Error('A valid Scope Token is required.');
    this.#token = options.token;
    this.#workspace = segment(options.workspaceId);
    this.#fetch = options.fetch ?? fetch;
  }

  async #request<T>(path: string, options: { method?: string; body?: unknown; key?: string } = {}): Promise<T> {
    const headers = new Headers({
      accept: 'application/json',
      authorization: `Bearer ${this.#token}`,
      'x-workspace-id': this.#workspace,
    });
    if (options.body !== undefined) headers.set('content-type', 'application/json');
    if (options.key !== undefined) headers.set('idempotency-key', options.key);
    let response: Response;
    try {
      response = await this.#fetch(`${this.origin}/api/v1${path}`, {
        method: options.method ?? 'GET',
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new ApiError(0, 'API_UNREACHABLE', 'The API could not be reached. Check the origin and connection.');
    }

    if (response.status === 204) return undefined as T;
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const redact = (value: unknown) => typeof value === 'string'
        ? value.replaceAll(this.#token, '[redacted]').replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 500)
        : undefined;
      throw new ApiError(response.status, redact(payload?.code) || 'API_ERROR',
        redact(payload?.message) || `API request failed with HTTP ${response.status}.`,
        redact(payload?.requestId ?? response.headers.get('x-request-id')));
    }
    if (payload === null) throw new ApiError(response.status, 'INVALID_RESPONSE', 'The API returned invalid JSON.');
    return payload as T;
  }

  whoAmI() { return this.#request<Session>('/auth/session'); }
  listProjects(page?: Page) { return this.#request<List>('/projects' + pageQuery(page)); }
  createProject(input: ProjectInput) { return this.#request<IdRecord>('/projects', { method: 'POST', body: input }); }
  getProject(id: string) { return this.#request<IdRecord>(`/projects/${segment(id)}`); }
  listProviders() { return this.#request<List>('/providers'); }
  listAccounts(page?: Page) { return this.#request<List>('/provider-accounts' + pageQuery(page)); }
  recommend(input: { size: number; fileCount: number; region?: string }) {
    return this.#request<List>('/providers/recommend', { method: 'POST', body: input });
  }
  listVersions(project: string, page?: Page) { return this.#request<List>(`/projects/${segment(project)}/versions` + pageQuery(page)); }
  createVersion(project: string, input: { artifactId: string; message?: string; routing?: Routing }) {
    return this.#request<IdRecord>(`/projects/${segment(project)}/versions`, { method: 'POST', body: input });
  }
  listTargets(project: string) { return this.#request<List>(`/projects/${segment(project)}/targets`); }
  createTarget(project: string, input: { accountId: string; name?: string }) {
    return this.#request<IdRecord>(`/projects/${segment(project)}/targets`, { method: 'POST', body: input });
  }
  deploy(project: string, input: { versionId: string; targetIds: string[]; mode?: DeployMode; publicPath?: string }, key: string) {
    return this.#request<Batch>(`/projects/${segment(project)}/deployments`, { method: 'POST', body: input, key });
  }
  getDeployment(id: string) { return this.#request<Deployment>(`/deployments/${segment(id)}`); }
  getLogs(id: string, after?: number) {
    return this.#request<List>(`/deployments/${segment(id)}/logs${after === undefined ? '' : `?after=${encodeURIComponent(after)}`}`);
  }
  rollback(id: string, versionId?: string, key?: string) {
    return this.#request<Batch | Deployment>(`/deployments/${segment(id)}/rollback`, {
      method: 'POST', body: { versionId }, key,
    });
  }

  async upload(filename: string, bytes: Uint8Array<ArrayBuffer>, root?: string) {
    const upload = await this.#request<Upload>('/uploads', {
      method: 'POST', body: { filename, size: bytes.byteLength },
    });
    if (typeof upload.uploadUrl !== 'string' || !upload.uploadUrl) {
      throw new Error('The API returned an invalid upload URL.');
    }
    const url = new URL(upload.uploadUrl, this.origin);
    const sameOrigin = url.origin === this.origin;
    if ((!sameOrigin && url.protocol !== 'https:') || url.username || url.password || url.hash) {
      throw new Error('The API returned an insecure upload URL.');
    }
    const headers = new Headers(upload.uploadHeaders ?? upload.headers);
    for (const name of ['authorization', 'cookie', 'proxy-authorization', 'x-workspace-id']) headers.delete(name);
    if (sameOrigin) {
      if (url.pathname !== `/api/v1/uploads/${segment(upload.id)}/content`) {
        throw new Error('The API returned an unexpected upload path.');
      }
      headers.set('authorization', `Bearer ${this.#token}`);
      headers.set('x-workspace-id', this.#workspace);
    }
    if (!headers.has('content-type')) headers.set('content-type', 'application/octet-stream');
    let response: Response;
    try {
      response = await this.#fetch(url, {
        method: 'PUT', body: bytes, headers, redirect: 'error', signal: AbortSignal.timeout(180_000),
      });
    } catch {
      throw new ApiError(0, 'UPLOAD_UNREACHABLE', 'The upload destination could not be reached.');
    }
    await response.body?.cancel();
    if (!response.ok) throw new ApiError(response.status, 'UPLOAD_FAILED', `Upload failed with HTTP ${response.status}.`);
    return this.#request<IdRecord>(`/uploads/${segment(upload.id)}/complete`, {
      method: 'POST', body: root === undefined ? {} : { root },
    });
  }
}
