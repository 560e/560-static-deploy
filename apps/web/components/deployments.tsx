"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Activity, ArrowLeft, ArrowUpRight, CheckCircle2, Clock3, Copy, Download, FileTerminal, LoaderCircle, Radio, RefreshCw, RotateCcw, Search, TimerReset, TriangleAlert } from "lucide-react";
import { useCallback, useState } from "react";
import { api, errorText, items, useDeploymentUpdates, useResource } from "../lib/api";
import { canWrite, deploymentActive, deploymentStatus, formatDate, providerNames, succeeded, webUrl, type Batch, type Deployment, type DeploymentLog, type Project, type Target, type Workspace } from "../lib/models";
import { Empty, External, Go, Header, Loading, NewRelease, Problem, ProviderLabel, SectionHead, Status } from "./ui";
import { useUnifiedPublicLink, type UnifiedPublicLink } from "./publishing-links";
import { releaseRecordsPath, WorkspaceTabs } from "./workspace-tabs";

const releaseFilters = [
  { value: "all", label: "全部状态" },
  { value: "active", label: "进行中" },
  { value: "succeeded", label: "已成功" },
  { value: "attention", label: "待处理" },
] as const;
type ReleaseFilter = typeof releaseFilters[number]["value"];

function releaseGroup(deployment: Deployment) {
  if (succeeded(deployment.status)) return "succeeded";
  return deploymentActive(deployment) ? "active" : "attention";
}

function releaseCounts(deployments: Deployment[]) {
  const counts = { all: deployments.length, active: 0, succeeded: 0, attention: 0 };
  for (const deployment of deployments) counts[releaseGroup(deployment)] += 1;
  return counts;
}

function UnifiedReleaseAddress({ link }: { link?: UnifiedPublicLink | null }) {
  if (!link?.url) return null;
  return <div><dt>统一访问地址</dt><dd>{link.version !== null ?
    <External url={link.url}>{link.url}</External> : <span className="muted">等待正式发布验证</span>}</dd></div>;
}

export function DeploymentTable({ deployments, projects, byTarget = false, targets }: { deployments: Deployment[]; projects?: Project[]; byTarget?: boolean; targets?: Target[] }) {
  return <div className="table-scroll"><table className="data-table">
    <thead><tr><th scope="col">{byTarget ? "托管目标 / 版本" : "项目 / 版本"}</th><th scope="col">托管平台</th><th scope="col">状态</th><th scope="col">提交时间</th><th scope="col"><span className="sr-only">详情</span></th></tr></thead>
    <tbody>{deployments.map(deploy => {
      const target = deploy.target ?? targets?.find(item => item.id === deploy.targetId);
      const targetId = deploy.targetId ?? target?.id;
      const provider = deploy.provider ?? target?.provider;
      const project = deploy.project?.name ?? projects?.find(project => project.id === deploy.projectId)?.name;
      const name = byTarget ? target?.name ?? (targetId ? "目标 " + targetId : "托管目标") : project ?? target?.name ?? "静态项目";
      return <tr key={deploy.id}><td><Link className="table-title" href={"/deployments/" + deploy.id}>{name}</Link>
        {byTarget && target?.name && targetId && <small>目标编号 <code>{targetId}</code></small>}
        <small>{deploy.version?.number ? "v" + deploy.version.number : deploy.versionId ? <>版本编号 <code>{deploy.versionId}</code></> : "—"}</small>
        <small className="release-table-compact">{provider && name !== providerNames[provider] && <>{providerNames[provider]} · </>}{formatDate(deploy.createdAt)}</small></td>
        <td><ProviderLabel provider={provider} /></td><td><Status value={deploymentStatus(deploy)} /></td><td className="nowrap muted">{formatDate(deploy.createdAt)}</td><td><Link className="icon-button" href={"/deployments/" + deploy.id} aria-label={"查看 " + name + " 发布详情"}><ArrowUpRight size={17} /></Link></td>
      </tr>;
    })}</tbody>
  </table></div>;
}

