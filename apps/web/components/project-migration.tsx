"use client";

import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRightLeft, CheckCircle2 } from "lucide-react";
import { type FormEvent, useRef, useState } from "react";
import { api, errorText, items, useResource } from "../lib/api";
import { canAdmin, canWrite, formatDate, providerNames, terminal, webUrl, type Account, type Deployment, type Domain, type Project, type Provider, type Target, type Version, type Workspace } from "../lib/models";
import { Empty, External, Field, Go, Loading, Problem, ProviderLabel, SectionHead, Status } from "./ui";

type Migration = {
  id: string; fromTargetId: string; toTargetId: string; versionId: string; batchId: string; status: string;
  deploymentId?: string | null; oldUrl?: string | null; url?: string | null; verifiedAt?: string | null;
  domainHostname?: string | null; completedAt?: string | null;
};
type Source = { target: Target; versionId: string; deploymentId: string; url?: string };
type PendingRequest = { fingerprint: string; key: string; targetId?: string };

function httpsUrl(value?: string | null) {
  const link = webUrl(value);
  return link?.startsWith("https://") ? link : undefined;
}

function targetLabel(target?: Target) {
  return target?.name ?? target?.remoteProjectId ?? target?.id ?? "托管目标";
}

function versionLabel(versions: Version[], id: string) {
  const match = versions.find(version => version.id === id);
  return match ? `v${match.number}` : id;
}

export function ProjectMigration({ workspace, project, targets, versions, deployments, reloadProject, onDomains }: {
  workspace: Workspace; project: Project; targets: Target[]; versions: Version[]; deployments: Deployment[];
  reloadProject(): void; onDomains(): void;
}) {
  const queryClient = useQueryClient();
  const queryKey = ["project-migrations", workspace.id, project.id];
  const projectPath = "/projects/" + encodeURIComponent(project.id);
  const path = projectPath + "/migrations";
  const result = useQuery({
    queryKey, queryFn: ({ signal }) => items<Migration>(path, workspace.id, signal),
    refetchInterval: query => query.state.data?.some(row => !terminal(row.status) && !["READY", "COMPLETE", "OUTDATED"].includes(row.status)) ? 5_000 : false,
  });
  const writable = canWrite(workspace) && !project.archivedAt;
  const sources = targets.flatMap((target): Source[] => {
    if (target.remoteState !== "ACTIVE" || !target.provider || !target.currentDeploymentId || !target.currentVersionId) return [];
    const release = deployments.find(item => item.id === target.currentDeploymentId && item.targetId === target.id && item.versionId === target.currentVersionId);
    const url = httpsUrl(target.url ?? release?.url);
    return release?.status === "SUCCESS" && release.verifiedAt
      ? [{ target, versionId: target.currentVersionId, deploymentId: release.id, url }] : [];
  });

  async function apply(migration: Migration) {
    await queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData<Migration[]>(queryKey, (current = []) => current.some(row => row.id === migration.id)
      ? current.map(row => row.id === migration.id ? migration : row) : [migration, ...current]);
  }

  return <div className="page-columns equal-columns project-migration-layout">
    <section className="panel form-panel" aria-label="跨平台迁移">
      <SectionHead title="跨平台迁移" description="在另一托管平台发布旧站当前已验证的版本。旧站会继续运行。" action={<ArrowRightLeft size={20} />} />
      {writable && (sources.length ? <StartMigration workspace={workspace} sources={sources} versions={versions} targets={targets}
        projectPath={projectPath} onQueued={apply} reloadProject={reloadProject} /> : <Empty title="暂无可迁移的旧站" description="旧站需要有通过 HTTPS 验证的当前版本。" icon={ArrowRightLeft} />)}
    </section>
    <section className="panel form-panel" aria-label="迁移记录">
      <SectionHead title="迁移记录" action={<button type="button" className="button secondary compact" onClick={() => void result.refetch()} disabled={result.isFetching}>刷新迁移状态</button>} />
      <Problem message={result.error ? errorText(result.error) : undefined} retry={() => void result.refetch()} />
      {result.isPending && <Loading label="正在读取迁移记录" />}
      {result.data?.length ? result.data.map(migration => <MigrationRecord key={migration.id} migration={migration} targets={targets} versions={versions}
        workspace={workspace} path={path} writable={writable} onDomains={onDomains} onUpdated={apply} />) : result.data && <Empty title="暂无迁移记录" icon={ArrowRightLeft} />}
    </section>
  </div>;
}

