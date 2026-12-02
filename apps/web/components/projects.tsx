"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Activity, Archive, ArrowLeft, ArrowRight, ArrowUpRight, Boxes, CheckCircle2, ChevronRight, Cloud, Code2, Download, Folder, Globe2, HardDrive, Layers3, LayoutGrid, List, Plus, Rocket, Search, Trash2, X } from "lucide-react";
import { type FormEvent, useCallback, useState } from "react";
import { api, downloadVersion, errorText, items, useResource } from "../lib/api";
import { canAdmin, canWrite, defaultProjectType, formatBytes, formatDate, webUrl, type Deployment, type Domain, type Project, type Stats, type Target, type Version, type Workspace } from "../lib/models";
import { DeploymentTable } from "./deployments";
import { GitHubSource } from "./github-source";
import { ProjectMigration } from "./project-migration";
import { ProviderUsage } from "./provider-usage";
import { Empty, External, Field, Go, Header, Loading, NewRelease, Problem, ProviderLabel, SectionHead, Status, TextLink } from "./ui";

const ReleaseTrend = dynamic(() => import("./release-trend"), { ssr: false, loading: () => <div className="chart"><Loading /></div> });

export function Dashboard({ workspace }: { workspace: Workspace }) {
  const load = useCallback(async (signal: AbortSignal) => {
    const id = workspace.id;
    const [stats, deployments, projects] = await Promise.allSettled([
      api<Stats>("/system/stats", id, { signal }),
      items<Deployment>("/deployments", id, signal), items<Project>("/projects", id, signal)
    ]);
    const diagnostics = [stats, deployments, projects].filter(result => result.status === "rejected").map(result => errorText(result.reason));
    return {
      stats: stats.status === "fulfilled" ? stats.value : undefined,
      deployments: deployments.status === "fulfilled" ? deployments.value : undefined,
      projects: projects.status === "fulfilled" ? projects.value : undefined,
      failure: [...new Set(diagnostics)].join(" · ")
    };
  }, [workspace.id]);
  const result = useResource(["dashboard", workspace.id], load);
  const stats = result.data?.stats;
  const recent = result.data?.deployments;
  const projects = result.data?.projects;
  const writable = canWrite(workspace);
  const statCards = [
    { name: "静态项目", value: stats?.projects ?? projects?.length, icon: Boxes, color: "blue", link: "/projects", description: "项目与版本管理" },
    { name: "已上线项目", value: stats?.online ?? projects?.filter(project => project.targets?.some(target => target.currentVersionId && target.url)).length, icon: Globe2, color: "green", link: "/projects", description: "已验证的公开站点" },
    { name: "已连接账户", value: stats?.connectedAccounts, icon: Cloud, color: "purple", link: "/accounts", description: "通过连接验证的账户" },
    { name: "发布次数", value: stats?.deployments ?? recent?.length, icon: Rocket, color: "amber", link: "/deployments", description: "工作空间发布任务" }
  ];
  return <>
    <Header title="工作台概览" description="查看工作空间中的静态项目与发布活动。" actions={writable && <NewRelease />} />
    {writable && <section className="welcome"><div className="welcome-content"><span><Rocket size={15} />静态站点发布</span><h2>发布你的下一个站点</h2><p>上传 HTML、ZIP 或静态目录，选择托管目标并跟踪 HTTPS 验证。</p><Link href="/deployments/new" className="button welcome-button">开始发布<ArrowRight size={16} /></Link></div><div className="welcome-art" aria-hidden="true"><i /><i /><i /><span className="welcome-cube"><Layers3 size={55} strokeWidth={1.15} /></span><span className="node node-one"><Cloud size={21} /></span><span className="node node-two"><Globe2 size={19} /></span><span className="node node-three"><Code2 size={21} /></span></div></section>}
    <Problem message={result.error ?? result.data?.failure} retry={result.reload} />
    <div className="stats-grid">{statCards.map(({ name, value, icon: Icon, color, link, description }) => <Link href={link} className="stat-card panel" key={name}>
      <div className="stat-top"><span className={"stat-icon " + color}><Icon size={19} strokeWidth={1.8} /></span><ArrowUpRight size={15} /></div>
      <span className="stat-name">{name}</span><strong>{value?.toLocaleString("zh-CN") ?? "—"}</strong><small>{description}</small>
    </Link>)}</div>
    <ProviderUsage key={workspace.id} workspace={workspace} />
    <div className="dashboard-columns">
      <section className="panel dash-panel"><SectionHead title="发布趋势" description="近 7 天的发布任务" action={<span className="chart-legend"><i />已验证<i />其他发布</span>} />
        {recent ? <ReleaseTrend data={recent} /> : result.loading ? <Loading /> : <Empty title="发布趋势暂不可用" icon={Activity} />}
      </section>
      <section className="panel dash-panel"><SectionHead title="项目速览" action={<TextLink href="/projects">全部项目</TextLink>} />
        {projects?.length ? <div className="compact-list">{projects.slice(0, 4).map(project => <Link key={project.id} href={"/projects/" + project.id}><span className="item-icon"><Folder size={18} /></span><span><strong>{project.name}</strong><small>{project.slug}</small></span><ChevronRight size={16} /></Link>)}</div> :
          result.loading ? <Loading /> : <Empty title={projects ? "暂无项目" : "项目列表暂不可用"} description={projects && "创建发布后，项目会显示在这里。"} icon={Folder} />}
      </section>
    </div>
    <section className="panel dash-panel"><SectionHead title="近期发布" action={<TextLink href="/deployments">查看发布记录</TextLink>} />
      {recent?.length ? <DeploymentTable deployments={recent.slice(0, 5)} projects={projects} /> : result.loading ? <Loading /> : <Empty title={recent ? "暂无发布记录" : "发布记录暂不可用"} icon={Activity} />}
    </section>
  </>;
}