export function Deployments({ workspace }: { workspace: Workspace }) {
  const load = useCallback(async (signal: AbortSignal) => {
    const [deployments, projects] = await Promise.all([items<Deployment>("/deployments", workspace.id, signal), items<Project>("/projects", workspace.id, signal)]);
    return { deployments, projects };
  }, [workspace.id]);
  const result = useResource(["deployments", workspace.id], load);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ReleaseFilter>("all");
  const [provider, setProvider] = useState("all");
  const isRunning = result.data?.deployments.some(deploymentActive) ?? false;
  useDeploymentUpdates(workspace.id, result.reload, isRunning);
  const searchTerm = query.trim().toLowerCase();
  const matches = result.data?.deployments.filter(deployment => {
    const project = result.data?.projects.find(project => project.id === deployment.projectId);
    const text = [deployment.id, deployment.project?.name ?? project?.name, deployment.remoteDeploymentId, deployment.target?.name, deployment.url].join(" ").toLowerCase();
    return text.includes(searchTerm) && (provider === "all" || (deployment.provider ?? deployment.target?.provider) === provider);
  });
  const counts = matches && releaseCounts(matches);
  const deployments = matches?.filter(deployment => filter === "all" || releaseGroup(deployment) === filter);
  const hasFilters = Boolean(searchTerm || filter !== "all" || provider !== "all");
  return <>
    <Header title="项目" actions={canWrite(workspace) && <NewRelease />} />
    <WorkspaceTabs group="projects" secondary />
    <Problem message={result.error} retry={result.reload} />
    <section className="panel form-panel release-records">
      <SectionHead title="任务列表" action={<button className="button secondary" onClick={result.reload} disabled={result.loading}><RefreshCw size={16} />刷新</button>} />
      <div className="release-records-controls">
        <div className="release-status-filters" role="group" aria-label="发布状态">{releaseFilters.map(({ value, label }) =>
          <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}{counts && <span aria-hidden="true">{counts[value]}</span>}</button>)}</div>
        <div className="toolbar release-records-search">
          <label className="search"><Search size={17} /><input type="search" aria-label="搜索发布记录" placeholder="搜索项目或部署编号" value={query} onChange={event => setQuery(event.target.value)} /></label>
          <select className="select-control" aria-label="发布平台" value={provider} onChange={event => setProvider(event.target.value)}><option value="all">全部平台</option>{Object.entries(providerNames).map(([id, name]) => <option value={id} key={id}>{name}</option>)}</select>
        </div>
      </div>
      {deployments?.length ? <DeploymentTable deployments={deployments} projects={result.data?.projects} /> :
        result.loading ? <Loading /> : result.data && <Empty title={hasFilters ? "没有匹配的发布任务" : "暂无发布记录"} icon={Activity} action={hasFilters ?
          <button className="button secondary" onClick={() => { setQuery(""); setFilter("all"); setProvider("all"); }}>清除筛选</button> : canWrite(workspace) && <NewRelease />} />}
    </section>
  </>;
}

