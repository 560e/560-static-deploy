"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api, errorText, useResource } from "../lib/api";
import { canWrite, formatDate, type Project, type Workspace } from "../lib/models";
import { Field, Loading, Problem, SectionHead } from "./ui";

export type CloudBaseUrls = { previewUrl: string; productionUrl: string };

type CloudBaseEnvironment = "PREVIEW" | "PRODUCTION";
type CheckStatus = "REACHABLE" | "AUTH_REQUIRED" | "HTTP_ERROR" | "UNREACHABLE";
type Endpoint = { url: string | null; status: CheckStatus | null; httpStatus: number | null; checkedAt: string | null };
type Backend = { provider: "cloudbase"; preview: Endpoint; production: Endpoint };

const environments = [
  { name: "预览环境", code: "PREVIEW", field: "previewUrl", key: "preview", label: "预览 API 地址", placeholder: "https://preview.example.com/health" },
  { name: "正式环境", code: "PRODUCTION", field: "productionUrl", key: "production", label: "正式 API 地址", placeholder: "https://api.example.com/health" },
] as const;

const checkLabels: Record<CheckStatus, { text: string; tone: string }> = {
  REACHABLE: { text: "已连通", tone: "success" },
  AUTH_REQUIRED: { text: "已到达，需认证", tone: "warning" },
  HTTP_ERROR: { text: "收到 HTTP 错误", tone: "danger" },
  UNREACHABLE: { text: "未能连通", tone: "danger" },
};

export function cloudBaseBody(urls: CloudBaseUrls) {
  return { previewUrl: urls.previewUrl.trim() || null, productionUrl: urls.productionUrl.trim() || null };
}

function EndpointField({ environment, value, onChange, readOnly }: {
  environment: typeof environments[number];
  value: string;
  onChange(value: string): void;
  readOnly?: boolean;
}) {
  return <Field label={environment.label}>
    <input type="url" maxLength={2048} pattern="https://.+" title="请输入公网 HTTPS 地址" autoComplete="off" spellCheck={false}
      placeholder={environment.placeholder} value={value} onChange={event => onChange(event.target.value)} readOnly={readOnly} />
  </Field>;
}

export function CloudBaseEndpointFields({ urls, onChange }: {
  urls: CloudBaseUrls;
  onChange(urls: CloudBaseUrls): void;
}) {
  return <div className="form-columns">
    {environments.map(environment => <EndpointField key={environment.key} environment={environment} value={urls[environment.field]}
      onChange={value => onChange({ ...urls, [environment.field]: value })} />)}
  </div>;
}

function EndpointResult({ endpoint, dirty, checking }: { endpoint: Endpoint; dirty: boolean; checking: boolean }) {
  const label = endpoint.status && checkLabels[endpoint.status];
  return <div className="inline-actions" role="status">
    {checking ? <Loading label="正在测试" /> : dirty ? <small className="muted">保存地址后可测试</small> :
      <>
        <span className={"status " + (label?.tone ?? "neutral")}><i />{label?.text ?? (endpoint.url ? "未测试" : "未配置")}</span>
        {endpoint.httpStatus !== null && <small>HTTP {endpoint.httpStatus}</small>}
        {endpoint.checkedAt && <small className="muted">测试于 {formatDate(endpoint.checkedAt)}</small>}
      </>}
  </div>;
}

export function ProjectBackendPanel({ workspace, project }: { workspace: Workspace; project: Project }) {
  const queryClient = useQueryClient();
  const key = ["project-backend", workspace.id, project.id];
  const path = "/projects/" + encodeURIComponent(project.id) + "/backend";
  const backend = useResource(key, signal => api<Backend>(path, workspace.id, { signal }));
  const [draft, setDraft] = useState<Partial<CloudBaseUrls>>({});
  const [busy, setBusy] = useState<"save" | CloudBaseEnvironment>();
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const writable = canWrite(workspace) && !project.archivedAt;
  const data = backend.data;
  const values = { previewUrl: draft.previewUrl ?? data?.preview.url ?? "", productionUrl: draft.productionUrl ?? data?.production.url ?? "" };
  const body = cloudBaseBody(values);
  const patch: Partial<typeof body> = {};
  if (data) {
    for (const { field, key: endpoint } of environments) {
      if (draft[field] !== undefined && body[field] !== data[endpoint].url) patch[field] = body[field];
    }
  }
  const dirty = Object.keys(patch).length > 0;

  async function mutate(operation: "save" | CloudBaseEnvironment) {
    setBusy(operation);
    setNotice("");
    setProblem("");
    try {
      const updated = operation === "save"
        ? await api<Backend>(path, workspace.id, { method: "PATCH", body: patch })
        : await api<Backend>(path + "/check", workspace.id, { body: { environment: operation } });
      await queryClient.cancelQueries({ queryKey: key, exact: true });
      queryClient.setQueryData(key, updated);
      if (operation === "save") {
        setDraft({});
        setNotice("后端设置已保存");
      }
    } catch (error) { setProblem(errorText(error)); }
    finally { setBusy(undefined); }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (writable && dirty && !busy) void mutate("save");
  }

  return <section className="panel form-panel" aria-label="外部后端配置">
    <SectionHead title="腾讯云 CloudBase" description="填写 CloudBase HTTP 访问服务或自定义域名的公网 HTTPS 地址。可使用支持 HEAD 的健康检查路径。" />
    <Problem message={backend.error} retry={backend.reload} />
    {!data && backend.loading && <Loading label="正在读取后端配置" />}
    {data && <form className="stack" onSubmit={submit} aria-busy={Boolean(busy)}>
      <Problem message={problem} />
      {notice && <div className="notice good" role="status">{notice}</div>}
      <div className="form-columns">
        {environments.map(environment => {
          const endpoint = data[environment.key];
          const changed = body[environment.field] !== endpoint.url;
          const checking = busy === environment.code;
          return <fieldset className="field-group" key={environment.key}>
            <legend>{environment.name}</legend>
            <div className="field-group-body">
              <EndpointField environment={environment} value={values[environment.field]} readOnly={!writable || Boolean(busy)}
                onChange={value => { setNotice(""); setDraft(previous => ({ ...previous, [environment.field]: value })); }} />
              <EndpointResult endpoint={endpoint} dirty={changed} checking={checking} />
              {writable && <div><button className="button secondary compact" type="button" disabled={Boolean(busy) || changed || !endpoint.url}
                onClick={() => void mutate(environment.code)}>测试连通性</button></div>}
            </div>
          </fieldset>;
        })}
      </div>
      {writable && <div><button className="button primary" disabled={!dirty || Boolean(busy)}>{busy === "save" ? "正在保存…" : "保存后端设置"}</button></div>}
    </form>}
  </section>;
}
