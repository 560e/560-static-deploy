import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { ProviderError, type Credentials } from "./index.ts";

interface CloudflareEnvelope<T> {
  success?: boolean;
  result: T;
  errors?: { code?: number }[];
  result_info?: { total_pages?: number };
}

function cloudflareError(status: number, codes: number[], method: string): ProviderError {
  if (status === 401 || status === 403 || codes.includes(10000)) {
    return new ProviderError("AUTHORIZATION", "Cloudflare rejected the account or token permissions.");
  }
  if (status === 404) return new ProviderError("NOT_FOUND", "Cloudflare could not find the resource.");
  if (status === 409) return new ProviderError("CONFLICT", "Cloudflare reported a conflicting resource.");
  if (status === 429) return new ProviderError("RATE_LIMITED", "Cloudflare rate limited the request.");
  if (status >= 400 && status < 500 && status !== 408) {
    return new ProviderError("INPUT_REJECTED", "Cloudflare rejected the request.");
  }
  return transportError(method);
}

function transportError(method: string): ProviderError {
  if (method === "GET") return new ProviderError("UNAVAILABLE", "Cloudflare could not be reached or verified.");
  return new ProviderError("UNKNOWN_RESULT", "Cloudflare write outcome requires reconciliation.");
}

export function cloudflare(credentials: Credentials) {
  const { accountId, token } = credentials;
  if (!accountId || !/^[a-f0-9]{32}$/i.test(accountId) || !token.trim() || /[\r\n]/.test(token)) {
    throw new ProviderError("CONFIGURATION", "Configure a Cloudflare account ID and API token.");
  }
  async function request<T>(path: string, init?: RequestInit): Promise<CloudflareEnvelope<T>> {
    const url = new URL("https://api.cloudflare.com/client/v4");
    const pathname = path.split("?")[0];
    url.pathname += pathname.startsWith("/zones/") ? pathname : `/accounts/${accountId}${pathname}`;
    if (path.includes("?")) url.search = path.slice(path.indexOf("?"));
    const method = init?.method ?? "GET";
    let response: Response;
    try {
      response = await fetch(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      });
    } catch {
      throw transportError(method);
    }
    let data: CloudflareEnvelope<T> | undefined;
    try { data = await response.json() as CloudflareEnvelope<T>; } catch { /* Classify by HTTP status. */ }
    if (!response.ok || data?.success !== true) {
      throw cloudflareError(response.status, (data?.errors ?? []).map((error) => error.code ?? 0), method);
    }
    return data;
  }
  const call = async <T>(path: string, init?: RequestInit) => (await request<T>(path, init)).result;
  return Object.assign(call, {
    async paged<T>(path: string, pageSize = 50): Promise<T[]> {
      const items: T[] = [];
      const separator = path.includes("?") ? "&" : "?";
      for (let page = 1; ; page++) {
        const response = await request<T[]>(`${path}${separator}page=${page}&per_page=${pageSize}`);
        if (!Array.isArray(response.result)) throw transportError("GET");
        items.push(...response.result);
        if (!response.result_info?.total_pages || page >= response.result_info.total_pages) return items;
      }
    },
  });
}

export type Cloudflare = ReturnType<typeof cloudflare>;

export async function rollbackWrite<T>(api: Cloudflare, path: string, body?: string): Promise<T> {
  try {
    return await api<T>(path, { method: "POST", body });
  } catch (error) {
    if (error instanceof ProviderError && error.code === "NOT_FOUND") {
      throw new ProviderError("INPUT_REJECTED", "Cloudflare rejected the selected rollback target.");
    }
    throw error;
  }
}

export async function nullOnMissing<T>(result: Promise<T>): Promise<T | null> {
  try {
    return await result;
  } catch (error) {
    if (error instanceof ProviderError && error.code === "NOT_FOUND") return null;
    throw error;
  }
}

export function markerHash(marker: string): string {
  return createHash("sha256").update(marker).digest("hex");
}

interface WranglerRecord {
  type?: unknown;
  version?: unknown;
  worker_name?: unknown;
  worker_tag?: unknown;
  version_id?: unknown;
  pages_project?: unknown;
  deployment_id?: unknown;
}

export async function runWrangler(
  entry: string, cwd: string, args: string[], credentials: Credentials, expectedWorkerTag?: string,
): Promise<WranglerRecord[]> {
  const output = join(cwd, "wrangler-output.ndjson");
  const environment = Object.fromEntries(Object.entries({
    SystemRoot: process.env.SystemRoot,
    SystemDrive: process.env.SystemDrive,
    WINDIR: process.env.WINDIR,
    CLOUDFLARE_API_TOKEN: credentials.token,
    CLOUDFLARE_ACCOUNT_ID: credentials.accountId,
    CI: "true",
    HOME: cwd,
    USERPROFILE: cwd,
    APPDATA: cwd,
    LOCALAPPDATA: cwd,
    XDG_CONFIG_HOME: cwd,
    XDG_CACHE_HOME: cwd,
    TMPDIR: cwd,
    TEMP: cwd,
    TMP: cwd,
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_LOG_PATH: join(cwd, "wrangler-log"),
    WRANGLER_OUTPUT_FILE_PATH: output,
    WRANGLER_CI_MATCH_TAG: expectedWorkerTag,
  }).filter(([, value]) => value !== undefined));

  await new Promise<void>((resolve, reject) => {
    // Invoke the pinned CLI directly so a timeout stops the process that issues Cloudflare requests.
    const child = spawn(process.execPath, [entry, ...args], {
      cwd, env: environment, shell: false, windowsHide: true, stdio: "ignore",
    });
    const timeout = setTimeout(() => child.kill("SIGKILL"), 8 * 60_000);
    child.once("error", () => {
      clearTimeout(timeout);
      reject(new ProviderError("UNAVAILABLE", "Wrangler could not be started."));
    });
    child.once("close", () => {
      clearTimeout(timeout);
      resolve();
    });
  });
  try {
    const info = await lstat(output);
    if (!info.isFile() || info.size > 1_000_000) return [];
    const lines = (await readFile(output, "utf8")).split("\n").filter(Boolean);
    return lines.map((line) => JSON.parse(line) as WranglerRecord).filter((record) => record?.version === 1);
  } catch {
    return [];
  }
}
