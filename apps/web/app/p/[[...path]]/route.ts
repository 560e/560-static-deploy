export const runtime = "nodejs";

const forwards = ["accept", "sec-fetch-mode", "range", "if-range", "if-none-match"];
const returns = [
  "content-type", "content-length", "content-range", "accept-ranges", "etag", "location", "cache-control",
  "content-security-policy", "cross-origin-resource-policy", "referrer-policy", "x-content-type-options",
  "access-control-allow-origin", "access-control-allow-methods", "access-control-allow-headers", "access-control-max-age",
];

function select(source: Headers, names: string[]) {
  const filtered = new Headers();
  for (const key of names) {
    const value = source.get(key);
    if (value !== null) filtered.set(key, value);
  }
  return filtered;
}

async function read(request: Request) {
  const destination = new URL(process.env.API_ORIGIN ?? "http://127.0.0.1:4000");
  const incoming = new URL(request.url);
  destination.pathname = incoming.pathname;
  destination.search = incoming.search;
  try {
    const response = await fetch(destination, {
      method: request.method, headers: select(request.headers, forwards), cache: "no-store", redirect: "manual",
      signal: request.signal,
    });
    return new Response(response.body, { status: response.status, headers: select(response.headers, returns) });
  } catch {
    return new Response("发布入口暂时不可用", { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}

export { read as GET, read as HEAD, read as OPTIONS };
