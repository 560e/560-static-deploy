"use client";

import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";
import type { Project, Version } from "./models";

const apiPath = "/api/v1";

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : "请求失败，请重试。";
}

async function checked(response: Response) {
  if (response.ok) return response;
  let message: unknown;
  let code: string | undefined;
  try {
    const result = await response.json();
    message = result?.message ?? result?.error?.message ?? result?.error;
    if (typeof result?.code === "string") code = result.code;
  } catch {
    message = undefined;
  }
  if (Array.isArray(message)) message = message.join("；");
  throw new ApiError(
    typeof message === "string" && message ? message : response.status === 401 ? "请先登录。" :
      response.status === 403 ? "当前账号没有此操作权限。" : "请求失败（" + response.status + "）",
    response.status, code
  );
}

function scopedHeaders(workspace?: string, values?: HeadersInit) {
  const headers = new Headers(values);
  if (workspace) headers.set("X-Workspace-Id", workspace);
  return headers;
}

export async function fetchProjectHomeImage(workspace: string, project: string, signal: AbortSignal) {
  const response = await fetch(apiPath + "/projects/" + encodeURIComponent(project) + "/home-image", {
    headers: scopedHeaders(workspace), credentials: "same-origin", cache: "no-store", signal,
  });
  return response.ok && /^image\/(?:png|jpeg|gif|webp|avif)$/i.test(response.headers.get("content-type") ?? "") ? response.blob() : null;
}

export async function exportWorkspaceBackup(workspace: string, kind: "accounts" | "projects", passphrase: string, projectId?: string) {
  const response = await checked(await fetch("/workspace-transfer/" + kind + "/export", {
    method: "POST", headers: scopedHeaders(workspace, { "Content-Type": "application/json" }),
    body: JSON.stringify({ passphrase, projectId }), credentials: "same-origin", cache: "no-store",
  }));
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  const disposition = response.headers.get("Content-Disposition") ?? "";
  link.download = disposition.match(/filename="?([a-z0-9-]+\.560backup)"?/i)?.[1] ?? ("560-" + kind + ".560backup");
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function importWorkspaceBackup(workspace: string, kind: "accounts" | "projects", passphrase: string, file: File) {
  const response = await checked(await fetch("/workspace-transfer/" + kind + "/import", {
    method: "POST", headers: scopedHeaders(workspace, {
      "Content-Type": "application/octet-stream", "X-Backup-Passphrase": encodeURIComponent(passphrase),
    }),
    body: file, credentials: "same-origin", cache: "no-store",
  }));
  return await response.json() as { added: number; matched: number };
}

export async function api<T>(path: string, workspace?: string, request?: {
  method?: string; body?: unknown; headers?: HeadersInit; signal?: AbortSignal;
}): Promise<T> {
  const headers = scopedHeaders(workspace, request?.headers);
  const value = request?.body;
  const body = value instanceof Blob ? value : value === undefined ? undefined : JSON.stringify(value);
  if (body !== undefined) headers.set("Content-Type", body instanceof Blob ? "application/octet-stream" : "application/json");
  const response = await checked(await fetch(apiPath + path, {
    method: request?.method ?? (body === undefined ? "GET" : "POST"),
    credentials: "same-origin", cache: "no-store", headers,
    body, signal: request?.signal
  }));
  const result = await response.text();
  return result ? JSON.parse(result) as T : undefined as T;
}

export async function items<T>(path: string, workspace: string, signal?: AbortSignal) {
  const result = await api<{ items: T[]; nextCursor?: string | null }>(path, workspace, { signal });
  const values = [...result.items];
  const seen = new Set<string>();
  let cursor = result.nextCursor;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const next = await api<{ items: T[]; nextCursor?: string | null }>(
      path + (path.includes("?") ? "&" : "?") + "cursor=" + encodeURIComponent(cursor) + "&limit=100",
      workspace, { signal }
    );
    values.push(...next.items);
    cursor = next.nextCursor;
  }
  return values;
}

export function useResource<T>(key: readonly string[], load: (signal: AbortSignal) => Promise<T>) {
  const { data, error, isFetching, refetch } = useQuery({ queryKey: key, queryFn: ({ signal }) => load(signal) });
  const reload = useCallback(() => { void refetch({ cancelRefetch: false }); }, [refetch]);
  return {
    data,
    error: error ? errorText(error) : undefined,
    loading: isFetching,
    reload,
  };
}

