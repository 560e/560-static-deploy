"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Activity, Archive, ArrowLeft, ArrowRight, ArrowUpRight, CheckCircle2, ChevronRight, CircleMinus, CircleX, Clock3, Cloud, CloudOff, Download, Flag, Folder, Globe2, HardDrive, Layers3, LayoutGrid, List, Plus, RefreshCw, Search, Server, Trash2, TriangleAlert, X } from "lucide-react";
import { type FormEvent, useCallback, useId, useState } from "react";
import { api, downloadVersion, errorText, items, useDeploymentUpdates, useResource } from "../lib/api";
import { canAdmin, canWrite, defaultProjectType, deploymentActive, deploymentStatus, formatBytes, formatDate, providerNames, webUrl, type Deployment, type Domain, type Project, type ProviderId, type Stats, type Target, type Version, type Workspace } from "../lib/models";
import { hasPublishedVersion, projectReleaseStatus, targetReleaseStatus, type ProjectReleaseStatus } from "../lib/project-release-status";
import { DeploymentTable } from "./deployments";
import { GitHubSource } from "./github-source";
import { ProjectBackendPanel } from "./project-backend";
import { ProjectMigration } from "./project-migration";
import { ProviderUsage } from "./provider-usage";
import { ProjectPublicLinkPanel } from "./publishing-links";
import { WorkspaceBackup } from "./workspace-backup";
import { ProjectCardCover } from "./project-card-cover";
import { releaseRecordsPath, WorkspaceTabs } from "./workspace-tabs";
import { Empty, External, Field, Go, Header, Loading, NewRelease, Problem, ProviderLabel, ProviderMark, SectionHead, Status, TextLink } from "./ui";

const recentReleaseLimit = 4;

export function Dashboard({ workspace }: { workspace: Workspace }) {
  const load = useCallback(async (signal: AbortSignal) => {
    const id = workspace.id;
    const [stats, deployments] = await Promise.allSettled([
      api<Stats>("/system/stats", id, { signal }),
      api<{ items: Deployment[] }>("/deployments?limit=" + recentReleaseLimit, id, { signal }),
    ]);
    const diagnostics = [stats, deployments].filter(result => result.status === "rejected").map(result => errorText(result.reason));
    return {
      stats: stats.status === "fulfilled" ? stats.value : undefined,
      deployments: deployments.status === "fulfilled" ? deployments.value.items : undefined,
      failure: [...new Set(diagnostics)].join(" · ")
    };
  }, [workspace.id]);
  const result = useResource(["dashboard", workspace.id], load);
  const stats = result.data?.stats;
  const recent = result.data?.deployments;
  useDeploymentUpdates(workspace.id, result.reload, Boolean(recent?.some(deploymentActive)));
  const writable = canWrite(workspace);
  const statCards = [
    { name: "静态项目", value: stats?.projects, link: "/projects", Icon: Folder },
    { name: "已上线项目", value: stats?.online, link: "/projects", Icon: Globe2 },
    { name: "已连接账户", value: stats?.connectedAccounts, link: "/accounts", Icon: Server },
    { name: "发布次数", value: stats?.deployments, link: releaseRecordsPath, Icon: Activity },
  ];
  return <div className="page-column project-dashboard">
    <Header title="工作台概览" description={workspace.name} actions={writable && <Go href="/deployments/new" kind="primary">开始发布<ArrowRight size={16} /></Go>} />
    <ul className="dashboard-summary" aria-label="工作空间统计" role="list">
      {statCards.map(({ name, value, link, Icon }) => <li key={name}><Link href={link} className="compact-card dashboard-stat">
        <span className="dashboard-stat-label"><Icon size={15} aria-hidden="true" /><span className="stat-name">{name}</span></span>
        <strong>{value?.toLocaleString("zh-CN") ?? "—"}</strong>
        <ChevronRight className="dashboard-stat-arrow" size={15} aria-hidden="true" />
      </Link></li>)}
    </ul>
    <div className="dashboard-details">
      <section className="panel dashboard-recent" aria-label="近期发布">
        <SectionHead title="近期发布" action={<TextLink href={releaseRecordsPath}>全部发布</TextLink>} />
        <Problem message={result.error ?? result.data?.failure} retry={result.reload} />
        {recent?.length ? <ul className="recent-release-list" role="list">{recent.slice(0, recentReleaseLimit).map(release => {
          const provider = release.provider ?? release.target?.provider;
          return <li key={release.id}><Link href={"/deployments/" + release.id}>
            <strong>{release.project?.name ?? release.target?.name ?? "静态项目"}</strong>
            <span className="recent-release-provider">{provider ? <><ProviderMark provider={provider} />{providerNames[provider]}</> : "—"}</span>
            <time dateTime={release.createdAt}>{formatDate(release.createdAt)}</time>
            <Status value={deploymentStatus(release)} />
            <ArrowUpRight size={15} aria-hidden="true" />
          </Link></li>;
        })}</ul> : result.loading ? <Loading /> : recent && <p className="settings-empty">暂无发布记录</p>}
      </section>
      <ProviderUsage key={workspace.id} workspace={workspace} summary />
    </div>
  </div>;
}

