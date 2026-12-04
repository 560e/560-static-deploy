"use client";

import { useCallback, useState, type FormEvent } from "react";
import { Activity, ClipboardList, Gauge, ShieldCheck } from "lucide-react";
import { api, errorText, items, useResource } from "../lib/api";
import { canAdmin, formatDate, type Account, type Workspace } from "../lib/models";
import { Field, Loading, Problem, SectionHead, Status } from "./ui";

type Audit = { id: string; action: string; requestId?: string; createdAt: string };
type Report = { id: string; projectId: string; reason: string; status: string; createdAt: string };
type Health = { database: boolean; redis: boolean; worker: boolean };
type Quota = {
  id: string; metric: string; source: string; limit: number | null; used: number | null; observedAt: string | null;
  remaining?: number | null; limitObservedAt?: string | null; isUnlimited?: boolean;
};
const metrics: Record<string, string> = {
  "max-files": "文件数", "max-file-bytes": "单个文件字节数", "artifact-bytes": "产物总字节数", "project-usage": "项目数",
  "monthly-transfer-mib": "月流量（MiB）", "build-count": "构建次数", "daily-requests": "日请求数",
  "storage-mib": "存储用量（MiB）", "api-calls": "API 调用次数",
  "commercial-use": "允许商用", "monthly-cost-cny-cents": "月费用估计（人民币分）",
};
const consumption = new Set(["project-usage", "monthly-transfer-mib", "build-count", "daily-requests", "storage-mib", "api-calls"]);
const quotaSources: Record<string, string> = {
  ADMIN_CONFIG: "管理员录入", PROVIDER_API: "服务商 API", PLAN_REFERENCE: "公开套餐参考", PLATFORM_COUNT: "平台统计", UNKNOWN: "来源未知",
};
const quotaValue = (value: number | null | undefined) => value?.toLocaleString("zh-CN") ?? "未知";

