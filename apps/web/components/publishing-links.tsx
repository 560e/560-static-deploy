"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Globe2 } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useId, useState } from "react";
import { maximumShortCodeLength, minimumShortCodeLength } from "../../../packages/validation/src/public-site-path";
import { api, errorText, useDeploymentUpdates, useResource } from "../lib/api";
import { canWrite, type Workspace } from "../lib/models";
import { External, Field, Loading, Problem, SectionHead } from "./ui";

export type UnifiedPublicLink = {
  baseUrl: string; path: string | null; url: string | null; version: number | null; sandbox: boolean;
};
export type PublishingDomain = { hostname: string | null; baseUrl: string };
const pathAlphabets = { alphanumeric: "小写字母和数字", letters: "仅小写字母", digits: "仅数字" };
type PathRule = { length: number; alphabet: keyof typeof pathAlphabets };
export const publicPathPattern = "[a-z0-9](?:[a-z0-9]|-){1,46}[a-z0-9]";

export function useUnifiedPublicLink(workspace: string, projectId?: string, active = false) {
  const load = useCallback((signal: AbortSignal) =>
    projectId ? api<UnifiedPublicLink>("/projects/" + projectId + "/public-link", workspace, { signal }) : Promise.resolve(null),
  [projectId, workspace]);
  const result = useResource(["unified-public-link", workspace, projectId ?? ""], load);
  useDeploymentUpdates(workspace, result.reload, active && !!projectId);
  const { reload } = result;
  useEffect(() => { if (projectId && !active) reload(); }, [active, projectId, reload]);
  return result;
}

export function PublishingDomainPanel({ workspace }: { workspace: Workspace }) {
  const load = useCallback((signal: AbortSignal) => api<PublishingDomain>("/system/publishing-domain", workspace.id, { signal }), [workspace.id]);
  const result = useResource(["publishing-domain", workspace.id], load);
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const helpId = useId();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const hostname = String(new FormData(event.currentTarget).get("hostname") ?? "").trim().toLowerCase();
    setFailure(""); setNotice(""); setBusy(true);
    try {
      await api("/system/publishing-domain", workspace.id, { method: "PUT", body: { hostname: hostname || null } });
      setNotice("统一发布域名已保存。"); result.reload();
    } catch (error) { setFailure(errorText(error)); }
    finally { setBusy(false); }
  }

  return <section className="panel form-panel settings-domain" aria-label="统一发布域名">
    <SectionHead title="统一发布域名" action={<Globe2 size={20} aria-hidden="true" />} />
    <Problem message={result.error ?? failure} retry={result.error ? result.reload : undefined} />
    {result.data ? <form className="settings-domain-form" key={result.data.hostname ?? ""} onSubmit={save}>
      <Field label="发布域名">
        <input name="hostname" defaultValue={result.data.hostname ?? ""} maxLength={253} placeholder="demo.560e.com"
          aria-describedby={helpId} autoComplete="off" spellCheck={false} disabled={busy} />
      </Field>
      <div className="form-actions"><button className="button primary" disabled={busy}>{busy ? "保存中…" : "保存发布域名"}</button></div>
      <small className="field-help" id={helpId}>填入已配置 DNS 和 HTTPS 的域名。留空时，短码直接接在控制台域名后。</small>
      {notice && <div className="notice good" role="status">{notice}</div>}
    </form> : result.loading && <Loading />}
  </section>;
}

