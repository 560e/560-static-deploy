"use client";

import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { GitBranch, RefreshCw } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { api, errorText, items, useResource } from "../lib/api";
import { canWrite, formatDate, providerNames, type Account, type Project, type Provider, type Target, type Version, type Workspace } from "../lib/models";
import { GitHubArchive } from "./github-archive";
import { Empty, External, Field, Loading, Problem, ProviderMark, SectionHead } from "./ui";

const modeLabels = { PREVIEW: "预览", PRODUCTION: "正式发布" };
const syncLabels = { NOT_RUN: "尚未同步", SYNCING: "正在同步", UNCHANGED: "提交未变化", QUEUED: "发布已入队", FAILED: "同步失败" };

type SourceSettings = {
  owner: string;
  repository: string;
  ref: string;
  directory: string;
  targetIds: string[];
  mode: keyof typeof modeLabels;
  autoSync: boolean;
};
type Source = SourceSettings & {
  id: string;
  hasToken: boolean;
  lastStatus: keyof typeof syncLabels;
  lastErrorCode: string | null;
  lastCommitSha: string | null;
  lastVersionId: string | null;
  lastBatchId: string | null;
  lastSyncAt: string | null;
  nextSyncAt: string | null;
};
type SourceResponse = { source: Source | null };
type SourceUpdate = SourceSettings & { token?: string | null; confirmProduction?: string };
type SourceDraft = SourceSettings & { token: string; removeToken: boolean; confirmProduction: string };
type Action = "save" | "sync" | "remove";

function sourceDraft(source: Source | null): SourceDraft {
  return {
    owner: source?.owner ?? "", repository: source?.repository ?? "", ref: source?.ref ?? "main", directory: source?.directory ?? ".",
    targetIds: source?.targetIds ?? [], mode: source?.mode ?? "PREVIEW", autoSync: source?.autoSync ?? false,
    token: "", removeToken: false, confirmProduction: "",
  };
}

function targetName(target: Target) {
  return target.name ?? target.remoteProjectId ?? target.id;
}

export function GitHubSource({ workspace, project, targets, versions, reloadProject }: {
  workspace: Workspace; project: Project; targets: Target[]; versions: Version[]; reloadProject(): void;
}) {
  const queryClient = useQueryClient();
  const queryKey = ["github-source", workspace.id, project.id];
  const path = "/projects/" + encodeURIComponent(project.id) + "/github-source";
  const result = useQuery({
    queryKey, queryFn: ({ signal }) => api<SourceResponse>(path, workspace.id, { signal }),
    refetchInterval: query => query.state.data?.source?.autoSync || query.state.data?.source?.lastStatus === "SYNCING" ? 15_000 : false,
  });
  const source = result.data?.source;
  const [busy, setBusy] = useState<Action | null>(null);
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState("");
  const writable = canWrite(workspace) && !project.archivedAt;

  async function mutate(action: Action, update?: SourceUpdate) {
    setBusy(action);
    setFailure("");
    setNotice("");
    try {
      let response: SourceResponse = { source: null };
      if (action === "remove") await api(path, workspace.id, { method: "DELETE" });
      else if (action === "sync") response = await api<SourceResponse>(path + "/sync", workspace.id, { method: "POST" });
      else response = await api<SourceResponse>(path, workspace.id, { method: "PUT", body: update });
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, response);
      if (action === "sync") reloadProject();
      setNotice(action === "save" ? "GitHub 配置已保存。" : action === "remove" ? "GitHub 配置已移除。" : "GitHub 同步已完成。");
      return response.source;
    } catch (error) {
      setFailure(errorText(error));
      if (action === "sync") void result.refetch();
    } finally {
      setBusy(null);
    }
  }

  return <div className="page-columns equal-columns project-github-layout">
    <section className="panel form-panel" aria-label="GitHub 源配置">
      <SectionHead title="GitHub 源配置" description="读取仓库中已生成的静态文件，创建版本并提交发布。" action={<GitBranch size={20} />} />
      <Problem message={result.error ? errorText(result.error) : undefined} retry={() => void result.refetch()} />
      <Problem message={failure} />
      {notice && <div className="notice good" role="status">{notice}</div>}
      {result.isPending ? <Loading label="正在读取 GitHub 配置" /> : source !== undefined && (writable
        ? <SourceForm key={source?.id ?? "new"} workspace={workspace} project={project} targets={targets} source={source} busy={busy} mutate={mutate} />
        : source ? <SourceSummary source={source} targets={targets} /> : <Empty title="尚未配置 GitHub 源" icon={GitBranch} />)}
    </section>
    <div className="page-column">
      {source && <SyncStatus source={source} versions={versions} refresh={() => void result.refetch()} refreshing={result.isFetching} />}
      <GitHubArchive key={project.id} workspace={workspace} project={project} versions={versions} />
    </div>
  </div>;
}