export function AdminOperations({ workspace }: { workspace: Workspace }) {
  const id = workspace.id;
  const allowed = canAdmin(workspace);
  const [selected, setSelected] = useState("");
  const [metric, setMetric] = useState("project-usage");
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
  const loadQuota = useCallback(async (signal: AbortSignal) => {
    if (!selected) return [];
    const current = await api<{ items: Quota[]; metrics?: Quota[] }>("/provider-accounts/" + encodeURIComponent(selected) + "/quota", id, { signal });
    return current.metrics ?? current.items;
  }, [id, selected]);
  const quotas = useResource(["provider-quotas", id, selected], loadQuota);
  if (!allowed) return null;

  async function updateQuota(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const limit = String(fields.get("limit") ?? "");
    const used = String(fields.get("used") ?? "");
    const measurement = String(fields.get("observedAt") ?? "");
    const clearLimit = fields.has("clearLimit");
    const clearUsage = fields.has("clearUsage");
    if ((!limit && !used && !clearLimit && !clearUsage) || (measurement && (!used || clearUsage))) {
      setFailure("请填写需要更新的上限或使用量。填写观测时间时需要提供实际使用量。");
      return;
    }
    setBusy(true); setFailure("");
    try {
      await api("/provider-accounts/" + encodeURIComponent(selected) + "/quota", id, {
        method: "PATCH", body: {
          metric,
          ...(clearLimit || limit ? { limit: clearLimit ? null : Number(limit) } : {}),
          ...(clearUsage || used ? { used: clearUsage ? null : Number(used) } : {}),
          ...(measurement ? { observedAt: new Date(measurement).toISOString() } : {}),
        },
      });
      form.reset();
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
  const selectedAccount = result.data.accounts.find(account => account.id === selected);
  const canRecordUsage = consumption.has(metric) && !selectedAccount?.sourceAccountId;
  const visibleQuotas = quotas.data?.filter(entry => entry.source !== "UNKNOWN" || entry.metric === metric);
  return <>
    <Problem message={failure} />
    <section className="panel form-panel" id="settings-service-status" aria-label="服务状态">
      <SectionHead title="服务状态" action={<Activity size={20} />} />
      <dl className="info-grid service-status-list">{Object.entries({ "PostgreSQL": result.data.health.database, "Redis": result.data.health.redis, "发布 Worker": result.data.health.worker })
        .map(([label, online]) => <div key={label}><dt>{label}</dt><dd><Status value={online ? "CONNECTED" : "ERROR"} /></dd></div>)}</dl>
    </section>
    <section className="panel form-panel" id="settings-quota" aria-label="托管账户配额">
      <SectionHead title="托管账户配额" action={<Gauge size={20} />} />
      <form className="stack" onSubmit={updateQuota}>
        <fieldset className="quota-targets" disabled={busy}>
          <legend className="sr-only">记录对象</legend>
          <div className="form-columns">
            <Field label="托管账户"><select name="accountId" value={selected} onChange={event => setSelected(event.target.value)}>
              <option value="">选择账户</option>{result.data.accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
            </select></Field>
            {selected && <Field label="指标"><select name="metric" value={metric} onChange={event => setMetric(event.target.value)}>
              {Object.entries(metrics).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select></Field>}
          </div>
        </fieldset>
        {selected && <>
          <div className={canRecordUsage ? "page-columns equal-columns panel-row" : "quota-targets"} key={selected + metric}>
            <fieldset className="field-group" disabled={busy}>
              <legend>上限或政策</legend>
              <div className="field-group-body">
                {metric === "commercial-use" ? <Field label="管理员商用政策"><select name="limit" defaultValue="">
                  <option value="">不变</option><option value="1">已确认允许商用</option><option value="0">不允许商用</option>
                </select></Field> : <Field label={metric === "monthly-cost-cny-cents" ? "管理员登记的月费用估计（人民币分）" : "管理员上限"}>
                  <input name="limit" type="number" min={0} max={2147483647} placeholder="留空则不变" />
                </Field>}
                <label className="check-option"><input name="clearLimit" type="checkbox" /> 清除上限或政策</label>
              </div>
            </fieldset>
            {canRecordUsage && <fieldset className="field-group" disabled={busy}>
              <legend>使用量观测</legend>
              <div className="field-group-body">
                <div className="form-columns">
                  <Field label="实际使用量"><input name="used" type="number" min={0} max={2147483647} placeholder="留空则不变" /></Field>
                  <Field label="观测时间" help="留空时记录提交时间。"><input name="observedAt" type="datetime-local" /></Field>
                </div>
                <label className="check-option"><input name="clearUsage" type="checkbox" /> 清除使用量</label>
              </div>
            </fieldset>}
          </div>
          <div><button className="button primary" disabled={busy}>保存配额</button></div>
        </>}
      </form>
      <Problem message={quotas.error} retry={quotas.reload} />
      {selected && <div className="section-divider stack">
        <h3 className="section-subheading">当前配额记录</h3>
        {quotas.loading && !quotas.data ? <Loading label="正在读取配额" /> : visibleQuotas?.length
          ? <dl className="quota-readings">{visibleQuotas.map(entry => <div key={entry.id}><dt>{metrics[entry.metric] ?? entry.metric}</dt>
            {entry.metric === "commercial-use"
              ? <dd>{entry.limit == null ? "未知" : entry.limit === 1 ? "允许商用" : "不允许商用"}</dd>
              : consumption.has(entry.metric)
                ? <dd>使用 {quotaValue(entry.used)} · 上限 {entry.isUnlimited ? "无固定上限" : quotaValue(entry.limit)} · 观测剩余 {quotaValue(entry.remaining)}</dd>
                : <dd>{quotaValue(entry.limit)}</dd>}
            <small>{quotaSources[entry.source] ?? entry.source}
              {entry.observedAt && <> · 使用量观测于 {formatDate(entry.observedAt)}</>}
              {entry.limitObservedAt && <> · 上限记录于 {formatDate(entry.limitObservedAt)}</>}</small></div>)}</dl>
          : !quotas.error && <p className="muted">当前没有配额观测记录。</p>}
      </div>}
    </section>
    <section className="panel form-panel" id="settings-reports" aria-label="项目举报">
      <SectionHead title="项目举报" action={<ShieldCheck size={20} />} />
      {result.data.reports.length ? <div className="detail-list settings-reports">{result.data.reports.map(report => <div key={report.id}>
        <div className="settings-report-info">
          <div className="inline-actions"><strong>{report.reason}</strong><Status value={report.status === "CLOSED" ? "已关闭" : "待处理"} /></div>
          <small><code>{report.projectId}</code> · <time dateTime={report.createdAt}>{formatDate(report.createdAt)}</time></small>
        </div>
        {report.status !== "CLOSED" && <form className="settings-report-form" onSubmit={event => void closeReport(event, report.id)}>
          <input name="resolution" required minLength={5} maxLength={2000} aria-label="处理说明" placeholder="记录处理说明" />
          <button className="button secondary" disabled={busy}>关闭举报</button>
        </form>}
      </div>)}</div> : <p className="settings-empty">暂无举报</p>}
    </section>
    <section className="panel form-panel" id="settings-audit" aria-label="近期操作日志">
      <SectionHead title="近期操作日志" action={<ClipboardList size={20} />} />
      {result.data.audit.length ? <table className="admin-audit">
        <thead><tr><th scope="col">操作</th><th scope="col">时间</th><th scope="col">请求 ID</th></tr></thead>
        <tbody>{result.data.audit.map(entry => <tr key={entry.id}>
          <td><code>{entry.action}</code></td>
          <td><time dateTime={entry.createdAt}>{formatDate(entry.createdAt)}</time></td>
          <td><code>{entry.requestId ?? "—"}</code></td>
        </tr>)}</tbody>
      </table> : <p className="settings-empty">暂无操作记录</p>}
    </section>
  </>;
}