export function PublishingPathRulePanel({ workspace }: { workspace: Workspace }) {
  const client = useQueryClient();
  const load = useCallback((signal: AbortSignal) => api<PathRule>("/system/publishing-path-rule", workspace.id, { signal }), [workspace.id]);
  const { data, error, loading, reload } = useResource(["publishing-path-rule", workspace.id], load);
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const applyToExisting = form.get("applyToExisting") === "on";
    const checkbox = event.currentTarget.elements.namedItem("applyToExisting") as HTMLInputElement;
    setFailure(""); setNotice(""); setBusy(true);
    try {
      const saved = await api<PathRule & { updated: number }>("/system/publishing-path-rule", workspace.id, {
        method: "PUT", body: { length: Number(form.get("length")), alphabet: form.get("alphabet"), applyToExisting },
      });
      client.setQueryData(["publishing-path-rule", workspace.id], { length: saved.length, alphabet: saved.alphabet });
      if (applyToExisting) {
        checkbox.checked = false;
        void client.invalidateQueries({ queryKey: ["projects"] });
        void client.invalidateQueries({ queryKey: ["unified-public-link"] });
      }
      setNotice(applyToExisting ? (saved.updated ? `已更新 ${saved.updated} 个项目地址，旧链接会跳转。` : "规则已保存，现有项目地址均符合规则。") : "发布短码规则已保存。");
    } catch (err) { setFailure(errorText(err)); }
    finally { setBusy(false); }
  }

  return <section className="panel form-panel" aria-label="发布短码规则">
    <SectionHead title="发布短码规则" description="项目首次正式发布时，自动生成统一访问地址的后缀。" />
    <Problem message={error ?? failure} retry={error ? reload : undefined} />
    {data ? <form className="stack" key={`${data.length}:${data.alphabet}`} onSubmit={save}>
      <div className="publishing-rule-fields">
        <Field label="短码长度">
          <input name="length" type="number" min={minimumShortCodeLength} max={maximumShortCodeLength} step={1}
            defaultValue={data.length} required disabled={busy} />
        </Field>
        <Field label="字符范围">
          <select name="alphabet" defaultValue={data.alphabet} disabled={busy}>
            {Object.entries(pathAlphabets).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </Field>
      </div>
      <div>
        <label><input name="applyToExisting" type="checkbox" disabled={busy} /> 同时更新现有项目地址</label>
        <div className="field-help">重新生成所有不符合规则的统一地址，包括手动设置的路径。旧链接会跳转到新地址。</div>
      </div>
      <div className="form-actions"><button className="button primary" disabled={busy}>{busy ? "保存中…" : "保存短码规则"}</button></div>
      {notice && <div className="notice good" role="status">{notice}</div>}
    </form> : loading && <Loading />}
  </section>;
}

export function ProjectPublicLinkPanel({ workspace, projectId, active }: { workspace: Workspace; projectId: string; active: boolean }) {
  const result = useUnifiedPublicLink(workspace.id, projectId, active);
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const link = result.data;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const path = String(fields.get("path") ?? "").trim().toLowerCase();
    setFailure(""); setNotice(""); setBusy(true);
    try {
      const updated = await api<UnifiedPublicLink>("/projects/" + projectId + "/public-link", workspace.id, {
        method: "PUT", body: { path: path || undefined, redirectOld: fields.get("redirectOld") === "on" },
      });
      setNotice("发布路径已保存为 " + updated.path + "。"); result.reload();
    } catch (error) { setFailure(errorText(error)); }
    finally { setBusy(false); }
  }

  return <section className="panel form-panel" aria-label="统一访问地址">
    <SectionHead title="统一访问地址" description="首次正式发布自动分配路径，后续发布和回滚沿用该地址。" />
    <Problem message={result.error ?? failure} retry={result.error ? result.reload : undefined} />
    {link ? <>
      <dl className="release-facts">
        <div><dt>访问地址</dt><dd>{link.url && link.version !== null ? <External url={link.url}>{link.url}</External> :
          link.url ? <><code>{link.url}</code><small>等待首次正式发布验证通过</small></> : <span className="muted">尚未分配</span>}</dd></div>
        {link.version !== null && <div><dt>当前版本</dt><dd>v{link.version}</dd></div>}
      </dl>
      {link.sandbox && <p className="muted">控制台域名下的项目使用隔离模式。需要登录或浏览器本地存储的项目可使用独立发布域名。</p>}
      {canWrite(workspace) && <form className="stack" key={link.path ?? ""} onSubmit={save}>
        <Field label="发布路径" help="由小写字母、数字和连字符组成。依赖固定路径的站点改名后，请用新路径重新构建。">
          <input name="path" defaultValue={link.path ?? ""} minLength={3} maxLength={48} pattern={publicPathPattern}
            placeholder={link.path ? undefined : "留空自动生成"} disabled={busy} required={!!link.path} autoComplete="off" spellCheck={false} />
        </Field>
        {link.path && <label><input type="checkbox" name="redirectOld" defaultChecked disabled={busy} /> 让旧地址跳转到新地址</label>}
        <div className="form-actions"><button className="button primary" disabled={busy}>{busy ? "保存中…" : link.path ? "保存路径" : "分配路径"}</button></div>
      </form>}
    </> : result.loading && <Loading />}
    {notice && <div className="notice good" role="status">{notice}</div>}
  </section>;
}