function ProjectCover({ source }: { source?: string | null }) {
  const [unavailable, setUnavailable] = useState("");
  const url = webUrl(source);
  if (!url?.startsWith("https://") || unavailable === url) return null;
  return <img className="project-cover" src={url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer"
    onError={() => setUnavailable(url)} />;
}

export function Projects({ workspace }: { workspace: Workspace }) {
  const load = useCallback((signal: AbortSignal) => items<Project>("/projects", workspace.id, signal), [workspace.id]);
  const { data, error, loading, reload } = useResource(["projects", workspace.id], load);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("active");
  const [view, setView] = useState<"cards" | "list">("cards");
  const projects = data?.filter(project => {
    const scope = filter === "all" || Boolean(project.archivedAt) === (filter === "archived");
    const search = [project.name, project.slug, project.description, project.projectType ?? defaultProjectType, ...(project.tags ?? [])]
      .join(" ").toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
    return scope && search;
  });
  return <>
    <Header title="项目" description="浏览静态项目、版本和发布目标。" actions={canWrite(workspace) && <NewRelease />} />
    <div className="toolbar"><label className="search"><Search size={17} /><input type="search" aria-label="搜索项目" placeholder="搜索项目名称或标识" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <select className="select-control" aria-label="项目状态" value={filter} onChange={event => setFilter(event.target.value)}><option value="active">当前项目</option><option value="archived">已归档</option><option value="all">全部项目</option></select>
      <div className="project-view-options" role="group" aria-label="项目显示方式">
        <button type="button" className="button secondary compact" aria-pressed={view === "cards"} onClick={() => setView("cards")}><LayoutGrid size={15} />卡片视图</button>
        <button type="button" className="button secondary compact" aria-pressed={view === "list"} onClick={() => setView("list")}><List size={15} />列表视图</button>
      </div>
    </div>
    <Problem message={error} retry={reload} />
    {projects?.length ? <ul className={view === "cards" ? "project-grid" : "project-list"} aria-label={view === "cards" ? "项目卡片" : "项目列表"} role="list">{projects.map(project => <li key={project.id}><Link className="panel project-card" href={"/projects/" + project.id}>
      {view === "cards" && <ProjectCover source={project.coverUrl} />}
      <div className="project-card-top"><span className="item-icon"><Folder size={21} /></span>{project.archivedAt && <Status value="ARCHIVED" />}<ArrowUpRight size={17} /></div>
      <div className="project-card-title"><h2>{project.name}</h2><code>{project.slug}</code></div>{project.description && <p>{project.description}</p>}
      <div className="project-card-foot"><span>{project.projectType ?? defaultProjectType}</span><span>{project.routing === "SPA" ? "SPA 路由" : "静态路由"}</span><time>{formatDate(project.updatedAt ?? project.createdAt)}</time></div>
    </Link></li>)}</ul> : loading ? <Loading /> : data && <section className="panel"><Empty title={query || filter !== "active" ? "没有匹配的项目" : "暂无项目"} description={query ? "调整搜索词或项目状态后重试。" : undefined} action={!query && filter === "active" && canWrite(workspace) && <NewRelease />} icon={Folder} /></section>}
  </>;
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
  return <>
    <section className="panel form-panel"><SectionHead title="项目信息" />
      <form className="stack" onSubmit={save}>
        <Field label="项目名称"><input name="name" defaultValue={project.name} required maxLength={100} disabled={!canWrite(workspace)} /></Field>
        <Field label="项目说明"><textarea name="description" defaultValue={project.description ?? ""} rows={3} maxLength={1000} disabled={!canWrite(workspace)} /></Field>
        <div className="form-columns">
          <Field label="项目类型"><input name="projectType" defaultValue={project.projectType ?? defaultProjectType} required maxLength={60} disabled={!canWrite(workspace)} /></Field>
          <Field label="路由模式"><select name="routing" defaultValue={project.routing} disabled={!canWrite(workspace)}><option value="STATIC">静态文件</option><option value="SPA">单页应用（SPA）</option></select></Field>
        </div>
        <Field label="封面图片地址" help="填写公网 HTTPS 图片地址。留空可清除封面。"><input name="coverUrl" type="url" maxLength={2048} defaultValue={project.coverUrl ?? ""} placeholder="https://example.com/cover.png" disabled={!canWrite(workspace)} /></Field>
        {canWrite(workspace) && <div><button className="button primary" disabled={busy}>保存设置</button></div>}
      </form>
      <Problem message={error} />{notice && <div className="notice good" role="status"><CheckCircle2 size={17} />{notice}</div>}
    </section>
    {canAdmin(workspace) && <section className="panel form-panel admin-danger"><SectionHead title="项目管理" />
      <div className="action-row"><span><strong>{project.archivedAt ? "恢复项目" : "归档项目"}</strong><small>归档状态可在项目列表中筛选。</small></span><button className="button secondary" disabled={busy} onClick={() => void mutate("PATCH", { archived: !project.archivedAt })}><Archive size={16} />{project.archivedAt ? "恢复" : "归档"}</button></div>
      <div className="action-row"><span><strong>删除项目</strong><small>请求删除当前工作空间中的项目。</small></span><button className="button danger-button" disabled={busy} onClick={() => setConfirmDelete(true)}><Trash2 size={16} />删除</button></div>
      {confirmDelete && <div className="confirm-box" role="group" aria-label="确认删除项目"><p>确定删除「{project.name}」？</p><div className="inline-actions"><button className="button secondary" onClick={() => setConfirmDelete(false)} disabled={busy}>取消</button><button className="button danger-button" onClick={() => void mutate("DELETE")} disabled={busy}>确认删除</button></div></div>}
    </section>}
  </>;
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
  return <section className="panel form-panel">
    <SectionHead title={target.name ?? "托管目标"} action={<ProviderLabel provider={target.provider} />} />
    {target.url && <p><External url={target.url} /></p>}
    {loading && !data ? <Loading /> : data?.length ? <div className="detail-list">{data.map(domain => <div className="domain-row" key={domain.id}>
      <span className="item-icon"><Globe2 size={17} /></span><span><strong>{domain.status === "ACTIVE" && domain.tlsStatus === "ACTIVE" ? <External url={"https://" + domain.hostname + "/"} /> : domain.hostname}</strong><small>DNS {domain.dnsStatus ?? "—"} · TLS {domain.tlsStatus ?? "—"}</small>
      {Array.isArray(domain.records) && domain.records.map(record => <small key={record.type + record.name + record.value}><code>{record.type} {record.name} → {record.value}</code></small>)}</span><Status value={domain.status} />
      {canAdmin(workspace) && <div className="inline-actions"><button className="button secondary compact" disabled={Boolean(busy)} onClick={() => void mutate(domain.id, "/domains/" + domain.id + "/verify", "POST")}>验证</button>
      {pendingDelete === domain.id ? <><button className="button danger-button compact" disabled={Boolean(busy)} onClick={() => void mutate(domain.id, "/domains/" + domain.id, "DELETE")}>确认移除</button><button className="icon-button" aria-label="取消移除" onClick={() => setPendingDelete("")}><X size={16} /></button></> :
        <button className="icon-button" aria-label={"移除 " + domain.hostname} onClick={() => setPendingDelete(domain.id)} disabled={Boolean(busy)}><Trash2 size={16} /></button>}</div>}
    </div>)}</div> : data && <p className="muted">暂无自定义域名。</p>}
    <Problem message={error ?? failure} />
    {notice && <div className="notice good" role="status"><CheckCircle2 size={17} />{notice}</div>}
    {canBind && <><form className="stack" onSubmit={event => { event.preventDefault(); setConfirmBind(true); }}>
      <div className="form-columns">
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
      </div>
      {managedDnsAvailable && zones.error && <Problem message="无法读取可用的 DNS 区域。" retry={zones.reload} />}
      <div><button className="button secondary" disabled={Boolean(busy) || !canonicalHostname || selectionUnavailable || confirmBind}><Plus size={16} />{configuringExistingDomain ? "配置 DNS" : "添加域名"}</button></div>
    </form>{confirmBind && !selectionUnavailable && <div className="confirm-box" role="group" aria-label="确认绑定域名">
      <p>{configuringExistingDomain ? `确认已获授权为「${canonicalHostname}」配置 DNS。` : `确认已获授权将「${canonicalHostname}」绑定到此目标。继续后将向托管平台提交绑定。`}
        {dnsZone ? ` 将通过 ${dnsProviderNames[dnsZone.provider]} 在「${dnsZone.zone}」配置记录。` : workersDomain ? " Cloudflare Workers 将配置所需的 DNS 记录。" : ""}</p>
      <div className="inline-actions">
        <button className="button secondary" disabled={Boolean(busy)} onClick={() => setConfirmBind(false)}>取消</button>
        <button className="button primary" disabled={Boolean(busy)} onClick={bind}>{configuringExistingDomain ? (failure ? "重试 DNS 配置" : "确认配置 DNS") : "确认绑定"}</button>
      </div>
    </div>}</>}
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

function TargetVersionComparison({ targets, versions }: { targets: Target[]; versions: Version[] }) {
  const byId = new Map(versions.map(version => [version.id, version]));
  const latest = versions.reduce<Version | undefined>((current, version) =>
    !current || version.number > current.number ? version : current, undefined);
  return <section className="panel form-panel" aria-label="托管目标版本对比">
    <SectionHead title="托管目标版本对比" description={latest ? "最新保存版本 v" + latest.number : "暂无保存版本"} />
    {targets.length ? <div className="detail-list">{targets.map(target => {
      const active = target.currentVersionId ? byId.get(target.currentVersionId) : undefined;
      return <div className="target-row" key={target.id}>
        <ProviderLabel provider={target.provider} />
        <span><strong>{target.name ?? target.remoteProjectId ?? target.id}</strong>
          <small>{active ? "当前版本 v" + active.number + (active.id === latest?.id ? " · 已是最新版本" : " · 有更新版本") :
            target.currentVersionId ? "当前版本详情不可用" : "暂无已发布版本"}</small></span>
        <External url={target.url} />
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
  const [tab, setTab] = useState("overview");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState("");
  const [historyTarget, setHistoryTarget] = useState("");
  const [reported, setReported] = useState(false);
  const activeHistory = data?.targets.find(target => target.id === historyTarget);
  const tabs = [{ id: "overview", label: "概览" }, { id: "versions", label: "版本" }, { id: "deployments", label: "发布记录" }, { id: "github", label: "GitHub" }, { id: "migrations", label: "跨平台迁移" }, { id: "domains", label: "域名" }, { id: "settings", label: "设置" }, { id: "report", label: "举报" }];
  if (!data) return <><Go href="/projects" kind="ghost"><ArrowLeft size={16} />返回项目</Go><Problem message={error} retry={reload} />{loading && <Loading />}</>;
  const { project, targets, versions, deployments } = data;
  const release = "/deployments/new/" + project.id;
  const writable = canWrite(workspace) && !project.archivedAt;
  async function download(version: Version) {
    setFailure(""); setBusy(version.id);
    try { await downloadVersion(workspace.id, version); }
    catch (error) { setFailure(errorText(error)); }
    finally { setBusy(""); }
  }
  return <>
    <Header title={project.name} description={project.description || project.slug} eyebrow={<Link className="back-link" href="/projects"><ArrowLeft size={15} />所有项目</Link>} actions={writable && <NewRelease href={release} />} />
    <div className="tabs" role="tablist" aria-label="项目详情">{tabs.map(value => <button key={value.id} role="tab" aria-selected={tab === value.id} onClick={() => { setTab(value.id); setFailure(""); }}>{value.label}</button>)}</div>
    <Problem message={error ?? failure} retry={error ? reload : undefined} />
    {tab === "overview" && <div className="project-overview">
      <TargetVersionComparison targets={targets} versions={versions} />
      <section className="panel form-panel"><SectionHead title="项目信息" /><ProjectCover source={project.coverUrl} />
        <dl className="info-grid"><div><dt>项目标识</dt><dd><code>{project.slug}</code></dd></div><div><dt>项目类型</dt><dd>{project.projectType ?? defaultProjectType}</dd></div><div><dt>路由模式</dt><dd>{project.routing === "SPA" ? "单页应用（SPA）" : "静态文件"}</dd></div><div><dt>已保存版本</dt><dd>{versions.length}</dd></div><div><dt>创建时间</dt><dd>{formatDate(project.createdAt)}</dd></div></dl>
      </section>
    </div>}
    {tab === "versions" && <section className="panel form-panel"><SectionHead title="产物版本" description="下载版本原件，或选择一个已有版本重新发布。" />
      {versions.length ? <div className="detail-list">{versions.map(version => <div className="version-row" key={version.id}>
        <span className="item-icon"><Layers3 size={19} /></span>
        <span><strong>v{version.number}{version.message ? " · " + version.message : ""}</strong><small>{[(version.githubSourceKey || version.canDownload === false) && "GitHub 来源", version.filename ?? version.artifact?.filename ?? version.artifact?.originalName, formatBytes(version.size ?? version.artifact?.size ?? version.artifact?.totalBytes), formatDate(version.createdAt)].filter(Boolean).join(" · ")}</small></span>
        <div className="inline-actions">{version.canDownload !== false && !version.githubSourceKey && <button className="button secondary compact" onClick={() => void download(version)} disabled={Boolean(busy)}><Download size={15} />下载</button>}{writable && <Go href={release + "/" + version.id} kind="ghost">发布<ArrowRight size={14} /></Go>}</div>
      </div>)}</div> :
        <Empty title="暂无版本" icon={HardDrive} action={writable && <NewRelease href={release} />} />}
    </section>}
    {tab === "deployments" && <>
      <section className="panel dash-panel"><SectionHead title="发布记录" />{deployments.length ? <DeploymentTable deployments={deployments} projects={[project]} /> : <Empty title="暂无发布记录" icon={Activity} />}</section>
      {targets.some(target => target.remoteProjectId) && <div className="toolbar"><label className="field"><span>托管平台历史</span><select className="select-control" value={historyTarget} onChange={event => setHistoryTarget(event.target.value)}><option value="">选择托管目标</option>{targets.filter(target => target.remoteProjectId).map(target => <option key={target.id} value={target.id}>{target.name ?? target.remoteProjectId}</option>)}</select></label></div>}
      {activeHistory && <TargetHistory workspace={workspace} target={activeHistory} />}
    </>}
    {tab === "github" && <GitHubSource workspace={workspace} project={project} targets={targets} versions={versions} reloadProject={reload} />}
    {tab === "migrations" && <ProjectMigration workspace={workspace} project={project} targets={targets} versions={versions} deployments={deployments}
      reloadProject={reload} onDomains={() => setTab("domains")} />}
    {tab === "domains" && <div className="stack">{targets.length ? targets.map(target => <TargetDomains key={target.id} workspace={workspace} target={target} />) : <section className="panel"><Empty title="暂无可关联的托管目标" description="完成首次发布后可在这里管理自定义域名。" icon={Globe2} /></section>}</div>}
    {tab === "settings" && <ProjectSettings workspace={workspace} project={project} reload={reload} />}
    {tab === "report" && <section className="panel form-panel"><SectionHead title="举报项目" />
      {reported ? <p role="status">举报已提交给工作空间管理员。</p> : <form className="stack" onSubmit={async event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        setBusy("report"); setFailure("");
        try {
          await api(path + "/reports", workspace.id, { body: { reason: fields.get("reason") } });
          setReported(true);
        } catch (error) { setFailure(errorText(error)); }
        finally { setBusy(""); }
      }}>
        <Field label="问题说明"><textarea name="reason" required minLength={5} maxLength={2000} rows={4} /></Field>
        <div><button className="button secondary" disabled={Boolean(busy)}>提交举报</button></div>
      </form>}
    </section>}
  </>;
}
