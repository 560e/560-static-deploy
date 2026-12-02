"use client";

import { Sparkles } from "lucide-react";
import { useState } from "react";
import { api, errorText } from "../lib/api";
import { providerNames, type Account } from "../lib/models";
import { Empty, Field, Problem, ProviderMark } from "./ui";

type Recommended = Account & { recommendation: {
  projectRemaining: number | null; history: { successRate: number | null; observed: number };
  policy: { estimatedMonthlyCostCnyCents: number | null };
} };
type VersionDetails = { artifact: { totalBytes: number; fileCount: number; manifest: { files: { size: number }[] } } };
const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
const cny = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY" });

export function ProviderRecommendations({ workspaceId, versionId, accounts, mode, disabled, choose }: {
  workspaceId: string; versionId: string; accounts: Account[]; mode: "PREVIEW" | "PRODUCTION";
  disabled: boolean; choose(accountId: string): void;
}) {
  const [region, setRegion] = useState("");
  const [commercial, setCommercial] = useState(false);
  const [budget, setBudget] = useState("");
  const [data, setData] = useState<Recommended[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function recommend() {
    const cents = budget ? Math.round(Number(budget) * 100) : undefined;
    if (cents !== undefined && (!Number.isSafeInteger(cents) || cents < 0 || cents > 2147483647)) {
      setError("请输入有效的人民币月预算。");
      return;
    }
    setBusy(true); setError(""); setData(undefined);
    try {
      const { artifact } = await api<VersionDetails>("/versions/" + versionId, workspaceId);
      const maxFileSize = artifact.manifest.files.reduce((max, file) => Math.max(max, file.size), 0);
      const response = await api<{ items: Recommended[] }>("/providers/recommend", workspaceId, { body: {
        size: artifact.totalBytes, fileCount: artifact.fileCount, maxFileSize, mode,
        providers: [...new Set(accounts.map(account => account.provider))],
        ...(region && { region }), ...(commercial && { commercial }), ...(cents !== undefined && { maxMonthlyCostCnyCents: cents }),
      } });
      setData(response.items);
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }

  const eligible = data?.filter(account => accounts.some(allowed => allowed.id === account.id));
  const reset = () => { setData(undefined); setError(""); };
  return <div className="stack release-recommendations section-divider">
    <fieldset className="field-group" disabled={busy || disabled}>
      <legend>推荐托管账户</legend>
      <div className="field-group-body">
        <p className="muted">按此版本的已校验产物、账户配额和发布记录排序。</p>
        <div className="form-columns">
          <Field label="加速区域偏好"><select value={region} onChange={event => { setRegion(event.target.value); reset(); }}>
            <option value="">不限</option><option value="mainland">中国大陆</option><option value="overseas">境外</option><option value="global">全球</option>
          </select></Field>
          <Field label="月预算（人民币元）" help="填入后只推荐已登记费用且符合预算的账户。">
            <input type="number" min={0} step="0.01" max={21474836.47} value={budget} onChange={event => { setBudget(event.target.value); reset(); }} />
          </Field>
        </div>
        <div className="action-row release-recommendation-actions">
          <label><input type="checkbox" checked={commercial} onChange={event => { setCommercial(event.target.checked); reset(); }} />仅选择已登记允许商用的账户</label>
          <button type="button" className="button secondary" onClick={() => void recommend()}><Sparkles size={16} />{busy ? "正在计算推荐…" : "查看推荐"}</button>
        </div>
      </div>
    </fieldset>
    <Problem message={error} />
    {eligible && (eligible.length ? <div className="detail-list">{eligible.map(account => {
      const { projectRemaining, history, policy } = account.recommendation;
      const success = history.successRate === null ? "暂无历史发布" : `${percent.format(history.successRate)} 成功 · ${history.observed} 次`;
      const cost = policy.estimatedMonthlyCostCnyCents === null ? "费用未知" : `管理员估计 ${cny.format(policy.estimatedMonthlyCostCnyCents / 100)}/月`;
      return <div key={account.id} className="release-recommendation-row"><ProviderMark provider={account.provider} />
        <span><strong>{account.name}</strong><small>{providerNames[account.provider] ?? account.provider} · {success} · {cost}{projectRemaining !== null && ` · 剩余 ${projectRemaining} 个项目`}</small></span>
        <button type="button" className="button secondary compact" disabled={disabled} onClick={() => choose(account.id)}>选择此账户</button>
      </div>;
    })}</div> : <Empty title="暂无符合条件的已连接账户" icon={Sparkles} />)}
  </div>;
}