function StartMigration({ workspace, sources, versions, targets, projectPath, onQueued, reloadProject }: {
  workspace: Workspace; sources: Source[]; versions: Version[]; targets: Target[]; projectPath: string;
  onQueued(migration: Migration): Promise<void>; reloadProject(): void;
}) {
  const catalog = useResource(["migration-accounts", workspace.id], async signal => {
    const [accounts, providers] = await Promise.all([
      items<Account>("/provider-accounts", workspace.id, signal), items<Provider>("/providers", workspace.id, signal),
    ]);
    return { accounts, providers };
  });
  const request = useRef<PendingRequest>(null);
  const [sourceId, setSourceId] = useState("");
  const [accountId, setAccountId] = useState("");
  const [targetId, setTargetId] = useState("");
  const [targetName, setTargetName] = useState("");
  const [confirmed, setConfirmed] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState("");
  const source = sources.find(candidate => candidate.target.id === sourceId) ?? sources[0];
  const accounts = catalog.data?.accounts.filter(account => account.enabled && account.credential && account.provider !== source.target.provider &&
    catalog.data?.providers.some(provider => provider.id === account.provider && provider.available && provider.capabilities?.production === true)) ?? [];
  const account = accounts.find(candidate => candidate.id === accountId);
  const existingTargets = targets.filter(target => target.remoteState === "ACTIVE" && target.accountId === account?.id && target.provider === account?.provider);
  const choice = targetId === "new" || existingTargets.some(target => target.id === targetId) ? targetId : existingTargets[0]?.id ?? "new";
  const makeTarget = choice === "new";
  const newName = targetName.trim();
  const existing = existingTargets.find(target => target.id === choice);
  const fingerprint = JSON.stringify([source.target.id, source.versionId, account?.id, choice, makeTarget ? newName : null]);
  const retrying = Boolean(request.current?.fingerprint === fingerprint && request.current.targetId);
  const explicitName = makeTarget && existingTargets.length > 0 && !retrying;
  const nameTaken = makeTarget && !retrying && existingTargets.some(target => target.name === newName);
  const ready = Boolean(account && (existing || makeTarget) && confirmed === fingerprint && !nameTaken && (!explicitName || newName));

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy || !account) return;
    setBusy(true);
    setFailure("");
    setNotice("");
    setTargetId(choice);
    try {
      if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, key: crypto.randomUUID(), targetId: existing?.id };
      const pending = request.current;
      if (!pending.targetId) {
        const target = await api<Target>(projectPath + "/targets", workspace.id, { body: { accountId: account.id, ...(newName && { name: newName }) } });
        if (target.remoteProjectId || target.currentDeploymentId) throw new Error("该标识已有托管目标。请明确选择该目标后再迁移。");
        pending.targetId = target.id;
      }
      const saved = await api<Migration>(projectPath + "/migrations", workspace.id, {
        headers: { "Idempotency-Key": pending.key }, body: { fromTargetId: source.target.id, toTargetId: pending.targetId, versionId: source.versionId },
      });
      await onQueued(saved);
      request.current = null;
      setConfirmed("");
      setNotice("迁移发布已提交。通过 HTTPS 验证后可确认迁移完成。");
      reloadProject();
    } catch (error) {
      setFailure(errorText(error));
      reloadProject();
    } finally {
      setBusy(false);
    }
  }

  return <form className="stack" onSubmit={start}>
    <fieldset className="field-group"><legend>旧站</legend><div className="field-group-body">
      <Field label="旧站托管目标"><select value={source.target.id} disabled={busy} onChange={event => { setSourceId(event.target.value); setAccountId(""); setTargetId(""); setConfirmed(""); }}>
      {sources.map(({ target }) => <option key={target.id} value={target.id}>{targetLabel(target)} · {target.provider && providerNames[target.provider]}</option>)}
    </select></Field>
    <dl className="project-properties">
      <div><dt>已验证的当前版本</dt><dd><code>{versionLabel(versions, source.versionId)}</code></dd></div>
      <div><dt>旧站地址</dt><dd>{source.url ? <External url={source.url} /> :
        <Link className="text-link" href={"/deployments/" + encodeURIComponent(source.deploymentId)}>查看旧站发布</Link>}</dd></div>
    </dl>
    </div></fieldset>
    <fieldset className="field-group"><legend>新站</legend><div className="field-group-body">
    <Problem message={catalog.error} retry={catalog.reload} />
    {catalog.loading && !catalog.data && <Loading label="正在读取可用托管账户" />}
    {catalog.data && (accounts.length ? <>
      <Field label="新站托管账户"><select value={account?.id ?? ""} required disabled={busy} onChange={event => { setAccountId(event.target.value); setTargetId(""); setTargetName(""); setConfirmed(""); }}>
        <option value="">选择另一托管平台的账户</option>{accounts.map(item => <option key={item.id} value={item.id}>{item.name} · {providerNames[item.provider]}</option>)}
      </select></Field>
      {account && <Field label="新站托管目标"><select value={choice} disabled={busy} onChange={event => { setTargetId(event.target.value); setConfirmed(""); }}>
        {existingTargets.map(target => <option key={target.id} value={target.id}>{targetLabel(target)}</option>)}
        <option value="new">新建托管目标</option>
      </select></Field>}
      {account && makeTarget && <Field label="新目标标识" help={retrying ? "重试会使用已创建的目标。" : explicitName ? "填写新的目标标识。" : "留空使用项目的默认标识。"}>
        <input value={targetName} required={explicitName} disabled={busy} maxLength={49} pattern={String.raw`[a-z0-9](?:[a-z0-9\-]{0,47}[a-z0-9])?`}
          onChange={event => { setTargetName(event.target.value); setConfirmed(""); }} />
      </Field>}
    </> : <Empty title="暂无其他托管平台的可用账户" action={<Go href="/accounts">管理托管账户</Go>} icon={ArrowRightLeft} />)}
    {existing?.currentVersionId && <div className="notice">新目标已有生产版本。提交后将在该目标发布旧站当前版本。</div>}
    {account && <label className="inline-actions"><input type="checkbox" disabled={busy} checked={confirmed === fingerprint}
      onChange={event => setConfirmed(event.target.checked ? fingerprint : "")} />我确认在新目标发布旧站当前版本</label>}
    </div></fieldset>
    <Problem message={failure || (nameTaken ? "该目标标识已存在。请选择现有目标或填写新的标识。" : undefined)} />
    {notice && <div className="notice good" role="status"><CheckCircle2 size={17} />{notice}</div>}
    {account && <div className="inline-actions"><button type="submit" className="button primary" disabled={!ready || busy}>{busy ? "正在提交…" : "开始迁移"}</button></div>}
  </form>;
}