function SourceForm({ workspace, project, targets, source, busy, mutate }: {
  workspace: Workspace; project: Project; targets: Target[]; source: Source | null; busy: Action | null;
  mutate(action: Action, update?: SourceUpdate): Promise<Source | null | undefined>;
}) {
  const catalog = useResource(["github-target-options", workspace.id], async signal => {
    const [providers, accounts] = await Promise.all([
      items<Provider>("/providers", workspace.id, signal), items<Account>("/provider-accounts", workspace.id, signal),
    ]);
    return { providers, accounts };
  });
  const [confirmRemove, setConfirmRemove] = useState(false);
  const { register, handleSubmit, reset, setValue, watch, formState: { isDirty } } = useForm<SourceDraft>({ defaultValues: sourceDraft(source) });
  const mode = watch("mode");
  const selected = watch("targetIds");
  const removeToken = watch("removeToken");
  const production = mode === "PRODUCTION";
  const productionConfirmed = watch("confirmProduction") === project.slug;
  const unavailable = selected.filter(id => !targets.some(target => target.id === id));
  const options = targets.map(target => {
    const provider = catalog.data?.providers.find(item => item.id === target.provider);
    const account = catalog.data?.accounts.find(item => item.id === target.accountId);
    const reason = target.remoteState !== "ACTIVE" || !account?.enabled ? "托管目标或账户不可用"
      : !provider?.available || provider.capabilities?.[production ? "production" : "preview"] !== true ? "不支持所选发布模式" : undefined;
    return { target, reason };
  });
  const ready = Boolean(catalog.data) && selected.length > 0 && selected.length <= 20 && !unavailable.length &&
    !options.some(({ target, reason }) => reason && selected.includes(target.id));
  const syncing = source?.lastStatus === "SYNCING";
  const frozen = Boolean(busy) || syncing;

  function toggleTarget(id: string, checked: boolean) {
    setValue("targetIds", checked ? [...selected, id] : selected.filter(value => value !== id), { shouldDirty: true });
  }

  const submit = handleSubmit(async ({ owner, repository, ref, directory, targetIds, mode, autoSync, token, removeToken, confirmProduction }) => {
    if (!ready || frozen || (production && !productionConfirmed)) return;
    const updated = await mutate("save", {
      owner: owner.trim(), repository: repository.trim(), ref: ref.trim() || "main", directory: directory.trim() || ".", targetIds, mode, autoSync,
      ...(production && { confirmProduction }), ...(removeToken ? { token: null } : token.trim() ? { token: token.trim() } : {}),
    });
    if (updated) reset(sourceDraft(updated));
  });

  return <form className="stack" onSubmit={submit}>
    <fieldset className="field-group"><legend>源仓库</legend><div className="field-group-body">
      <div className="form-columns">
        <Field label="仓库所有者" help="GitHub 用户名或组织名称。"><input {...register("owner")} required maxLength={100} placeholder="例如 octocat" disabled={frozen} /></Field>
        <Field label="仓库名称"><input {...register("repository")} required maxLength={100} placeholder="例如 website" disabled={frozen} /></Field>
        <Field label="Git 引用" help="可以填写分支、标签或提交 SHA。"><input {...register("ref")} required maxLength={256} disabled={frozen} /></Field>
        <Field label="静态目录" help="目录中需要有 index.html。填写 . 使用仓库根目录。"><input {...register("directory")} maxLength={220} disabled={frozen} /></Field>
      </div>
      <Field label="GitHub 只读令牌" help={source?.hasToken ? "留空保留当前仓库的令牌，输入新令牌可替换。" : "读取私有仓库时填写具有仓库内容读取权限的令牌。"}>
        <input {...register("token")} type="password" autoComplete="off" maxLength={4096} disabled={frozen || removeToken} />
      </Field>
      {source?.hasToken && <div className="inline-actions"><small>已配置令牌</small><label className="inline-actions"><input {...register("removeToken")} type="checkbox" disabled={frozen} />移除已配置令牌</label></div>}
    </div></fieldset>
    <fieldset className="field-group"><legend>发布设置</legend><div className="field-group-body">
      <Field label="发布模式"><select {...register("mode")} disabled={frozen}><option value="PREVIEW">预览</option><option value="PRODUCTION">正式发布</option></select></Field>
      <div className="field" role="group" aria-label="托管目标">
      <span>托管目标</span>
      <Problem message={catalog.error} retry={catalog.reload} />
      {catalog.loading && !catalog.data && <Loading label="正在读取目标选项" />}
      {catalog.data && !options.length && !unavailable.length && <small>请先通过新建发布添加项目的托管目标。</small>}
      {catalog.data && <div className="check-list">{options.map(({ target, reason }) => {
        const checked = selected.includes(target.id);
        const name = targetName(target);
        return <label className={"compact-card check-card" + (checked ? " checked" : "")} key={target.id}>
          <input aria-label={name} type="checkbox" checked={checked} disabled={frozen || (!checked && (Boolean(reason) || selected.length >= 20))} onChange={event => toggleTarget(target.id, event.target.checked)} />
          <ProviderMark provider={target.provider} /><span><strong>{name}</strong><small>{(target.provider && providerNames[target.provider]) || "托管目标"}</small>{reason && <small>{reason}</small>}</span>
        </label>;
      })}</div>}
      {unavailable.map(id => <label className="inline-actions" key={id}><input type="checkbox" checked disabled={frozen} onChange={() => toggleTarget(id, false)} />移除已失效目标 <code>{id}</code></label>)}
      </div>
      {production && <Field label="正式发布确认" help={"输入项目标识「" + project.slug + "」以确认正式发布。"}><input {...register("confirmProduction")} required autoComplete="off" spellCheck={false} disabled={frozen} /></Field>}
      <label className="inline-actions"><input {...register("autoSync")} type="checkbox" disabled={frozen} />自动同步并发布</label>
    </div></fieldset>
    <div className="inline-actions">
      <button className="button primary" disabled={frozen || !isDirty || !ready || (production && !productionConfirmed)}>{busy === "save" ? "正在保存…" : "保存 GitHub 配置"}</button>
      {source && <>
        <button className="button secondary" type="button" disabled={frozen || isDirty || !ready || confirmRemove} onClick={() => void mutate("sync")}><RefreshCw size={16} />{busy === "sync" || syncing ? "正在同步…" : "立即同步"}</button>
        <button className="button ghost" type="button" disabled={frozen} onClick={() => setConfirmRemove(true)}>移除配置</button>
      </>}
    </div>
    {confirmRemove && <div className="confirm-box" role="group" aria-label="确认移除 GitHub 配置"><p>移除 GitHub 配置会停止自动同步，已创建的版本和发布记录会保留。</p><div className="inline-actions">
      <button className="button secondary" type="button" disabled={frozen} onClick={() => setConfirmRemove(false)}>取消</button>
      <button className="button danger-button" type="button" disabled={frozen} onClick={() => void mutate("remove")}>确认移除</button>
    </div></div>}
  </form>;
}

