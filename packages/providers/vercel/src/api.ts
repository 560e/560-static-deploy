import { ProviderError, type Credentials } from "@560/provider-sdk";

type RequestOptions = { method?: string; query?: Record<string, string>; json?: unknown; file?: { bytes: Uint8Array; digest: string }; write?: boolean };

export function client(credentials: Credentials) {
  const { token, accountId: teamId } = credentials;
  if (!token.trim() || !teamId || !/^team_[A-Za-z0-9]{6,64}$/.test(teamId)) {
    throw new ProviderError("CONFIGURATION", "Configure a Vercel access token and Team ID.");
  }
  return async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const url = new URL(`https://api.vercel.com${path}`);
    url.search = new URLSearchParams({ ...options.query, teamId }).toString();
    const headers = new Headers({ Accept: "application/json", Authorization: `Bearer ${token}` });
    let body: RequestInit["body"];
    if (options.file) {
      headers.set("Content-Type", "application/octet-stream");
      headers.set("x-vercel-digest", options.file.digest);
      body = new Uint8Array(options.file.bytes);
    } else if (options.json !== undefined) {
      headers.set("Content-Type", "application/json");
      body = JSON.stringify(options.json);
    }
    let response: Response;
    try {
      response = await fetch(url, { method: options.method ?? "GET", headers, body, redirect: "error", signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new ProviderError(options.write ? "UNKNOWN_RESULT" : "UNAVAILABLE", "Vercel could not be reached or the response could not be confirmed.");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 401 || response.status === 403) throw new ProviderError("AUTHORIZATION", "Vercel rejected the token or team permissions.");
      if (response.status === 404) throw new ProviderError("NOT_FOUND", "Vercel could not find the resource.");
      if (response.status === 409) throw new ProviderError("CONFLICT", "A Vercel resource conflicts with this request.");
      if (response.status === 429 && !options.write) throw new ProviderError("RATE_LIMITED", "Vercel rate limited the request.");
      if ([400, 413, 422].includes(response.status)) throw new ProviderError("INPUT_REJECTED", "Vercel rejected the request or an asset exceeded its limits.");
      throw new ProviderError(options.write ? "UNKNOWN_RESULT" : "UNAVAILABLE", "Vercel could not confirm the request outcome.");
    }
    if (options.file || options.method === "DELETE") {
      await response.body?.cancel().catch(() => undefined);
      return undefined as T;
    }
    try { return await response.json() as T; }
    catch { throw new ProviderError(options.write ? "UNKNOWN_RESULT" : "UNAVAILABLE", "Vercel returned an unreadable response."); }
  };
}

export type VercelApi = ReturnType<typeof client>;

export async function optional<T>(request: Promise<T>): Promise<T | undefined> {
  try { return await request; }
  catch (error) {
    if (error instanceof ProviderError && error.code === "NOT_FOUND") return undefined;
    throw error;
  }
}
