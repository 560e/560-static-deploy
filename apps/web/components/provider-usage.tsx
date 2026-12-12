"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Cloud, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { isConnectionOnlyProvider } from "../../../packages/provider-account-settings";
import { api, errorText, items } from "../lib/api";
import { canAdmin, formatDate, providerNames, type ProviderId, type Workspace } from "../lib/models";
import { Empty, Header, Loading, Problem, ProviderMark, SectionHead, Status, TextLink } from "./ui";
import { accountUsagePath, WorkspaceTabs } from "./workspace-tabs";

const limitSources = { PROVIDER_API: "托管方接口", ADMIN_CONFIG: "管理员配置", PLAN_REFERENCE: "套餐参考" };
const usageMaxAge = 15 * 60 * 1000;
const usagePollInterval = 60 * 1000;
const automaticRefreshBatchSize = 3;

type AccountUsage = {
  id: string;
  name: string;
  provider: ProviderId;
  enabled: boolean;
  connection: string;
  scope: "ACCOUNT" | "WORKSPACE";
  published: number;
  remoteUsed: number | null;
  limit: number | null;
  limitSource: keyof typeof limitSources | null;
  isUnlimited: boolean;
  remaining: number | null;
  observedAt: string | null;
};

type RefreshStatus = { busy?: boolean; error?: string; observedAt?: string | null };

function canRefresh(account: AccountUsage) {
  return !isConnectionOnlyProvider(account.provider) && account.scope === "ACCOUNT" && account.enabled && account.connection === "CONNECTED";
}

function count(value: number | null) {
  return value?.toLocaleString("zh-CN") ?? "未知";
}

function AccountUsageCard({ account, refresh, status, summary }: {
  account: AccountUsage;
  refresh?: () => void;
  status?: RefreshStatus;
  summary: boolean;
}) {
  const nameId = useId();
  const shared = account.scope === "WORKSPACE";
  const connection = <Status value={account.enabled ? account.connection : "DISABLED"} />;
  return <article className="compact-card provider-usage-card" aria-labelledby={nameId} data-shared={shared}>
    <header className="provider-usage-card-head">
      <div className="provider-usage-identity">
        <ProviderMark provider={account.provider} />
        <div>
          <h3 id={nameId}>{account.name}</h3>
          {summary ? <div className="provider-usage-caption"><small>{providerNames[account.provider]}</small>{connection}</div>
            : <small>{providerNames[account.provider]}</small>}
        </div>
      </div>
      {!summary && connection}
    </header>
    <dl className="provider-usage-metrics">
      <div className="provider-usage-primary"><dt title={summary ? "本工作空间已发布项目" : undefined}>{summary ? "已发布项目" : "工作空间已发布"}</dt><dd>{count(account.published)}</dd></div>
      {!shared && <>
        <div><dt>剩余名额</dt><dd>{account.isUnlimited ? "无限制" : count(account.remaining)}</dd></div>
        <div><dt>托管方可见项目</dt><dd>{count(account.remoteUsed)}</dd></div>
        <div><dt>项目上限</dt><dd><span>{account.isUnlimited ? "无限制" : count(account.limit)}</span>
          {account.limitSource && <small>{limitSources[account.limitSource]}</small>}</dd></div>
      </>}
    </dl>
    <footer className="provider-usage-card-foot">
      {shared ? <small>共享账户 · 仅显示本工作空间用量</small> : <small>上次查询 <span>{account.observedAt
        ? <time dateTime={account.observedAt}>{formatDate(account.observedAt)}</time> : "尚未查询"}</span></small>}
      {refresh && <button type="button" className={"button secondary compact" + (summary ? " provider-usage-refresh" : "")}
        title={summary ? "刷新用量" : undefined} onClick={refresh} disabled={status?.busy}>
        <RefreshCw size={14} aria-hidden="true" className={status?.busy ? "spin" : undefined} />
        <span className={summary ? "sr-only" : undefined}>{status?.busy ? "刷新中" : "刷新用量"}</span>
      </button>}
    </footer>
    {status?.error && status.observedAt === account.observedAt &&
      <p className="provider-usage-refresh-error" role="alert">刷新失败 · {status.error}</p>}
  </article>;
}