export function BatchDetail({ workspace, id }: { workspace: Workspace; id: string }) {
  const load = useCallback((signal: AbortSignal) => api<Batch & { projectId?: string }>("/deployment-batches/" + encodeURIComponent(id), workspace.id, { signal }), [id, workspace.id]);
  const result = useResource(["batch-detail", workspace.id, id], load);
  const batch = result.data;
  const projectId = batch?.projectId ?? batch?.deployments[0]?.projectId;
  const loadTargets = useCallback((signal: AbortSignal) => projectId ? items<Target>("/projects/" + encodeURIComponent(projectId) + "/targets", workspace.id, signal) : Promise.resolve([]), [projectId, workspace.id]);
  const targets = useResource(["release-targets", workspace.id, projectId ?? ""], loadTargets);
  const counts = batch && releaseCounts(batch.deployments);
  useDeploymentUpdates(workspace.id, result.reload, Boolean(counts?.active));
  const publicLink = useUnifiedPublicLink(workspace.id, batch?.deployments.some(row => row.mode === "PRODUCTION") ? projectId : undefined, Boolean(counts?.active));
  return <>
    <Header title="发布批次" eyebrow={<Link className="back-link" href={releaseRecordsPath}><ArrowLeft size={15} />发布记录</Link>} actions={<button className="button secondary" onClick={result.reload} disabled={result.loading}><RefreshCw size={16} />刷新</button>} />
    <Problem message={result.error} retry={result.reload} />
    {!batch || !counts ? result.loading && <Loading /> : <div className="page-columns release-batch">
      <section className="panel form-panel release-records"><SectionHead title="各托管目标" />
        {batch.deployments.length ? <DeploymentTable deployments={batch.deployments} targets={targets.data} byTarget /> : <Empty title="暂无托管结果" icon={Activity} />}
      </section>
      <aside className="panel form-panel release-batch-summary" aria-labelledby="release-batch-summary">
        <div className="section-head"><h2 id="release-batch-summary">批次进度</h2><Status value={batch.status} /></div>
        <div className="release-progress"><p><strong>{counts.succeeded} / {counts.all}</strong><span>已验证目标</span></p>
          {counts.all > 0 && <progress aria-label="已验证目标" value={counts.succeeded} max={counts.all} />}
        </div>
        <dl className="release-facts"><div><dt>进行中</dt><dd>{counts.active}</dd></div><div><dt>待处理</dt><dd>{counts.attention}</dd></div>
          <UnifiedReleaseAddress link={publicLink.data} />
        </dl>
      </aside>
    </div>}
  </>;
}

async function loadDeploymentLogs(path: string, workspaceId: string, signal: AbortSignal) {
  const logs: DeploymentLog[] = [];
  let after = 0;
  while (true) {
    const { items: page } = await api<{ items: DeploymentLog[] }>(path + "/logs" + (after ? "?after=" + after : ""), workspaceId, { signal });
    logs.push(...page);
    if (page.length < 500) return logs;
    const next = Number(page.at(-1)?.id);
    if (!Number.isInteger(next) || next <= after) throw new Error("发布日志分页响应无效。");
    after = next;
  }
}

function logText(logs: DeploymentLog[]) {
  return logs.map(log => [log.createdAt && "[" + log.createdAt + "]", log.level ?? "INFO", log.stage, log.message].filter(Boolean).join(" ")).join("\n") + "\n";
}