function MigrationRecord({ migration, targets, versions, workspace, path, writable, onDomains, onUpdated }: {
  migration: Migration; targets: Target[]; versions: Version[]; workspace: Workspace; path: string; writable: boolean;
  onDomains(): void; onUpdated(migration: Migration): Promise<void>;
}) {
  const source = targets.find(target => target.id === migration.fromTargetId);
  const destination = targets.find(target => target.id === migration.toTargetId);
  const oldUrl = httpsUrl(migration.oldUrl);
  const newUrl = migration.verifiedAt ? httpsUrl(migration.url) : undefined;
  const verified = Boolean(migration.verifiedAt) && migration.status === "READY";
  return <article className="compact-card project-migration-record" aria-label="跨平台迁移记录">
    <header className="project-migration-status">
      {migration.status === "COMPLETE" ? <strong role="status">迁移已确认</strong> : verified ? <strong role="status">新站 HTTPS 已验证</strong>
        : <Status value={migration.status === "SUCCESS" ? "UNVERIFIED" : migration.status} />}
      <div className="inline-actions"><ProviderLabel provider={source?.provider} /><ArrowRightLeft size={15} aria-hidden="true" /><ProviderLabel provider={destination?.provider} /></div>
    </header>
    <dl className="project-properties">
      <div><dt>静态版本</dt><dd><code>{versionLabel(versions, migration.versionId)}</code></dd></div>
      <div><dt>旧目标</dt><dd>{targetLabel(source)}{oldUrl && <> · <External url={oldUrl}>旧站地址</External></>}</dd></div>
      <div><dt>新目标</dt><dd>{targetLabel(destination)}{newUrl && <> · <External url={newUrl}>已验证的新站地址</External></>}</dd></div>
      {migration.verifiedAt && <div><dt>验证时间</dt><dd>{formatDate(migration.verifiedAt)}</dd></div>}
      {migration.domainHostname && <div><dt>已确认的域名</dt><dd><External url={"https://" + migration.domainHostname + "/"}>{migration.domainHostname}</External></dd></div>}
      {migration.completedAt && <div><dt>确认时间</dt><dd>{formatDate(migration.completedAt)}</dd></div>}
    </dl>
    <div className="inline-actions">
      <Link className="button secondary compact" href={migration.deploymentId ? "/deployments/" + encodeURIComponent(migration.deploymentId) : "/deployments/batch/" + encodeURIComponent(migration.batchId)}>
        {verified && !newUrl ? "查看发布与临时访问" : "查看目标发布"}
      </Link>
      {verified && <button type="button" className="button secondary compact" onClick={onDomains}>前往域名管理</button>}
    </div>
    {verified && <p className="muted">如需切换自定义域名，请在域名页确认授权后绑定到新目标「{targetLabel(destination)}」，再验证 DNS 和 HTTPS。</p>}
    {writable && verified && <ConfirmMigration workspace={workspace} migration={migration} path={path} onUpdated={onUpdated} />}
  </article>;
}