export function ProviderUsagePage({ workspace }: { workspace: Workspace }) {
  return <>
    <Header title="托管账户" />
    <WorkspaceTabs group="accounts" secondary />
    <ProviderUsage key={workspace.id} workspace={workspace} />
  </>;
}

export function ProviderUsage({ workspace, summary = false }: { workspace: Workspace; summary?: boolean }) {
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => ["provider-usage", workspace.id], [workspace.id]);
  const { data, error, isPending, isSuccess, dataUpdatedAt, refetch } = useQuery({
    queryKey, queryFn: ({ signal }) => items<AccountUsage>("/provider-accounts/usage", workspace.id, signal),
    refetchInterval: usagePollInterval, refetchOnWindowFocus: true,
  });
  const admin = canAdmin(workspace);
  const [status, setStatus] = useState<Record<string, RefreshStatus>>({});
  const attemptedAt = useRef(new Map<string, number>());
  const refreshing = useRef(new Set<string>());
  const nextAutomaticRefresh = useRef(0);

  const refresh = useCallback(async (account: AccountUsage, force: boolean) => {
    if (refreshing.current.has(account.id)) return;
    refreshing.current.add(account.id);
    attemptedAt.current.set(account.id, Date.now());
    setStatus(previous => ({ ...previous, [account.id]: { busy: true } }));
    try {
      const fresh = await api<AccountUsage>("/provider-accounts/" + encodeURIComponent(account.id) + "/usage/refresh", workspace.id, { body: { force } });
      await queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.setQueryData<AccountUsage[]>(queryKey, previous => previous?.map(item => item.id === fresh.id ? fresh : item));
      setStatus(previous => ({ ...previous, [account.id]: {} }));
    } catch (failure) {
      setStatus(previous => ({ ...previous, [account.id]: { error: errorText(failure), observedAt: account.observedAt } }));
    } finally {
      refreshing.current.delete(account.id);
    }
  }, [queryClient, queryKey, workspace.id]);

  useEffect(() => {
    const now = Date.now();
    if (!admin || !isSuccess || !data || document.hidden || nextAutomaticRefresh.current > now) return;
    const stale = data.filter(account => canRefresh(account)
      && (!account.observedAt || Date.parse(account.observedAt) <= now - usageMaxAge)
      && (attemptedAt.current.get(account.id) ?? 0) <= now - usageMaxAge
      && !refreshing.current.has(account.id));
    if (!stale.length) return;
    nextAutomaticRefresh.current = now + usagePollInterval;
    for (const account of stale.slice(0, automaticRefreshBatchSize)) void refresh(account, false);
  }, [admin, data, dataUpdatedAt, isSuccess, refresh]);

  const shown = summary ? data?.slice(0, 3) : data;
  return <section className={"panel dash-panel provider-usage" + (summary ? " provider-usage-summary" : "")} aria-label="托管账户用量">
    <SectionHead title="托管账户用量" description={summary ? undefined : "本工作空间已发布项目按项目去重。托管方可见项目数按账户统计。"}
      action={summary && <TextLink href={accountUsagePath}>全部用量</TextLink>} />
    <Problem message={error ? "托管账户用量加载失败 · " + errorText(error) : undefined} retry={() => void refetch()} />
    {isPending ? <Loading /> : shown?.length ? <div className="provider-usage-grid">
      {shown.map(account => <AccountUsageCard key={account.id} account={account} status={status[account.id]} summary={summary}
        refresh={admin && canRefresh(account) ? () => void refresh(account, true) : undefined} />)}
    </div> : data && (summary ? <p className="settings-empty">暂无托管账户</p> : <Empty title="暂无托管账户" icon={Cloud} />)}
  </section>;
}