function ProjectCover({ source }: { source?: string | null }) {
  const [unavailable, setUnavailable] = useState("");
  const url = webUrl(source);
  if (!url?.startsWith("https://") || unavailable === url) {
    return null;
  }
  return <img className="project-cover" src={url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer"
    onError={() => setUnavailable(url)} />;
}

const projectReleaseLabels = {
  online: { label: "已上线", icon: CheckCircle2, tone: "success" },
  success: { label: "发布成功", icon: CheckCircle2, tone: "success" },
  failed: { label: "发布失败", icon: CircleX, tone: "danger" },
  unknown: { label: "状态待确认", icon: TriangleAlert, tone: "warning" },
  reconciling: { label: "自动核对中", icon: RefreshCw, tone: "info" },
  verifying: { label: "验证中", icon: Clock3, tone: "info" },
  publishing: { label: "处理中", icon: Clock3, tone: "info" },
  canceled: { label: "已取消", icon: CircleMinus, tone: "neutral" },
  removed: { label: "托管已移除", icon: CloudOff, tone: "neutral" },
  unpublished: { label: "未发布", icon: Cloud, tone: "neutral" },
};

function ProjectReleaseIndicator({ status }: { status: ProjectReleaseStatus }) {
  const { label, icon: Icon, tone } = projectReleaseLabels[status];
  return <span className={"status " + tone}><Icon size={14} aria-hidden="true" />{label}</span>;
}

function ProjectPlatforms({ targets }: { targets: Project["targets"] }) {
  const platforms = new Map<string, { provider: ProviderId; status: ReturnType<typeof targetReleaseStatus> }>();
  for (const target of targets ?? []) {
    if (!target.provider) continue;
    const status = targetReleaseStatus(target);
    platforms.set(target.provider + ":" + status, { provider: target.provider, status });
  }
  if (!platforms.size) return null;

  return <ul className="project-platforms" aria-label="发布平台" role="list">
    {[...platforms].map(([key, { provider, status }]) => <li key={key}>
      <ProviderLabel provider={provider} />
      <ProjectReleaseIndicator status={status} />
    </li>)}
  </ul>;
}

function ProjectPublishedLinks({ project }: { project: Project }) {
  const addresses = new Set<string>();
  const add = (value?: string | null) => {
    const safe = webUrl(value);
    if (!safe) return;
    const url = new URL(safe);
    if (!url.username && !url.password) addresses.add(safe);
  };
  add(project.unifiedPublicUrl);
  for (const target of project.targets ?? []) {
    if (hasPublishedVersion(target)) add(target.url);
  }
  if (!addresses.size) return null;

  return <ul className="project-published-links" aria-label="发布地址" role="list">
    {[...addresses].map(address => <li key={address}>
      <a href={address} className="text-link" target="_blank" rel="noopener noreferrer" title={address} aria-label={address + "（在新标签页打开）"}>
        <Globe2 size={14} aria-hidden="true" />
        <span>{address.replace(/^https?:\/\//, "")}</span>
        <ArrowUpRight size={14} aria-hidden="true" />
      </a>
    </li>)}
  </ul>;
}

export function Projects({ workspace }: { workspace: Workspace }) {
  const load = useCallback((signal: AbortSignal) => items<Project>("/projects", workspace.id, signal), [workspace.id]);
  const { data, error, loading, reload } = useResource(["projects", workspace.id], load);
  useDeploymentUpdates(workspace.id, reload, Boolean(data?.some(project => project.targets?.some(target => {
    const latest = target.deployments?.[0];
    return latest && deploymentActive(latest);
  }))));
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("active");
  const [view, setView] = useState<"cards" | "list">("cards");
  const [showBackup, setShowBackup] = useState(false);
  const projects = data?.filter(project => {
    const scope = filter === "all" || Boolean(project.archivedAt) === (filter === "archived");
    const search = [project.name, project.slug, project.description, project.projectType ?? defaultProjectType, ...(project.tags ?? [])]
      .join(" ").toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
    return scope && search;
  });
  return <div className="page-column project-catalog">
    <Header title="项目" actions={canWrite(workspace) && <>
      {canAdmin(workspace) && <button type="button" className="button secondary" aria-expanded={showBackup} onClick={() => setShowBackup(!showBackup)}>导入导出</button>}
      <Go href="/projects/new"><Plus size={17} />新建项目</Go><NewRelease />
    </>} />
    <WorkspaceTabs group="projects" />
    {showBackup && canAdmin(workspace) && <WorkspaceBackup key={workspace.id} workspace={workspace} kind="projects" onImported={reload} onClose={() => setShowBackup(false)} />}
    <div className="panel toolbar project-catalog-toolbar">
      <label className="search"><Search size={17} /><input type="search" aria-label="搜索项目" placeholder="搜索项目名称或标识" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <select className="select-control" aria-label="项目状态" value={filter} onChange={event => setFilter(event.target.value)}><option value="active">当前项目</option><option value="archived">已归档</option><option value="all">全部项目</option></select>
      <div className="project-view-options" role="group" aria-label="项目显示方式">
        <button type="button" className="button secondary compact" aria-pressed={view === "cards"} onClick={() => setView("cards")}><LayoutGrid size={15} />卡片视图</button>
        <button type="button" className="button secondary compact" aria-pressed={view === "list"} onClick={() => setView("list")}><List size={15} />列表视图</button>
      </div>
    </div>
    <Problem message={error} retry={reload} />
    {projects?.length ? <ul className={view === "cards" ? "project-grid" : "panel project-list"} aria-label={view === "cards" ? "项目卡片" : "项目列表"} role="list">{projects.map(project => <li key={project.id} className={view === "cards" ? "compact-card project-catalog-card" : undefined}>
      <Link className={view === "cards" ? "project-card-detail" : "project-catalog-row"} href={"/projects/" + project.id}>
        {view === "cards" ? <ProjectCardCover project={project} workspaceId={workspace.id} /> : <span className="item-icon"><Folder size={19} /></span>}
        <div className="project-catalog-identity">
          <h2 title={project.name}>{project.name}</h2>
          <code title={project.slug}>{project.slug}</code>
          {project.description && <p title={project.description}>{project.description}</p>}
        </div>
        <div className="project-catalog-meta">
          <span>{project.projectType ?? defaultProjectType}<span aria-hidden="true"> · </span>{project.routing === "SPA" ? "SPA 路由" : "静态路由"}</span>
          {(project.updatedAt ?? project.createdAt) && <time dateTime={project.updatedAt ?? project.createdAt}>{formatDate(project.updatedAt ?? project.createdAt)}</time>}
        </div>
        <div className="project-catalog-state">
          <ProjectReleaseIndicator status={projectReleaseStatus(project.targets, Boolean(webUrl(project.unifiedPublicUrl)))} />
          {project.archivedAt && <Status value="ARCHIVED" />}<ChevronRight size={17} aria-hidden="true" />
        </div>
      </Link>
      <ProjectPlatforms targets={project.targets} />
      {view === "cards" && <ProjectPublishedLinks project={project} />}
    </li>)}</ul> : loading ? <Loading /> : data && <section className="panel"><Empty title={query || filter !== "active" ? "没有匹配的项目" : "暂无项目"} description={query ? "调整搜索词或项目状态后重试。" : undefined} action={!query && filter === "active" && canWrite(workspace) && <Go href="/projects/new" kind="primary"><Plus size={17} />新建项目</Go>} icon={Folder} /></section>}
  </div>;
}

function ProjectSettings({ workspace, project, reload }: { workspace: Workspace; project: Project; reload(): void }) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const id = "/projects/" + project.id;
  async function mutate(method: "PATCH" | "DELETE", value?: unknown) {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await api(id, workspace.id, { method, body: value });
      if (method === "DELETE") router.replace("/projects");
      else { setNotice("项目设置已保存。"); reload(); }
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void mutate("PATCH", {
      name: String(fields.get("name")).trim(), description: String(fields.get("description")).trim(), routing: fields.get("routing"),
      projectType: String(fields.get("projectType")).trim(), coverUrl: String(fields.get("coverUrl")).trim() || null,
    });
  }
  const editable = canWrite(workspace);
  return <div className="page-column">
    <Problem message={error} />{notice && <div className="notice good" role="status"><CheckCircle2 size={17} />{notice}</div>}
    <div className="page-columns">
      <section className="panel form-panel">
        <SectionHead title="项目信息" />
        <form className="stack" onSubmit={save}>
          <fieldset className="field-group" disabled={!editable}><legend>项目资料</legend><div className="field-group-body">
            <div className="form-columns">
              <Field label="项目名称"><input name="name" defaultValue={project.name} required maxLength={100} /></Field>
              <Field label="项目类型"><input name="projectType" defaultValue={project.projectType ?? defaultProjectType} required maxLength={60} /></Field>
            </div>
            <Field label="项目说明"><textarea name="description" defaultValue={project.description ?? ""} rows={3} maxLength={1000} /></Field>
            <Field label="封面图片地址" help="填写公网 HTTPS 图片地址。留空时尝试从项目首页提取封面。"><input name="coverUrl" type="url" maxLength={2048} defaultValue={project.coverUrl ?? ""} placeholder="https://example.com/cover.png" /></Field>
          </div></fieldset>
          <fieldset className="field-group" disabled={!editable}><legend>站点访问</legend><div className="field-group-body">
            <Field label="路由模式"><select name="routing" defaultValue={project.routing}><option value="STATIC">静态文件</option><option value="SPA">单页应用（SPA）</option></select></Field>
          </div></fieldset>
          {editable && <div><button className="button primary" disabled={busy}>保存设置</button></div>}
        </form>
      </section>
      <div className="page-column">
        <section className="panel form-panel"><SectionHead title="项目标识" /><code>{project.slug}</code></section>
        {canAdmin(workspace) && <section className="panel form-panel admin-danger"><SectionHead title="项目管理" />
          <div className="action-row"><span><strong>{project.archivedAt ? "恢复项目" : "归档项目"}</strong><small>归档状态可在项目列表中筛选。</small></span><button className="button secondary" disabled={busy} onClick={() => void mutate("PATCH", { archived: !project.archivedAt })}><Archive size={16} />{project.archivedAt ? "恢复" : "归档"}</button></div>
          <div className="action-row section-divider"><span><strong>删除项目</strong><small>请求删除当前工作空间中的项目。</small></span><button className="button danger-button" disabled={busy} onClick={() => setConfirmDelete(true)}><Trash2 size={16} />删除</button></div>
          {confirmDelete && <div className="confirm-box" role="group" aria-label="确认删除项目"><p>确定删除「{project.name}」？</p><div className="inline-actions"><button className="button secondary" onClick={() => setConfirmDelete(false)} disabled={busy}>取消</button><button className="button danger-button" onClick={() => void mutate("DELETE")} disabled={busy}>确认删除</button></div></div>}
        </section>}
      </div>
    </div>
  </div>;
}

const dnsProviderNames = { cloudflare: "Cloudflare DNS", aliyun: "阿里云 DNS" };
type DnsZone = { id: string; provider: keyof typeof dnsProviderNames; zone: string };

function TargetDomains({ workspace, target }: { workspace: Workspace; target: Target }) {
  const path = "/targets/" + target.id + "/domains";
  const load = useCallback((signal: AbortSignal) => items<Domain>(path, workspace.id, signal), [path, workspace.id]);
  const { data, error, loading, reload } = useResource(["domains", workspace.id, target.id], load);
  const canBind = canAdmin(workspace) && Boolean(target.remoteProjectId);
  const workersDomain = target.provider === "cloudflare-workers";
  const pagesDomain = target.provider === "cloudflare-pages";
  const managedDnsAvailable = canBind && (workersDomain || pagesDomain || target.provider === "vercel");
  const loadZones = useCallback(async (signal: AbortSignal) => managedDnsAvailable ? items<DnsZone>("/dns-zones", workspace.id, signal) : [], [managedDnsAvailable, workspace.id]);
  const zones = useResource([managedDnsAvailable ? "dns-zones" : "dns-zones-unavailable", workspace.id], loadZones);
  const [hostname, setHostname] = useState("");
  const [zoneId, setZoneId] = useState("");
  const [selectedDnsZoneId, setSelectedDnsZoneId] = useState("");
  const [confirmBind, setConfirmBind] = useState(false);
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [pendingDelete, setPendingDelete] = useState("");
  const canonicalHostname = hostname.trim().toLowerCase();
  const matchingZones = (zones.data ?? []).filter(zone => {
    if (workersDomain && zone.provider !== "cloudflare") return false;
    const root = zone.zone.toLowerCase();
    return canonicalHostname.endsWith("." + root) || (!pagesDomain && canonicalHostname === root);
  });
  const dnsZone = matchingZones.find(zone => zone.id === selectedDnsZoneId);
  const selectionUnavailable = Boolean(selectedDnsZoneId && !dnsZone);
  const nativeZoneIdRequired = workersDomain && !dnsZone;
  const configuringExistingDomain = Boolean(dnsZone && data?.some(domain => domain.hostname === canonicalHostname));

  async function mutate(pending: string, path: string, method: string, body?: unknown) {
    setBusy(pending); setFailure(""); setNotice("");
    try {
      const response = await api<{ dnsAutomation?: { status: "APPLIED" | "NATIVE" } } | undefined>(path, workspace.id, { method, body });
      if (pending === "add") {
        setHostname(""); setZoneId(""); setSelectedDnsZoneId(""); setConfirmBind(false);
        if (response?.dnsAutomation?.status === "APPLIED") setNotice("DNS 服务商已确认记录。可以继续验证域名与 HTTPS。");
        if (response?.dnsAutomation?.status === "NATIVE") setNotice("Cloudflare 已接收域名配置。可以继续验证域名与 HTTPS。");
      }
      setPendingDelete("");
      reload();
    } catch (error) {
      setFailure(errorText(error));
      if (pending === "add") reload();
    }
    finally { setBusy(""); }
  }

  function bind() {
    if (selectionUnavailable) return;
    void mutate("add", path, "POST", {
      hostname: canonicalHostname,
      ...(nativeZoneIdRequired && { zoneId: zoneId.trim() }),
      ...(dnsZone && { dnsZoneId: dnsZone.id, confirmHostname: canonicalHostname }),
    });
  }
  return <section className="panel form-panel project-domain-target">
    <SectionHead title={target.name ?? "托管目标"} action={<ProviderLabel provider={target.provider} />} />
    {target.url && <div><External url={target.url} /></div>}
    <div className={canBind ? "page-columns equal-columns" : undefined}>
      <div className="page-column">
        <h3 className="project-subheading">自定义域名</h3>
        {loading && !data ? <Loading /> : data?.length ? <div className="detail-list">{data.map(domain => <div className="domain-row" key={domain.id}>
          <span className="item-icon"><Globe2 size={17} /></span>
          <span>
            <strong>{domain.status === "ACTIVE" && domain.tlsStatus === "ACTIVE" ? <External url={"https://" + domain.hostname + "/"} /> : domain.hostname}</strong>
            <small>DNS {domain.dnsStatus ?? "—"} · TLS {domain.tlsStatus ?? "—"}</small>
            {Array.isArray(domain.records) && domain.records.map(record => <small key={record.type + record.name + record.value}><code>{record.type} {record.name} → {record.value}</code></small>)}
          </span>
          <Status value={domain.status} />
          {canAdmin(workspace) && <div className="inline-actions">
            <button className="button secondary compact" disabled={Boolean(busy)} onClick={() => void mutate(domain.id, "/domains/" + domain.id + "/verify", "POST")}>验证</button>
            {pendingDelete === domain.id ? <>
              <button className="button danger-button compact" disabled={Boolean(busy)} onClick={() => void mutate(domain.id, "/domains/" + domain.id, "DELETE")}>确认移除</button>
              <button className="icon-button" aria-label="取消移除" onClick={() => setPendingDelete("")}><X size={16} /></button>
            </> : <button className="icon-button" aria-label={"移除 " + domain.hostname} onClick={() => setPendingDelete(domain.id)} disabled={Boolean(busy)}><Trash2 size={16} /></button>}
          </div>}
        </div>)}</div> : data && <p className="muted">暂无自定义域名。</p>}
        <Problem message={error ?? failure} />
        {notice && <div className="notice good" role="status"><CheckCircle2 size={17} />{notice}</div>}
      </div>
      {canBind && <div className="page-column"><form onSubmit={event => { event.preventDefault(); setConfirmBind(true); }}>
        <fieldset className="field-group"><legend>绑定域名</legend><div className="field-group-body">
        <Field label="自定义域名"><input placeholder="www.example.com" value={hostname} disabled={Boolean(busy)} onChange={event => { setHostname(event.target.value); setSelectedDnsZoneId(""); setConfirmBind(false); }} required /></Field>
        {managedDnsAvailable && canonicalHostname && <Field label="DNS 配置" help={!zones.loading && !zones.error && !matchingZones.length
          ? "自动添加需要管理员为该域名配置托管 DNS 区域。" : undefined}>
          <select value={selectedDnsZoneId} disabled={Boolean(busy)} onChange={event => { setSelectedDnsZoneId(event.target.value); setConfirmBind(false); }}>
            <option value="">{workersDomain ? "输入 Cloudflare Zone ID" : "手动配置 DNS"}</option>
            {selectionUnavailable && <option value={selectedDnsZoneId} disabled>已选 DNS 区域不可用</option>}
            {matchingZones.map(zone => <option key={zone.id} value={zone.id}>{dnsProviderNames[zone.provider]} · {zone.zone}</option>)}
          </select>
        </Field>}
        {nativeZoneIdRequired && <Field label="Cloudflare Zone ID" help="绑定 Workers 自定义域名所需。"><input value={zoneId} pattern="[a-fA-F0-9]{32}" required disabled={Boolean(busy)} onChange={event => { setZoneId(event.target.value); setConfirmBind(false); }} placeholder="输入 32 位 Zone ID" /></Field>}
        {managedDnsAvailable && zones.error && <Problem message="无法读取可用的 DNS 区域。" retry={zones.reload} />}
        <div><button className="button secondary" disabled={Boolean(busy) || !canonicalHostname || selectionUnavailable || confirmBind}><Plus size={16} />{configuringExistingDomain ? "配置 DNS" : "添加域名"}</button></div>
        </div></fieldset>
      </form>{confirmBind && !selectionUnavailable && <div className="confirm-box" role="group" aria-label="确认绑定域名">
        <p>{configuringExistingDomain ? `确认已获授权为「${canonicalHostname}」配置 DNS。` : `确认已获授权将「${canonicalHostname}」绑定到此目标。继续后将向托管平台提交绑定。`}
          {dnsZone ? ` 将通过 ${dnsProviderNames[dnsZone.provider]} 在「${dnsZone.zone}」配置记录。` : workersDomain ? " Cloudflare Workers 将配置所需的 DNS 记录。" : ""}</p>
        <div className="inline-actions">
          <button className="button secondary" disabled={Boolean(busy)} onClick={() => setConfirmBind(false)}>取消</button>
          <button className="button primary" disabled={Boolean(busy)} onClick={bind}>{configuringExistingDomain ? (failure ? "重试 DNS 配置" : "确认配置 DNS") : "确认绑定"}</button>
        </div>
      </div>}</div>}
    </div>
  </section>;
}

type RemoteDeployment = { remoteDeploymentId?: string; remoteVersionId?: string; status?: string };
function TargetHistory({ workspace, target }: { workspace: Workspace; target: Target }) {
  const path = "/targets/" + encodeURIComponent(target.id) + "/history";
  const load = useCallback((signal: AbortSignal) => items<RemoteDeployment>(path, workspace.id, signal), [path, workspace.id]);
  const result = useResource(["target-history", workspace.id, target.id], load);
  return <section className="panel form-panel">
    <SectionHead title={target.name ?? "托管目标"} description="从托管平台读取远程部署历史。" action={<button className="button secondary compact" onClick={result.reload} disabled={result.loading}>刷新远程历史</button>} />
    <Problem message={result.error} retry={result.reload} />
    {result.data?.length ? <div className="detail-list">{result.data.map((deployment, index) => <div className="member-row" key={deployment.remoteDeploymentId ?? deployment.remoteVersionId ?? index}><span className="item-icon"><Cloud size={17} /></span><span><strong><code>{deployment.remoteDeploymentId ?? "—"}</code></strong><small>远程版本 <code>{deployment.remoteVersionId ?? "—"}</code></small></span><Status value={deployment.status} /></div>)}</div> : result.loading ? <Loading /> : result.data && <Empty title="托管平台暂无部署记录" icon={Cloud} />}
  </section>;
}

function TargetVersionComparison({ targets, versions, latest }: { targets: Target[]; versions: Version[]; latest?: Version }) {
  const byId = new Map(versions.map(version => [version.id, version]));
  return <section className="panel form-panel" aria-label="托管目标版本对比">
    <SectionHead title="托管目标版本对比" description={latest ? "最新保存版本 v" + latest.number : "暂无保存版本"} />
    {targets.length ? <div className="detail-list project-targets">{targets.map(target => {
      const active = target.currentVersionId ? byId.get(target.currentVersionId) : undefined;
      return <div className="target-row" key={target.id}>
        <ProviderMark provider={target.provider} />
        <span><strong>{target.name ?? target.remoteProjectId ?? target.id}</strong>
          <small>{target.provider ? providerNames[target.provider] : "托管目标"}</small></span>
        <span className="project-target-version">
          <strong>{active ? "当前版本 v" + active.number : target.currentVersionId ? "当前版本详情不可用" : "暂无已发布版本"}</strong>
          {active && <small>{active.id === latest?.id ? "已是最新版本" : "有更新版本"}</small>}
        </span>
        {target.url && <External url={target.url} />}
      </div>;
    })}</div> : <Empty title="暂无托管目标" description="发布向导会为你选择的托管账户创建目标。" icon={Cloud} />}
  </section>;
}

export function ProjectDetail({ workspace, id }: { workspace: Workspace; id: string }) {
  const path = "/projects/" + encodeURIComponent(id);
  const load = useCallback(async (signal: AbortSignal) => {
    const [project, targets, versions, deployments] = await Promise.all([
      api<Project>(path, workspace.id, { signal }), items<Target>(path + "/targets", workspace.id, signal),
      items<Version>(path + "/versions", workspace.id, signal), items<Deployment>("/deployments?projectId=" + encodeURIComponent(id), workspace.id, signal)
    ]);
    return { project, targets, versions, deployments: deployments.filter(value => (value.projectId ?? value.project?.id) === id) };
  }, [workspace.id, id, path]);
  const { data, error, loading, reload } = useResource(["project-detail", workspace.id, id], load);
  useDeploymentUpdates(workspace.id, reload, Boolean(data?.deployments.some(deploymentActive)));
  const requestedTab = useSearchParams().get("tab");
  const [tab, setTab] = useState(requestedTab === "backend" || requestedTab === "domains" ? requestedTab : "overview");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState("");
  const [historyTarget, setHistoryTarget] = useState("");
  const [reported, setReported] = useState(false);
  const [showBackup, setShowBackup] = useState(false);
  const tabId = useId();
  const activeHistory = data?.targets.find(target => target.id === historyTarget);
  const tabs = [{ id: "overview", label: "概览" }, { id: "versions", label: "版本" }, { id: "deployments", label: "发布记录" }, { id: "domains", label: "域名" }, { id: "github", label: "GitHub" }, { id: "backend", label: "外部后端" }, { id: "migrations", label: "跨平台迁移" }, { id: "settings", label: "设置" }, { id: "report", label: "举报" }];
  if (!data) return <><Go href="/projects" kind="ghost"><ArrowLeft size={16} />返回项目</Go><Problem message={error} retry={reload} />{loading && <Loading />}</>;
  const { project, targets, versions, deployments } = data;
  const release = "/deployments/new/" + project.id;
  const writable = canWrite(workspace) && !project.archivedAt;
  const latest = versions.reduce<Version | undefined>((current, version) =>
    !current || version.number > current.number ? version : current, undefined);
  const historyTargets = targets.filter(target => target.remoteProjectId);
  function selectTab(value: string) {
    setTab(value);
    setFailure("");
  }

  async function download(version: Version) {
    setFailure(""); setBusy(version.id);
    try { await downloadVersion(workspace.id, version); }
    catch (error) { setFailure(errorText(error)); }
    finally { setBusy(""); }
  }
  return <div className="page-column project-detail">
    <Header title={project.name} description={project.description ?? undefined} eyebrow={<Link className="back-link" href="/projects"><ArrowLeft size={15} />所有项目</Link>}
      actions={(project.archivedAt || writable || canAdmin(workspace)) && <>
        {project.archivedAt && <Status value="ARCHIVED" />}
        {canAdmin(workspace) && <button type="button" className="button secondary" aria-expanded={showBackup} onClick={() => setShowBackup(!showBackup)}>导出项目</button>}
        {writable && <NewRelease href={release} />}
      </>} />
    {showBackup && canAdmin(workspace) && <WorkspaceBackup key={workspace.id + ":" + project.id} workspace={workspace} kind="projects" projectId={project.id} onClose={() => setShowBackup(false)} />}
    <div className="tabs project-tabs" role="tablist" aria-label="项目详情">{tabs.map((value, index) => <button type="button" key={value.id} id={tabId + value.id} role="tab"
      tabIndex={tab === value.id ? 0 : -1} aria-selected={tab === value.id} aria-controls={tab === value.id ? tabId + "-panel" : undefined} onClick={() => selectTab(value.id)}
      onKeyDown={event => {
        const next = { ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        selectTab(tabs[next].id);
        document.getElementById(tabId + tabs[next].id)?.focus();
      }}>{value.label}</button>)}</div>
    <Problem message={error ?? failure} retry={error ? reload : undefined} />
    <div className="page-column" id={tabId + "-panel"} role="tabpanel" aria-labelledby={tabId + tab} tabIndex={0}>
    {tab === "overview" && <div className="page-columns">
      <div className="page-column">
        <dl className="compact-card project-detail-summary">
          <div><dt>托管目标</dt><dd>{targets.length}</dd></div>
          <div><dt>已发布目标</dt><dd>{targets.filter(target => target.currentVersionId).length}</dd></div>
          <div><dt>已保存版本</dt><dd>{versions.length}</dd></div>
        </dl>
        <TargetVersionComparison targets={targets} versions={versions} latest={latest} />
      </div>
      <section className="panel form-panel">
        <SectionHead title="项目信息" />
        <ProjectCover source={project.coverUrl} />
        <dl className="project-properties">
          <div><dt>项目标识</dt><dd><code>{project.slug}</code></dd></div>
          <div><dt>项目类型</dt><dd>{project.projectType ?? defaultProjectType}</dd></div>
          <div><dt>路由模式</dt><dd>{project.routing === "SPA" ? "单页应用（SPA）" : "静态文件"}</dd></div>
          <div><dt>创建时间</dt><dd>{formatDate(project.createdAt)}</dd></div>
        </dl>
      </section>
    </div>}
    {tab === "versions" && <section className="panel form-panel">
      <SectionHead title="产物版本" description="下载版本原件，或选择一个已有版本重新发布。" />
      {versions.length ? <div className="detail-list project-versions">{versions.map(version =>
        <div className="version-row" key={version.id}>
          <span className="item-icon"><Layers3 size={19} /></span>
          <div className="project-version-label">
            <div className="inline-actions"><strong>v{version.number}</strong>{version.id === latest?.id && <span className="project-version-current">最新保存</span>}</div>
            {version.message && <span>{version.message}</span>}
            <small>{[(version.githubSourceKey || version.canDownload === false) && "GitHub 来源", version.filename ?? version.artifact?.filename ?? version.artifact?.originalName, formatBytes(version.size ?? version.artifact?.size ?? version.artifact?.totalBytes)].filter(Boolean).join(" · ")}</small>
          </div>
          {version.createdAt && <time dateTime={version.createdAt}>{formatDate(version.createdAt)}</time>}
          <div className="inline-actions project-version-actions">{version.canDownload !== false && !version.githubSourceKey && <button className="button secondary compact" onClick={() => void download(version)} disabled={Boolean(busy)}><Download size={15} />下载</button>}{writable && <Go href={release + "/" + version.id} kind="ghost">发布<ArrowRight size={14} /></Go>}</div>
        </div>
      )}</div> : <Empty title="暂无版本" icon={HardDrive} action={writable && <NewRelease href={release} />} />}
    </section>}
    {tab === "deployments" && <div className="page-column">
      <section className="panel dash-panel"><SectionHead title="发布记录" />{deployments.length ? <DeploymentTable deployments={deployments} projects={[project]} /> : <Empty title="暂无发布记录" icon={Activity} />}</section>
      {historyTargets.length > 0 && <section className="panel form-panel">
        <SectionHead title="远程部署历史" />
        <Field label="托管平台历史"><select value={historyTarget} onChange={event => setHistoryTarget(event.target.value)}><option value="">选择托管目标</option>{historyTargets.map(target => <option key={target.id} value={target.id}>{target.name ?? target.remoteProjectId}</option>)}</select></Field>
      </section>}
      {activeHistory && <TargetHistory workspace={workspace} target={activeHistory} />}
    </div>}
    {tab === "github" && <GitHubSource workspace={workspace} project={project} targets={targets} versions={versions} reloadProject={reload} />}
    {tab === "backend" && <ProjectBackendPanel key={workspace.id + "/" + project.id} workspace={workspace} project={project} />}
    {tab === "migrations" && <ProjectMigration workspace={workspace} project={project} targets={targets} versions={versions} deployments={deployments}
      reloadProject={reload} onDomains={() => selectTab("domains")} />}
    {tab === "domains" && <div className="page-column">
      <ProjectPublicLinkPanel workspace={workspace} projectId={project.id} active={deployments.some(deploymentActive)} />
      {targets.map(target => <TargetDomains key={target.id} workspace={workspace} target={target} />)}
    </div>}
    {tab === "settings" && <ProjectSettings workspace={workspace} project={project} reload={reload} />}
    {tab === "report" && <div className="page-columns"><section className="panel form-panel">
      <SectionHead title="举报项目" description="举报将提交给当前工作空间管理员。" action={<Flag size={19} />} />
      {reported ? <div className="notice good" role="status"><CheckCircle2 size={17} />举报已提交给工作空间管理员。</div> : <form className="stack" onSubmit={async event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        setBusy("report"); setFailure("");
        try {
          await api(path + "/reports", workspace.id, { body: { reason: fields.get("reason") } });
          setReported(true);
        } catch (error) { setFailure(errorText(error)); }
        finally { setBusy(""); }
      }}>
        <Field label="问题说明" help="5 至 2000 个字符。"><textarea name="reason" required minLength={5} maxLength={2000} rows={5} /></Field>
        <div><button className="button secondary" disabled={Boolean(busy)}>提交举报</button></div>
      </form>}
    </section><section className="panel form-panel">
      <SectionHead title="举报对象" />
      <dl className="project-properties"><div><dt>项目</dt><dd>{project.name}</dd></div><div><dt>工作空间</dt><dd>{workspace.name}</dd></div></dl>
    </section></div>}
    </div>
  </div>;
}