function ConfirmMigration({ workspace, migration, path, onUpdated }: {
  workspace: Workspace; migration: Migration; path: string; onUpdated(migration: Migration): Promise<void>;
}) {
  const admin = canAdmin(workspace);
  const domains = useQuery({
    queryKey: ["migration-domains", workspace.id, migration.toTargetId], enabled: admin,
    queryFn: ({ signal }) => items<Domain>("/targets/" + encodeURIComponent(migration.toTargetId) + "/domains", workspace.id, signal),
  });
  const [hostname, setHostname] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const verification = Date.parse(migration.verifiedAt ?? "");
  const available = domains.data?.filter(domain => domain.status === "ACTIVE" && domain.dnsStatus === "ACTIVE" && domain.tlsStatus === "ACTIVE" &&
    Date.parse(domain.verifiedAt ?? "") >= verification) ?? [];
  const canonicalHost = available.find(domain => domain.hostname === hostname)?.hostname;
  const ready = confirmed && (!hostname || (canonicalHost && confirmation === canonicalHost));

  async function complete(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setFailure("");
    try {
      const saved = await api<Migration>(path + "/" + encodeURIComponent(migration.id) + "/complete", workspace.id, {
        body: { confirm: true, ...(canonicalHost && { hostname: canonicalHost, confirmHostname: confirmation }) },
      });
      await onUpdated(saved);
    } catch (error) {
      setFailure(errorText(error));
      if (admin) void domains.refetch();
    } finally {
      setBusy(false);
    }
  }

  return <form className="stack section-divider" onSubmit={complete}>
    {admin && <>
      <Problem message={domains.error ? errorText(domains.error) : undefined} retry={() => void domains.refetch()} />
      {domains.isPending ? <Loading label="正在读取已验证域名" /> : <Field label="关联已验证域名" help="可选。仅显示通过此次发布后的 DNS 和 HTTPS 验证的域名。"><select value={hostname} disabled={busy}
        onChange={event => { setHostname(event.target.value); setConfirmation(""); setConfirmed(false); }}>
        <option value="">不关联域名</option>
        {hostname && !canonicalHost && <option value={hostname} disabled>已选域名待重新验证</option>}
        {available.map(domain => <option key={domain.id} value={domain.hostname}>{domain.hostname}</option>)}
      </select></Field>}
      {canonicalHost && <Field label="域名确认" help={"请输入完整域名「" + canonicalHost + "」。"}><input value={confirmation} maxLength={253} required autoComplete="off" spellCheck={false} disabled={busy} onChange={event => setConfirmation(event.target.value)} /></Field>}
    </>}
    <label className="inline-actions"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />我确认新站可访问并完成迁移</label>
    <Problem message={failure} />
    <div className="inline-actions"><button type="submit" className="button primary" disabled={!ready || busy}>{busy ? "正在确认…" : "确认迁移完成"}</button></div>
  </form>;
}
