"use client";

import { Activity, RefreshCw, Search, UsersRound } from "lucide-react";
import { useCallback, useState } from "react";
import { api, errorText, useResource } from "../lib/api";
import { formatDate, providerNames, statusNames, type ProviderId } from "../lib/models";
import { Empty, Field, Header, Loading, Problem, ProviderMark, SectionHead, Status } from "./ui";

type User = { id: string; name: string; email: string; active: boolean; globalAdmin: boolean; _count: { memberships: number } };
type UserPage = { items: User[]; nextCursor: string | null };
type Tasks = {
  counts: { status: string; count: number }[];
  recent: { id: string; provider: ProviderId; status: string; errorCode?: string; createdAt: string;
    project: { name: string; workspace: { name: string } } }[];
};

export function PlatformOperations() {
  const [search, setSearch] = useState("");
  const [cursor, setCursor] = useState("");
  const [selected, setSelected] = useState<User>();
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const loadUsers = useCallback((signal: AbortSignal) => {
    const query = new URLSearchParams({ limit: "20", search });
    if (cursor) query.set("cursor", cursor);
    return api<UserPage>("/platform/users?" + query, undefined, { signal });
  }, [search, cursor]);
  const loadTasks = useCallback((signal: AbortSignal) => api<Tasks>("/platform/tasks", undefined, { signal }), []);
  const users = useResource(["platform-users", search, cursor], loadUsers);
  const tasks = useResource(["platform-tasks"], loadTasks);

  async function updateUser() {
    if (!selected || confirmation !== selected.email || busy) return;
    setBusy(true); setError("");
    try {
      await api("/platform/users/" + selected.id, undefined, { method: "PATCH", body: { active: !selected.active, confirmEmail: confirmation } });
      setSelected(undefined);
      users.reload();
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }

  return <>
    <Header title="平台管理" />
    <section className="panel form-panel" aria-label="平台任务监控">
      <SectionHead title="任务监控" action={<button className="button secondary compact" disabled={tasks.loading} onClick={tasks.reload}><RefreshCw size={14} />刷新任务</button>} />
      <Problem message={tasks.error} retry={tasks.reload} />
      {tasks.loading && !tasks.data && <Loading />}
      {!!tasks.data?.counts.length && <dl className="info-grid">{tasks.data.counts.map(({ status, count }) => <div key={status}>
        <dt>{statusNames[status] ?? status}</dt><dd>{count.toLocaleString("zh-CN")}</dd></div>)}</dl>}
      {tasks.data && (tasks.data.recent.length ? <div className="detail-list">{tasks.data.recent.map(task => <div key={task.id} className="member-row">
        <ProviderMark provider={task.provider} />
        <span><strong>{task.project.name}</strong><small><span>{providerNames[task.provider] ?? task.provider}</span> · {task.project.workspace.name} · {formatDate(task.createdAt)}{task.errorCode ? " · " + task.errorCode : ""}</small></span>
        <Status value={task.status} />
      </div>)}</div> : <Empty title="暂无发布任务" icon={Activity} />)}
    </section>
    <section className="panel form-panel" aria-label="平台用户管理">
      <SectionHead title="用户管理" />
      <form className="toolbar" onSubmit={event => {
        event.preventDefault(); setCursor(""); setSelected(undefined);
        setSearch(String(new FormData(event.currentTarget).get("search") ?? "").trim());
      }}>
        <label className="search"><Search size={17} /><input type="search" name="search" aria-label="搜索平台用户" placeholder="姓名或邮箱" maxLength={120} /></label>
        <button className="button secondary">搜索</button>
      </form>
      <Problem message={users.error ?? error} retry={users.error ? users.reload : undefined} />
      {users.loading && !users.data && <Loading />}
      {users.data && (users.data.items.length ? <div className="detail-list">{users.data.items.map(user => <div key={user.id} className="member-row">
        <span className="item-icon"><UsersRound size={17} /></span><span><strong>{user.name || user.email}</strong><small>{user.email} · {user._count.memberships} 个工作空间{user.globalAdmin && " · 平台管理员"}</small></span>
        <div className="inline-actions"><Status value={user.active ? "ACTIVE" : "DISABLED"} />{!user.globalAdmin && <button className="button secondary compact" disabled={busy} onClick={() => {
          setConfirmation(""); setError(""); setSelected(user);
        }}>{user.active ? "停用" : "启用"}</button>}</div>
      </div>)}</div> : <Empty title="没有匹配的用户" icon={UsersRound} />)}
      {selected && <div className="confirm-box stack"><Field label={selected.active ? "确认停用用户" : "确认启用用户"} help={"输入 " + selected.email + " 确认。"}>
        <input type="email" value={confirmation} autoComplete="off" disabled={busy} onChange={event => setConfirmation(event.target.value.trim().toLowerCase())} />
      </Field><div className="inline-actions"><button className="button secondary" disabled={busy} onClick={() => setSelected(undefined)}>取消</button>
        <button className={"button " + (selected.active ? "danger-button" : "primary")} disabled={busy || confirmation !== selected.email} onClick={() => void updateUser()}>{selected.active ? "确认停用" : "确认启用"}</button></div></div>}
      {(cursor || users.data?.nextCursor) && <div className="inline-actions">
        {cursor && <button className="button secondary compact" onClick={() => setCursor("")}>回到第一页</button>}
        {users.data?.nextCursor && <button className="button secondary compact" onClick={() => setCursor(users.data!.nextCursor!)}>下一页</button>}
      </div>}
    </section>
  </>;
}
