export const runtime = "nodejs";

const apiOrigin = (process.env.API_ORIGIN ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const requestHeaders = ["cookie", "origin", "content-type", "content-length", "x-workspace-id", "x-backup-passphrase"];
const responseHeaders = ["content-type", "content-length", "content-disposition", "cache-control", "x-content-type-options", "x-request-id"];

function selectHeaders(source: Headers, names: string[]) {
  const headers = new Headers();
  for (const name of names) {
    const value = source.get(name);
    if (value !== null) headers.set(name, value);
  }
  return headers;
}

export async function POST(request: Request, { params }: { params: Promise<{ kind: string; action: string }> }) {
  const { kind, action } = await params;
  if (!["accounts", "projects"].includes(kind) || !["export", "import"].includes(action)) {
    return Response.json({ message: "备份接口不存在" }, { status: 404 });
  }

  const body = request.body;
  if (!body) return Response.json({ message: "缺少备份请求内容" }, { status: 400 });

  // Stream the binary payload through the same-origin web server without buffering it in the rewrite proxy.
  const options: RequestInit & { duplex: "half" } = {
    method: "POST", headers: selectHeaders(request.headers, requestHeaders), body, duplex: "half",
    cache: "no-store", redirect: "error", signal: request.signal,
  };
  try {
    const upstream = await fetch(apiOrigin + "/api/v1/workspace-backups/" + kind + "/" + action, options);
    return new Response(upstream.body, { status: upstream.status, headers: selectHeaders(upstream.headers, responseHeaders) });
  } catch {
    return Response.json({ message: "无法连接备份服务，请稍后重试" }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}