function SourceSummary({ source, targets }: { source: Source; targets: Target[] }) {
  return <dl className="project-properties">
    <div><dt>GitHub 仓库</dt><dd><External url={"https://github.com/" + encodeURIComponent(source.owner) + "/" + encodeURIComponent(source.repository)}>{source.owner + "/" + source.repository}</External></dd></div>
    <div><dt>Git 引用</dt><dd><code>{source.ref}</code></dd></div>
    <div><dt>静态目录</dt><dd><code>{source.directory}</code></dd></div>
    <div><dt>发布模式</dt><dd>{modeLabels[source.mode]}</dd></div>
    <div><dt>自动同步</dt><dd>{source.autoSync ? "已开启" : "已关闭"}</dd></div>
    <div><dt>GitHub 令牌</dt><dd>{source.hasToken ? "已配置令牌" : "未配置令牌"}</dd></div>
    <div><dt>托管目标</dt><dd>{source.targetIds.map(id => targets.find(target => target.id === id)?.name ?? id).join("、") || "—"}</dd></div>
  </dl>;
}

function SyncStatus({ source, versions, refresh, refreshing }: { source: Source; versions: Version[]; refresh(): void; refreshing: boolean }) {
  const version = versions.find(item => item.id === source.lastVersionId);
  return <section className="panel form-panel" aria-label="GitHub 同步状态">
    <SectionHead title="同步状态" action={<button className="button secondary compact" type="button" onClick={refresh} disabled={refreshing}><RefreshCw size={15} />刷新状态</button>} />
    <dl className="project-properties">
      <div><dt>最近结果</dt><dd>{syncLabels[source.lastStatus]}</dd></div>
      <div><dt>最近同步</dt><dd>{formatDate(source.lastSyncAt ?? undefined)}</dd></div>
      {source.autoSync && <div><dt>下次自动检查</dt><dd>{formatDate(source.nextSyncAt ?? undefined)}</dd></div>}
      <div><dt>最近提交</dt><dd><code>{source.lastCommitSha ?? "—"}</code></dd></div>
      <div><dt>产物版本</dt><dd>{version ? "v" + version.number : <code>{source.lastVersionId ?? "—"}</code>}</dd></div>
      {source.lastErrorCode && <div><dt>失败代码</dt><dd><code>{source.lastErrorCode}</code></dd></div>}
    </dl>
    {source.lastBatchId && <div><Link className="button secondary compact" href={"/deployments/batch/" + encodeURIComponent(source.lastBatchId)}>查看发布批次</Link></div>}
  </section>;
}
