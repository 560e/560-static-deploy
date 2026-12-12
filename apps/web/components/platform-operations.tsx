"use client";

import { Activity, RefreshCw, Search, UsersRound } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, errorText, useResource } from "../lib/api";
import { formatDate, providerNames, statusNames, type ProviderId } from "../lib/models";
import { WorkspaceManagement, type WorkspaceManagementProps } from "./workspace-management";
import { Empty, Field, Header, Loading, Problem, ProviderMark, SectionHead, Status } from "./ui";

type User = { id: string; name: string; email: string; active: boolean; globalAdmin: boolean; _count: { memberships: number } };
type UserPage = { items: User[]; nextCursor: string | null };
type Tasks = {
  counts: { status: string; count: number }[];
  recent: { id: string; provider: ProviderId; status: string; errorCode?: string; createdAt: string;
    project: { name: string; workspace: { name: string } } }[];
};

export function PlatformOperations(workspaceManagement: WorkspaceManagementProps) {
  const [search, setSearch] = useState("");
  const [cursor, setCursor] = useState("");
  const [selected, setSelected] = useState<User>();
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [taskStatus, setTaskStatus] = useState("");
  const loadUsers = useCallback((signal: AbortSignal) => {
    const query = new URLSearchParams({ limit: "20", search });
    if (cursor) query.set("cursor", cursor);
    return api<UserPage>("/platform/users?" + query, undefined, { signal });
  }, [search, cursor]);
  const loadTasks = useCallback((signal: AbortSignal) => api<Tasks>("/platform/tasks", undefined, { signal }), []);
  const users = useResource(["platform-users", search, cursor], loadUsers);
  const tasks = useResource(["platform-tasks"], loadTasks);
  const latestUser = selected && users.data?.items.find(user => user.id === selected.id);
  const pending = selected && latestUser && !latestUser.globalAdmin &&
    latestUser.active === selected.active && latestUser.email === selected.email ? selected : undefined;
  const recent = tasks.data?.recent ?? [];
  const recentStatuses = [...new Set(recent.map(task => task.status))];
  if (taskStatus && !recentStatuses.includes(taskStatus)) recentStatuses.push(taskStatus);
  const visibleTasks = taskStatus ? recent.filter(task => task.status === taskStatus) : recent;

  useEffect(() => {
    if (!selected || pending) return;
    setSelected(undefined);
    setConfirmation("");
    setError("用户信息已更新，请重新选择操作。");
  }, [selected, pending]);

  function closeConfirmation() {
    setSelected(undefined);
    setConfirmation("");
    setError("");
  }

  function changePage(next: string) {
    closeConfirmation();
    setCursor(next);
  }

  async function updateUser() {
    if (!pending || confirmation !== pending.email || busy || users.loading) return;
    setBusy(true); setError("");
    try {
      await api("/platform/users/" + pending.id, undefined, { method: "PATCH", body: { active: !pending.active, confirmEmail: confirmation } });
      closeConfirmation();
      users.reload();
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }

  return <>
    <Header title="平台管理" description="管理工作空间，查看发布任务和用户访问权限。" />
    <WorkspaceManagement {...workspaceManagement} />
    {tasks.data && <section className="stack" aria-label="全部任务统计">
      <SectionHead title="全部任务统计" />
      <dl className="platform-counter-grid">
        <div className="compact-card platform-counter total">
          <dt>累计发布任务</dt><dd>{tasks.data.counts.reduce((total, item) => total + item.count, 0).toLocaleString("zh-CN")}</dd>
        </div>
        {tasks.data.counts.map(({ status, count }) => <div className="compact-card platform-counter" key={status}>
          <dt><Status value={status} /></dt><dd>{count.toLocaleString("zh-CN")}</dd>
        </div>)}
      </dl>
    </section>}
    <div className="page-columns">
      <section className="panel form-panel" aria-label="平台任务监控">
        <SectionHead title="任务监控" description="查看近期发布及其托管目标。" action={<button className="button secondary compact" disabled={tasks.loading} onClick={tasks.reload}><RefreshCw size={14} />刷新任务</button>} />
        <Problem message={tasks.error} retry={tasks.reload} />
        {tasks.loading && !tasks.data && <Loading />}
        {tasks.data && (recent.length ? <>
          <div className="platform-task-filter">
            <select className="select-control" aria-label="筛选近期任务状态" value={taskStatus} onChange={event => setTaskStatus(event.target.value)}>
              <option value="">全部状态</option>
              {recentStatuses.map(status => <option key={status} value={status}>{statusNames[status] ?? status}</option>)}
            </select>
            <p aria-live="polite">显示 {visibleTasks.length} / {recent.length} 条近期任务</p>
          </div>
          {visibleTasks.length ? <div className="detail-list">{visibleTasks.map(task => <div key={task.id} className="member-row">
            <ProviderMark provider={task.provider} />
            <span><strong>{task.project.name}</strong><small><span>{providerNames[task.provider] ?? task.provider}</span> · {task.project.workspace.name} · {formatDate(task.createdAt)}{task.errorCode ? " · " + task.errorCode : ""}</small></span>
            <Status value={task.status} />
          </div>)}</div> : <Empty title="没有该状态的近期任务" icon={Activity} />}
        </> : <Empty title="暂无发布任务" icon={Activity} />)}
      </section>
      <section className="panel form-panel" aria-label="平台用户管理">
        <SectionHead title="用户管理" description="按姓名或邮箱查找用户并管理其登录状态。" />
        <form className="platform-user-search" onSubmit={event => {
          event.preventDefault();
          changePage("");
          setSearch(String(new FormData(event.currentTarget).get("search") ?? "").trim());
        }}>
          <label className="search"><Search size={17} /><input type="search" name="search" aria-label="搜索平台用户" placeholder="姓名或邮箱" maxLength={120} disabled={busy} /></label>
          <button className="button secondary" disabled={busy}>搜索</button>
        </form>
        <Problem message={users.error} retry={users.reload} />
        {!pending && <Problem message={error} />}
        {users.loading && !users.data && <Loading />}
        {users.data && (users.data.items.length ? <div className="detail-list platform-user-list">{users.data.items.map(user => <div key={user.id} className="platform-user-row">
          <span className="item-icon"><UsersRound size={17} /></span>
          <span><strong>{user.name || user.email}</strong><small>{user.email} · {user._count.memberships} 个工作空间{user.globalAdmin && " · 平台管理员"}</small></span>
          <div className="inline-actions platform-user-actions">
            <Status value={user.active ? "ACTIVE" : "DISABLED"} />
            {!user.globalAdmin && <button className="button secondary compact" disabled={busy} aria-expanded={pending?.id === user.id} onClick={() => {
              setConfirmation(""); setError(""); setSelected(user);
            }}>{user.active ? "停用" : "启用"}</button>}
          </div>
          {pending?.id === user.id && <fieldset className="field-group platform-user-confirmation" disabled={busy}>
            <legend>{pending.active ? "停用账号" : "启用账号"}</legend>
            <div className="field-group-body">
              <Field label={pending.active ? "确认停用用户" : "确认启用用户"} help={"输入 " + pending.email + " 确认。"}>
                <input type="email" value={confirmation} autoComplete="off" onChange={event => setConfirmation(event.target.value.trim().toLowerCase())} />
              </Field>
              <Problem message={error} />
              <div className="inline-actions">
                <button className="button secondary" onClick={closeConfirmation}>取消</button>
                <button className={"button " + (pending.active ? "danger-button" : "primary")} disabled={busy || users.loading || confirmation !== pending.email} onClick={() => void updateUser()}>{pending.active ? "确认停用" : "确认启用"}</button>
              </div>
            </div>
          </fieldset>}
        </div>)}</div> : <Empty title="没有匹配的用户" icon={UsersRound} />)}
        {(cursor || users.data?.nextCursor) && <div className="inline-actions">
          {cursor && <button className="button secondary compact" disabled={busy} onClick={() => changePage("")}>回到第一页</button>}
          {users.data?.nextCursor && <button className="button secondary compact" disabled={busy} onClick={() => changePage(users.data?.nextCursor ?? "")}>下一页</button>}
        </div>}
      </section>
    </div>
  </>;
}