export function ReleaseDetail({ workspace, id }: { workspace: Workspace; id: string }) {
  const router = useRouter();
  const path = "/deployments/" + encodeURIComponent(id);
  const load = useCallback(async (signal: AbortSignal) => {
    const [deployment, logs] = await Promise.all([api<Deployment>(path, workspace.id, { signal }), loadDeploymentLogs(path, workspace.id, signal)]);
    return { deployment, logs };
  }, [path, workspace.id]);
  const result = useResource(["deployment-detail", workspace.id, id], load);
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [confirmRollback, setConfirmRollback] = useState(false);
  const [issuedAccess, setIssuedAccess] = useState<{ url: string; temporary: boolean }>();
  const [logCopy, setLogCopy] = useState<"copied" | "failed">();
  const current = result.data?.deployment;
  const logs = result.data?.logs ?? [];
  const live = Boolean(current && deploymentActive(current));
  useDeploymentUpdates(workspace.id, result.reload, live, id);
  const publicLink = useUnifiedPublicLink(workspace.id, current?.mode === "PRODUCTION" ? current.projectId : undefined, live);
  async function act(name: "retry" | "rollback" | "sync") {
    setFailure(""); setNotice(""); setBusy(name);
    try {
      const reply = await api<Deployment | Batch | undefined>(path + "/" + name, workspace.id, {
        method: "POST",
        body: name === "rollback" && current?.versionId ? { versionId: current.versionId } : undefined
      });
      setConfirmRollback(false);
      const next = reply && ("deployments" in reply ? reply.deployments[0] : reply);
      if (next?.id && next.id !== id) router.push("/deployments/" + next.id);
      else { setNotice(name === "sync" ? "已请求同步远程状态。" : "已提交发布任务。"); result.reload(); }
    } catch (error) { setFailure(errorText(error)); }
    finally { setBusy(""); }
  }
  async function issueAccess() {
    setFailure(""); setBusy("access");
    try {
      const access = await api<{ url: string; temporary: boolean }>(path + "/access", workspace.id);
      const url = webUrl(access.url);
      if (!url) throw new Error("托管平台没有返回可访问的地址。");
      setIssuedAccess({ url, temporary: access.temporary });
    } catch (error) { setFailure(errorText(error)); }
    finally { setBusy(""); }
  }

  async function copyLogs() {
    try { await navigator.clipboard.writeText(logText(logs)); setLogCopy("copied"); }
    catch { setLogCopy("failed"); }
  }

  function downloadLogs() {
    const url = URL.createObjectURL(new Blob([logText(logs)], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "deployment-" + id + ".log";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const status = current?.status.toUpperCase() ?? "";
  const needsReconcile = /UNKNOWN|UNCERTAIN|UNVERIFIED|RECONCILIATION/.test(status);
  const isSuccessful = succeeded(status);
  const writable = canWrite(workspace);
  const projectId = current?.project?.id ?? current?.projectId;
  const address = webUrl(current?.previewUrl ?? current?.url);
  const askSync = writable && needsReconcile && !live;
  const askRetry = writable && status === "FAILED";
  return <>
    <Header title="发布详情" description={current?.project?.name ?? current?.target?.name} eyebrow={<Link className="back-link" href={releaseRecordsPath}><ArrowLeft size={15} />发布记录</Link>} actions={
      current && <button className="button secondary" onClick={result.reload} disabled={result.loading}><RefreshCw size={16} />刷新</button>
    } />
    <Problem message={result.error ?? failure} retry={result.error ? result.reload : undefined} />
    {!current ? result.loading && <Loading /> : <div className="page-columns release-detail">
      <div className="page-column">
        <section className="panel release-summary">
          <div className="release-summary-top">
            <span className={"release-state-icon " + (isSuccessful ? "good" : live ? "live" : needsReconcile ? "warning" : "neutral")}>{isSuccessful ? <CheckCircle2 size={27} /> : live ? <LoaderCircle size={27} className="spin" /> : needsReconcile ? <Clock3 size={27} /> : <TriangleAlert size={27} />}</span>
            <div><Status value={deploymentStatus(current)} /><h2>{isSuccessful ? "发布已验证" : live && needsReconcile ? "后台正在自动核对" : live ? "发布任务处理中" : needsReconcile ? "等待远程状态核对" : "任务已结束"}</h2>
              {(current.errorMessage || live) && <p>{current.errorMessage ?? "状态与日志会自动刷新。"}</p>}{current.errorCode && <code>{current.errorCode}</code>}</div>
          </div>
          {(askSync || askRetry) && <div className="inline-actions">
            {askSync && <button className="button primary" onClick={() => void act("sync")} disabled={Boolean(busy)}><RefreshCw size={16} />同步远程状态</button>}
            {askRetry && <button className="button primary" onClick={() => void act("retry")} disabled={Boolean(busy)}><TimerReset size={16} />重试发布</button>}
          </div>}
          {notice && <div className="notice good" role="status"><CheckCircle2 size={17} />{notice}</div>}
        </section>
        <section className="panel log-panel"><SectionHead title="发布日志" action={(live || logs.length > 0) && <div className="inline-actions">
          {live && <span className="live-indicator"><Radio size={16} />实时更新</span>}
          {logs.length > 0 && <><button className="button secondary compact" onClick={() => void copyLogs()}><Copy size={15} />复制日志</button>
            <button className="button secondary compact" onClick={downloadLogs}><Download size={15} />下载日志</button></>}
          {logCopy === "copied" && <span role="status" aria-label="日志复制结果" className="muted">已复制</span>}
        </div>} />
          {logCopy === "failed" && <Problem message="复制日志失败。请使用下载日志。" />}
          {logs.length ? <ol className="logs" aria-label="发布日志">{logs.map((log, index) => <li key={log.id ?? index}><time>{formatDate(log.createdAt)}</time><span className={"log-level " + (log.level?.toLowerCase() ?? "")}>{log.level ?? "INFO"}</span>{log.stage && <span className="log-stage">{log.stage}</span>}<span className="log-message">{log.message}</span></li>)}</ol> :
            <Empty title={live ? "等候发布日志" : "暂无发布日志"} icon={FileTerminal} />}
        </section>
      </div>
      <aside className="page-column" aria-label="托管和任务信息">
        <section className="panel form-panel"><SectionHead title="托管结果" />
          <dl className="release-facts">
            <div><dt>托管平台</dt><dd><ProviderLabel provider={current.provider ?? current.target?.provider} /></dd></div>
            {(current.target?.name || current.targetId) && <div><dt>托管目标</dt><dd>{current.target?.name ?? <code>{current.targetId}</code>}</dd></div>}
            {current.mode && <div><dt>发布模式</dt><dd>{current.mode === "PREVIEW" ? "预览发布" : current.mode === "PRODUCTION" ? "正式发布" : current.mode}</dd></div>}
            {current.actualMode && current.actualMode !== current.mode && <div><dt>托管平台实际环境</dt><dd>{current.actualMode === "PRODUCTION" ? "正式环境" : "预览环境"}</dd></div>}
            <UnifiedReleaseAddress link={publicLink.data} />
            <div><dt>{current.previewUrl ? "预览地址" : "公开地址"}</dt><dd>{address ? <>
              <span className="release-address">{new URL(address).hostname}</span><External url={address}>访问站点</External>
            </> : "—"}</dd></div>
          </dl>
          {isSuccessful && !current.previewUrl && !current.url && <div className="inline-actions">
            <button className="button secondary" onClick={() => void issueAccess()} disabled={Boolean(busy)}>{busy === "access" ? "正在获取…" : issuedAccess ? "重新获取访问链接" : "获取访问链接"}</button>
            {issuedAccess && <External url={issuedAccess.url}>{issuedAccess.temporary ? "打开临时访问链接" : "访问站点"}</External>}
          </div>}
        </section>
        <section className="panel form-panel"><SectionHead title="部署信息" />
          <dl className="release-facts">
            <div><dt>版本</dt><dd>{current.version?.number ? "v" + current.version.number : current.versionId ?? "—"}</dd></div>
            <div><dt>本地任务编号</dt><dd><code>{current.id}</code></dd></div>
            <div><dt>远程部署编号</dt><dd><code>{current.remoteDeploymentId ?? "—"}</code></dd></div>
            <div><dt>远程版本编号</dt><dd><code>{current.remoteVersionId ?? "—"}</code></dd></div>
            <div><dt>提交时间</dt><dd>{formatDate(current.createdAt)}</dd></div>
            {current.finishedAt && <div><dt>完成时间</dt><dd>{formatDate(current.finishedAt)}</dd></div>}
            {current.verifiedAt && <div><dt>验证时间</dt><dd>{formatDate(current.verifiedAt)}</dd></div>}
          </dl>
          {(current.batchId || projectId || (writable && isSuccessful && current.versionId && current.mode !== "PREVIEW")) && <div className="inline-actions section-divider">
            {projectId && <Go href={"/projects/" + projectId}>查看项目<ArrowUpRight size={15} /></Go>}
            {current.batchId && <Go href={"/deployments/batch/" + current.batchId}>查看批次</Go>}
            {writable && isSuccessful && current.versionId && current.mode !== "PREVIEW" && <button className="button secondary" onClick={() => setConfirmRollback(true)} disabled={Boolean(busy)}><RotateCcw size={16} />回滚到此版本</button>}
          </div>}
          {confirmRollback && <div className="confirm-box" role="group" aria-label="确认回滚"><p>将此托管目标回滚到当前记录关联的版本？</p><div className="inline-actions">
            <button className="button secondary" onClick={() => setConfirmRollback(false)} disabled={Boolean(busy)}>取消</button><button className="button primary" onClick={() => void act("rollback")} disabled={Boolean(busy)}>确认回滚</button>
          </div></div>}
        </section>
      </aside>
    </div>}
  </>;
}