export type UploadCheckpoint = { session?: { id: string; uploadUrl: string }; transferred?: boolean };
export async function uploadAsset(workspace: string, file: File, checkpoint: UploadCheckpoint = {}) {
  const upload = checkpoint.session ??= await api<{ id: string; uploadUrl: string }>("/uploads", workspace, { body: { filename: file.name, size: file.size } });
  const destination = new URL(upload.uploadUrl, window.location.origin);
  const local = destination.origin === window.location.origin;
  if (!local && destination.protocol !== "https:") throw new Error("上传地址需要使用 HTTPS。");
  const headers = scopedHeaders(local ? workspace : undefined, { "Content-Type": "application/octet-stream" });
  if (!checkpoint.transferred) {
    await checked(await fetch(destination, { method: "PUT", body: file, headers, credentials: local ? "same-origin" : "omit" }));
    checkpoint.transferred = true;
  }
  return api<{ id: string }>("/uploads/" + encodeURIComponent(upload.id) + "/complete", workspace, { method: "POST" });
}

export async function createVersion(workspace: string, project: Project, artifactId: string, message: string) {
  return api<Version>("/projects/" + encodeURIComponent(project.id) + "/versions", workspace, {
    body: { artifactId, message: message.trim() || undefined, routing: project.routing }
  });
}

export async function downloadVersion(workspace: string, version: Version) {
  const response = await checked(await fetch(apiPath + "/versions/" + encodeURIComponent(version.id) + "/download", {
    credentials: "same-origin", headers: scopedHeaders(workspace), cache: "no-store"
  }));
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const utf8 = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  let filename = disposition.match(/filename="?([^";]+)"?/i)?.[1] ?? version.filename ?? version.artifact?.filename ?? version.artifact?.originalName;
  if (utf8) {
    try { filename = decodeURIComponent(utf8); }
    catch { /* Fall back to the ASCII filename. */ }
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = filename ?? "version-" + version.number;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function packDirectory(files: File[]) {
  const relative = files.map(file => file.webkitRelativePath.split("/").slice(1).join("/"));
  if (!relative.includes("index.html")) throw new Error("上传目录根路径需要包含 index.html。");
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  files.forEach((file, index) => zip.file(relative[index], file));
  const archive = await zip.generateAsync({ type: "blob", compression: "DEFLATE", compressionOptions: { level: 3 } });
  return new File([archive], (files[0].webkitRelativePath.split("/")[0] || "site") + ".zip", { type: "application/zip" });
}

export function useDeploymentUpdates(workspace: string, reload: () => void, active = true, deploymentId?: string) {
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const interval = window.setInterval(reload, 5000);
    async function stream(id: string) {
      let lastId = "";
      let lastSnapshot = "";
      while (!controller.signal.aborted) {
        try {
          const response = await checked(await fetch(apiPath + "/deployments/" + encodeURIComponent(id) + "/events", {
            credentials: "same-origin", cache: "no-store", signal: controller.signal,
            headers: scopedHeaders(workspace, { Accept: "text/event-stream", ...(lastId ? { "Last-Event-ID": lastId } : {}) })
          }));
          if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) break;
          const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
          let buffer = "";
          while (!controller.signal.aborted) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += value;
            let end = buffer.search(/\r?\n\r?\n/);
            let changed = false;
            while (end !== -1) {
              const frame = buffer.slice(0, end);
              buffer = buffer.slice(end).replace(/^\r?\n\r?\n/, "");
              const eventId = frame.match(/^id:\s*([^\r\n]+)/m)?.[1];
              const snapshot = /^event:\s*deployment\s*$/m.test(frame) ? frame.match(/^data:\s*(.*)$/m)?.[1] : undefined;
              if (eventId && eventId !== lastId) { lastId = eventId; changed = true; }
              if (snapshot && snapshot !== lastSnapshot) { lastSnapshot = snapshot; changed = true; }
              end = buffer.search(/\r?\n\r?\n/);
            }
            if (changed) reload();
          }
        } catch (error) {
          if (controller.signal.aborted || (error instanceof ApiError && [401, 403, 404].includes(error.status))) break;
        }
        if (!controller.signal.aborted) await new Promise(resolve => window.setTimeout(resolve, 3000));
      }
    }
    if (deploymentId) void stream(deploymentId);
    return () => { controller.abort(); window.clearInterval(interval); };
  }, [workspace, reload, active, deploymentId]);
}
