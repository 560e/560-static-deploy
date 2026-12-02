"use client";

import { useCallback, useState, type FormEvent } from "react";
import { Activity, ClipboardList, Gauge, ShieldCheck } from "lucide-react";
import { api, errorText, items, useResource } from "../lib/api";
import { canAdmin, formatDate, type Account, type Workspace } from "../lib/models";
import { Empty, Field, Loading, Problem, SectionHead, Status } from "./ui";

type Audit = { id: string; action: string; requestId?: string; createdAt: string };
type Report = { id: string; projectId: string; reason: string; status: string; createdAt: string };
type Health = { database: boolean; redis: boolean; worker: boolean };
type Quota = { id: string; metric: string; source: string; limit: number | null; used: number | null; observedAt: string };
const metrics: Record<string, string> = {
  "max-files": "文件数", "max-file-bytes": "单个文件字节数", "artifact-bytes": "产物总字节数", "project-usage": "项目数",
};

export function AdminOperations({ workspace }: { workspace: Workspace }) {
  const id = workspace.id;
  const allowed = canAdmin(workspace);
  const [selected, setSelected] = useState("");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (signal: AbortSignal) => {
    if (!allowed) return undefined;
    const [health, audit, reports, accounts] = await Promise.all([
      api<Health>("/system/health", id, { signal }),
      api<{ items: Audit[] }>("/audit-logs?limit=12", id, { signal }),
      api<{ items: Report[] }>("/project-reports?limit=12", id, { signal }),
      items<Account>("/provider-accounts", id, signal),
    ]);
    return { health, audit: audit.items, reports: reports.items, accounts };
  }, [id, allowed]);
  const result = useResource(["admin-operations", id], load);
  const loadQuota = useCallback((signal: AbortSignal) => selected
    ? items<Quota>("/provider-accounts/" + encodeURIComponent(selected) + "/quota", id, signal) : Promise.resolve([]), [id, selected]);
  const quotas = useResource(["provider-quotas", id, selected], loadQuota);
  if (!allowed) return null;

  async function updateQuota(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    const fields = new FormData(event.currentTarget);
    setBusy(true); setFailure("");
    try {
      await api("/provider-accounts/" + encodeURIComponent(selected) + "/quota", id, {
        method: "PATCH", body: { metric: fields.get("metric"), limit: Number(fields.get("limit")) },
      });
      quotas.reload();
    } catch (error) { setFailure(errorText(error)); }
    finally { setBusy(false); }
  }

  async function closeReport(event: FormEvent<HTMLFormElement>, reportId: string) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true); setFailure("");
    try {
      await api("/project-reports/" + encodeURIComponent(reportId), id, {
        method: "PATCH", body: { status: "CLOSED", resolution: fields.get("resolution") },
      });
      result.reload();
    } catch (error) { setFailure(errorText(error)); }
    finally { setBusy(false); }
  }

  if (!result.data) {
    return result.error ? <Problem message={result.error} retry={result.reload} /> : <Loading />;
  }
  return <>
    <Problem message={failure} />
    <section className="panel form-panel">
      <SectionHead title="服务状态" action={<Activity size={20} />} />
      <dl className="info-grid">{Object.entries({ "PostgreSQL": result.data.health.database, "Redis": result.data.health.redis, "发布 Worker": result.data.health.worker })
        .map(([label, online]) => <div key={label}><dt>{label}</dt><dd><Status value={online ? "CONNECTED" : "ERROR"} /></dd></div>)}</dl>
    </section>
    <section className="panel form-panel">
      <SectionHead title="托管账户配额" action={<Gauge size={20} />} />
      <form className="stack" onSubmit={updateQuota}>
        <Field label="托管账户"><select value={selected} onChange={event => setSelected(event.target.value)}>
          <option value="">选择账户</option>{result.data.accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
        </select></Field>
        {selected && <><div className="form-columns">
          <Field label="指标"><select name="metric">{Object.entries(metrics).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field>
          <Field label="管理员上限"><input name="limit" type="number" min={1} max={2147483647} required /></Field>
        </div><div><button className="button secondary" disabled={busy}>保存上限</button></div></>}
      </form>
      <Problem message={quotas.error} retry={quotas.reload} />
      {selected && (quotas.data?.length ? <dl className="info-grid">{quotas.data.map(entry => <div key={entry.id}><dt>{metrics[entry.metric] ?? entry.metric}</dt>
        <dd>{entry.used?.toLocaleString("zh-CN") ?? "未知"} / {entry.limit?.toLocaleString("zh-CN") ?? "未知"}</dd>
        <small>{entry.source} · {formatDate(entry.observedAt)}</small></div>)}</dl> : <p className="muted">当前没有配额观测记录。</p>)}
    </section>
    <section className="panel form-panel">
      <SectionHead title="项目举报" action={<ShieldCheck size={20} />} />
      {result.data.reports.length ? <div className="detail-list">{result.data.reports.map(report => <div className="stack" key={report.id}>
        <strong>{report.reason}</strong><small className="muted">{report.projectId} · {formatDate(report.createdAt)} · {report.status === "CLOSED" ? "已关闭" : "待处理"}</small>
        {report.status !== "CLOSED" && <form className="inline-actions" onSubmit={event => void closeReport(event, report.id)}>
          <input name="resolution" required minLength={5} maxLength={2000} aria-label="处理说明" placeholder="记录处理说明" />
          <button className="button secondary compact" disabled={busy}>关闭举报</button>
        </form>}
      </div>)}</div> : <Empty title="暂无举报" icon={ShieldCheck} />}
    </section>
    <section className="panel form-panel">
      <SectionHead title="近期操作日志" action={<ClipboardList size={20} />} />
      {result.data.audit.length ? <dl className="info-grid">{result.data.audit.map(entry => <div key={entry.id}><dt><code>{entry.action}</code></dt>
        <dd>{formatDate(entry.createdAt)}</dd>{entry.requestId && <small>{entry.requestId}</small>}</div>)}</dl> :
        <Empty title="暂无操作记录" icon={ClipboardList} />}
    </section>
  </>;
}
