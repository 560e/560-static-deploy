"use client";

import { Layers3, Plus } from "lucide-react";
import { type FormEvent, useState } from "react";
import { ApiError, api, errorText } from "../lib/api";
import { roleNames, type Workspace } from "../lib/models";
import { Button } from "./button";
import { Field, Problem, SectionHead } from "./ui";

export type WorkspaceManagementProps = {
  workspaces: Workspace[];
  activeWorkspaceId?: string;
  onCreated(workspace: Workspace): void;
  onSwitch(workspaceId: string): void;
};

export function WorkspaceManagement({ workspaces, activeWorkspaceId, onCreated, onSwitch }: WorkspaceManagementProps) {
  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [createdName, setCreatedName] = useState("");

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const fields = new FormData(event.currentTarget);
    const name = String(fields.get("name") ?? "").trim();
    const slug = String(fields.get("slug") ?? "").trim();
    if (!name) {
      setError("请输入工作空间名称。");
      return;
    }
    setSaving(true);
    setError("");
    setCreatedName("");
    try {
      const created = await api<Pick<Workspace, "id" | "name">>("/workspaces", undefined, { body: { name, slug } });
      onCreated({ id: created.id, name: created.name, role: "ADMIN" });
      setCreatedName(created.name);
      setShowForm(false);
    } catch (failure) {
      setError(failure instanceof ApiError && failure.status === 409 ? "工作空间标识已被使用，请换一个。" : errorText(failure));
    } finally {
      setSaving(false);
    }
  }

  return <section className="panel form-panel" aria-label="工作空间管理">
    <SectionHead title="工作空间管理" description="创建工作空间，或切换到你已加入的空间。"
      action={<Button aria-expanded={showForm} disabled={saving} onClick={() => {
        setShowForm(open => !open);
        setError("");
        setCreatedName("");
      }}><Plus size={16} />新建工作空间</Button>} />
    {showForm && <form className="stack" onSubmit={create}>
      <fieldset className="field-group" disabled={saving}>
        <legend>新建工作空间</legend>
        <div className="field-group-body">
          <div className="form-columns">
            <Field label="工作空间名称"><input name="name" required maxLength={120} placeholder="产品设计" /></Field>
            <Field label="工作空间标识" help="使用小写字母、数字和连字符，标识必须唯一。">
              <input name="slug" required maxLength={49} autoCapitalize="none" spellCheck={false} placeholder="product-design"
                pattern={String.raw`[a-z0-9](?:[a-z0-9\-]{0,47}[a-z0-9])?`} />
            </Field>
          </div>
          <Problem message={error} />
          <div className="form-actions">
            <Button type="submit" variant="primary" disabled={saving}>{saving ? "正在创建…" : "创建工作空间"}</Button>
            <Button onClick={() => { setShowForm(false); setError(""); }} disabled={saving}>取消</Button>
          </div>
        </div>
      </fieldset>
    </form>}
    {createdName && <div className="notice good" role="status">已创建工作空间「{createdName}」</div>}
    {workspaces.length > 0 && <div className="detail-list" role="list" aria-label="已加入的工作空间">
      {workspaces.map(workspace => <div className="member-row" role="listitem" key={workspace.id}>
        <span className="item-icon"><Layers3 size={16} aria-hidden="true" /></span>
        <span><strong>{workspace.name}</strong><small>{roleNames[workspace.role] ?? workspace.role}</small></span>
        {workspace.id === activeWorkspaceId ? <span className="muted">当前空间</span> : <Button size="compact"
          aria-label={"切换到 " + workspace.name} onClick={() => onSwitch(workspace.id)}>切换</Button>}
      </div>)}
    </div>}
  </section>;
}
