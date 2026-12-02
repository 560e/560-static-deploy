"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Activity, ArrowLeft, ArrowUpRight, CheckCircle2, Clock3, Copy, Download, FileTerminal, LoaderCircle, Radio, RefreshCw, RotateCcw, Search, TimerReset, TriangleAlert } from "lucide-react";
import { useCallback, useState } from "react";
import { api, errorText, items, useDeploymentUpdates, useResource } from "../lib/api";
import { canWrite, formatDate, providerNames, succeeded, terminal, webUrl, type Batch, type Deployment, type DeploymentLog, type Project, type Workspace } from "../lib/models";
import { Empty, External, Go, Header, Loading, NewRelease, Problem, ProviderLabel, SectionHead, Status } from "./ui";

export function DeploymentTable({ deployments, projects }: { deployments: Deployment[]; projects?: Project[] }) {
  return <div className="table-scroll"><table className="data-table">
    <thead><tr><th>项目 / 版本</th><th>托管平台</th><th>状态</th><th>提交时间</th><th><span className="sr-only">详情</span></th></tr></thead>
    <tbody>{deployments.map(deploy => {
      const name = deploy.project?.name ?? projects?.find(project => project.id === deploy.projectId)?.name ?? deploy.target?.name ?? "静态项目";
      return <tr key={deploy.id}><td><Link className="table-title" href={"/deployments/" + deploy.id}>{name}</Link><small>{deploy.version?.number ? "v" + deploy.version.number : deploy.id.slice(0, 12)}</small></td>
        <td><ProviderLabel provider={deploy.provider ?? deploy.target?.provider} /></td><td><Status value={deploy.status} /></td><td className="nowrap muted">{formatDate(deploy.createdAt)}</td><td><Link className="icon-button" href={"/deployments/" + deploy.id} aria-label={"查看 " + name + " 发布详情"}><ArrowUpRight size={17} /></Link></td>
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
  const [filter, setFilter] = useState("all");
  const [provider, setProvider] = useState("all");
  const isRunning = result.data?.deployments.some(value => !terminal(value.status)) ?? false;
  useDeploymentUpdates(workspace.id, result.reload, isRunning);
  const deployments = result.data?.deployments.filter(deployment => {
    const project = result.data?.projects.find(project => project.id === deployment.projectId);
    const text = [deployment.id, deployment.project?.name ?? project?.name, deployment.remoteDeploymentId, deployment.target?.name, deployment.url].join(" ").toLowerCase();
    return text.includes(query.trim().toLowerCase()) && (provider === "all" || deployment.provider === provider) &&
      (filter === "all" || (filter === "succeeded" && succeeded(deployment.status)) || (filter === "active" && !terminal(deployment.status)) || (filter === "attention" && terminal(deployment.status) && !succeeded(deployment.status)));
  });
  return <>
    <Header title="发布记录" description="查看任务状态、独立托管结果和发布日志。" actions={canWrite(workspace) && <NewRelease />} />
    <div className="toolbar"><label className="search"><Search size={17} /><input type="search" aria-label="搜索发布记录" placeholder="搜索项目或部署编号" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <select className="select-control" aria-label="发布状态" value={filter} onChange={event => setFilter(event.target.value)}><option value="all">全部状态</option><option value="active">进行中</option><option value="succeeded">已成功</option><option value="attention">待处理</option></select>
      <select className="select-control" aria-label="发布平台" value={provider} onChange={event => setProvider(event.target.value)}><option value="all">全部平台</option>{Object.entries(providerNames).map(([id, name]) => <option value={id} key={id}>{name}</option>)}</select>
      <button className="button secondary" onClick={result.reload} disabled={result.loading}><RefreshCw size={16} />刷新</button>
    </div>
    <Problem message={result.error} retry={result.reload} />
    <section className="panel">{deployments?.length ? <DeploymentTable deployments={deployments} projects={result.data?.projects} /> :
      result.loading ? <Loading /> : result.data && <Empty title={query || filter !== "all" || provider !== "all" ? "没有匹配的发布任务" : "暂无发布记录"} icon={Activity} action={!(query || filter !== "all" || provider !== "all") && canWrite(workspace) && <NewRelease />} />}</section>
  </>;
}

export function BatchDetail({ workspace, id }: { workspace: Workspace; id: string }) {
  const load = useCallback(async (signal: AbortSignal) => {
    const [batch, projects] = await Promise.all([api<Batch>("/deployment-batches/" + encodeURIComponent(id), workspace.id, { signal }), items<Project>("/projects", workspace.id, signal)]);
    return { batch, projects };
  }, [id, workspace.id]);
  const result = useResource(["batch-detail", workspace.id, id], load);
  const active = result.data?.batch.deployments.some(value => !terminal(value.status)) ?? false;
  useDeploymentUpdates(workspace.id, result.reload, active);
  const successes = result.data?.batch.deployments.filter(value => succeeded(value.status)).length;
  return <>
    <Header title="发布批次" description={result.data && "已验证 " + successes + " / " + result.data.batch.deployments.length + " 个托管目标。"} eyebrow={<Link className="back-link" href="/deployments"><ArrowLeft size={15} />发布记录</Link>} actions={<button className="button secondary" onClick={result.reload} disabled={result.loading}><RefreshCw size={16} />刷新</button>} />
    <Problem message={result.error} retry={result.reload} />
    {!result.data ? result.loading && <Loading /> : <section className="panel dash-panel"><SectionHead title="各托管目标" action={<Status value={result.data.batch.status} />} />
      <DeploymentTable deployments={result.data.batch.deployments} projects={result.data.projects} /></section>}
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
  const live = Boolean(current && (!terminal(current.status) || (current.status === "UNKNOWN" && current.finishedAt === null)));
  useDeploymentUpdates(workspace.id, result.reload, live, id);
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
  return <>
    <Header title="发布详情" description={current?.project?.name ?? current?.target?.name} eyebrow={<Link className="back-link" href="/deployments"><ArrowLeft size={15} />发布记录</Link>} actions={
      current && <><button className="button secondary" onClick={result.reload} disabled={result.loading}><RefreshCw size={16} />刷新</button>{current.batchId && <Go href={"/deployments/batch/" + current.batchId}>查看批次</Go>}{projectId && <Go href={"/projects/" + projectId}>查看项目<ArrowUpRight size={15} /></Go>}</>
    } />
    <Problem message={result.error ?? failure} retry={result.error ? result.reload : undefined} />
    {!current ? result.loading && <Loading /> : <>
      <section className="panel release-summary"><div className="release-summary-top">
        <span className={"release-state-icon " + (isSuccessful ? "good" : needsReconcile ? "warning" : live ? "live" : "neutral")}>{isSuccessful ? <CheckCircle2 size={27} /> : live ? <LoaderCircle size={27} className="spin" /> : needsReconcile ? <Clock3 size={27} /> : <TriangleAlert size={27} />}</span>
        <div><Status value={current.status} /><h2>{isSuccessful ? "发布已验证" : live ? "发布任务处理中" : needsReconcile ? "等待远程状态核对" : "任务已结束"}</h2><p>{current.errorMessage ?? (live ? "状态与日志会自动刷新。" : "查阅托管平台结果与发布日志。")}</p>{current.errorCode && <code>{current.errorCode}</code>}</div>
      </div><div className="inline-actions">
        {writable && needsReconcile && !live && <button className="button primary" onClick={() => void act("sync")} disabled={Boolean(busy)}><RefreshCw size={16} />同步远程状态</button>}
        {writable && status === "FAILED" && <button className="button primary" onClick={() => void act("retry")} disabled={Boolean(busy)}><TimerReset size={16} />重试发布</button>}
        {writable && isSuccessful && current.versionId && current.mode !== "PREVIEW" && <button className="button secondary" onClick={() => setConfirmRollback(true)} disabled={Boolean(busy)}><RotateCcw size={16} />回滚到此版本</button>}
        {(current.previewUrl || current.url) && <External url={current.previewUrl ?? current.url}>访问站点</External>}
        {isSuccessful && !current.previewUrl && !current.url && <button className="button secondary" onClick={() => void issueAccess()} disabled={Boolean(busy)}>{busy === "access" ? "正在获取…" : issuedAccess ? "重新获取访问链接" : "获取访问链接"}</button>}
        {issuedAccess && <External url={issuedAccess.url}>{issuedAccess.temporary ? "打开临时访问链接" : "访问站点"}</External>}
      </div></section>
      {notice && <div className="notice good" role="status"><CheckCircle2 size={17} />{notice}</div>}
      {confirmRollback && <div className="confirm-box" role="group" aria-label="确认回滚"><p>将此托管目标回滚到当前记录关联的版本？</p><div className="inline-actions">
        <button className="button secondary" onClick={() => setConfirmRollback(false)} disabled={Boolean(busy)}>取消</button><button className="button primary" onClick={() => void act("rollback")} disabled={Boolean(busy)}>确认回滚</button>
      </div></div>}
      <section className="panel form-panel"><SectionHead title="部署信息" action={<ProviderLabel provider={current.provider ?? current.target?.provider} />} />
        <dl className="info-grid deploy-info">
          <div><dt>本地任务编号</dt><dd><code>{current.id}</code></dd></div><div><dt>远程部署编号</dt><dd><code>{current.remoteDeploymentId ?? "—"}</code></dd></div>
          <div><dt>版本</dt><dd>{current.version?.number ? "v" + current.version.number : current.versionId ?? "—"}</dd></div><div><dt>远程版本编号</dt><dd><code>{current.remoteVersionId ?? "—"}</code></dd></div>
          <div><dt>提交时间</dt><dd>{formatDate(current.createdAt)}</dd></div><div><dt>{current.previewUrl ? "预览地址" : "公开地址"}</dt><dd><External url={current.previewUrl ?? current.url} /></dd></div>
        </dl>
      </section>
      <section className="panel log-panel"><SectionHead title="发布日志" action={(live || logs.length > 0) && <div className="inline-actions">
        {live && <span className="live-indicator"><Radio size={16} />实时更新</span>}
        {logs.length > 0 && <><button className="button secondary compact" onClick={() => void copyLogs()}><Copy size={15} />复制日志</button>
          <button className="button secondary compact" onClick={downloadLogs}><Download size={15} />下载日志</button></>}
        {logCopy === "copied" && <span role="status" aria-label="日志复制结果" className="muted">已复制</span>}
      </div>} />
        {logCopy === "failed" && <Problem message="复制日志失败。请使用下载日志。" />}
        {logs.length ? <ol className="logs" aria-label="发布日志">{logs.map((log, index) => <li key={log.id ?? index}><time>{formatDate(log.createdAt)}</time><span className={"log-level " + (log.level?.toLowerCase() ?? "")}>{log.level ?? "INFO"}</span>{log.stage && <span className="log-stage">{log.stage}</span>}<span>{log.message}</span></li>)}</ol> :
          <Empty title={live ? "等候发布日志" : "暂无发布日志"} icon={FileTerminal} />}
      </section>
    </>}
  </>;
}
