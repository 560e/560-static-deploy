"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Activity, Building2, ChevronRight, CircleUserRound, ClipboardList, Gauge, Globe2, HardDrive, Palette, QrCode, Server, ShieldCheck } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { api, useResource } from "../lib/api";
import { canAdmin, formatBytes, roleNames, type Stats, type Workspace } from "../lib/models";
import { AccountQuotaPanel, AuditLogPanel, ProjectReportsPanel, ServiceStatusPanel } from "./admin-operations";
import { PublishingDomainPanel, PublishingPathRulePanel } from "./publishing-links";
import { SsoAccountPanel, SsoSettingsPanel } from "./sso";
import { Go, Header, Loading, Problem, SectionHead } from "./ui";

const settingsSections = [
  { key: "workspace", href: "/settings", label: "账户与工作空间", description: "查看当前工作空间、资源用量和五六零账号绑定。", icon: Building2 },
  { key: "account", href: "/settings/account", label: "账号设置", description: "管理自己的登录用户名和密码。", icon: CircleUserRound },
  { key: "wechat", href: "/settings/wechat", label: "微信登录", description: "管理微信公众号扫码登录和绑定入口。", icon: QrCode },
  { key: "appearance", href: "/settings/appearance", label: "外观", description: "调整主题颜色和显示模式。", icon: Palette },
  { key: "site", href: "/settings/site", label: "站点与域名", description: "管理站点品牌、统一发布域名和短码规则。", icon: Globe2 },
  { key: "service", href: "/settings/service-status", label: "服务状态", description: "检查数据库、Redis 和发布 Worker 的连接。", icon: Activity },
  { key: "quota", href: "/settings/quota", label: "托管账户配额", description: "查看或登记托管账户的配额和使用量。", icon: Gauge },
  { key: "reports", href: "/settings/reports", label: "项目举报", description: "查看举报并记录处理结果。", icon: ShieldCheck },
  { key: "audit", href: "/settings/audit", label: "操作日志", description: "查看当前工作空间的近期操作。", icon: ClipboardList },
] as const;

const previousSectionLinks: Record<string, string> = {
  "#settings-service-status": "/settings/service-status",
  "#settings-quota": "/settings/quota",
  "#settings-reports": "/settings/reports",
  "#settings-audit": "/settings/audit",
};

function WorkspaceSettings({ workspace }: { workspace: Workspace }) {
  const id = workspace.id;
  const usage = useResource(["settings", id], signal => api<Stats>("/system/stats", id, { signal }));

  return <>
    <div className="page-columns equal-columns panel-row">
      <section className="panel form-panel" aria-label="工作空间">
        <SectionHead title="工作空间" action={<Building2 size={20} aria-hidden="true" />} />
        <dl className="admin-facts">
          <div><dt>工作空间名称</dt><dd>{workspace.name}</dd></div>
          <div><dt>当前角色</dt><dd>{roleNames[workspace.role] ?? workspace.role}</dd></div>
          <div><dt>工作空间 ID</dt><dd><code>{workspace.id}</code></dd></div>
        </dl>
      </section>
      <section className="panel form-panel" aria-label="资源用量">
        <SectionHead title="资源用量" />
        <Problem message={usage.error} retry={usage.reload} />
        {usage.data ? <dl className="admin-facts">
          <div><dt><HardDrive size={16} aria-hidden="true" />产物存储</dt><dd>{formatBytes(usage.data.storageBytes)}</dd></div>
          <div><dt><Server size={16} aria-hidden="true" />可用托管平台</dt><dd>{usage.data.providers ?? "—"}</dd></div>
          <div><dt><Activity size={16} aria-hidden="true" />发布成功率</dt><dd>{usage.data.successRate != null ? new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 }).format(usage.data.successRate) + "%" : "—"}</dd></div>
        </dl> : usage.loading && <Loading />}
      </section>
    </div>
    <SsoAccountPanel />
  </>;
}

export function Settings({ pathname, workspace, appearance, siteSettings, accountSettings, globalAdmin }: {
  pathname: string; workspace: Workspace; appearance: ReactNode; siteSettings?: ReactNode; accountSettings?: ReactNode; globalAdmin: boolean;
}) {
  const router = useRouter();
  const path = pathname.replace(/\/$/, "");
  useEffect(() => {
    if (path !== "/settings") return;
    const hash = window.location.hash;
    const destination = hash === "#settings-site" ? (globalAdmin ? "/settings/site" : "/settings/appearance") : previousSectionLinks[hash];
    if (destination) router.replace(destination);
  }, [globalAdmin, path, router]);

  const sections = settingsSections.filter(section => {
    if (section.key === "workspace" || section.key === "appearance" || section.key === "account" || section.key === "wechat") return true;
    if (section.key === "site") return globalAdmin;
    return canAdmin(workspace);
  });
  const current = sections.find(section => section.href === path);
  const panels = {
    workspace: <WorkspaceSettings workspace={workspace} />,
    account: accountSettings,
    wechat: <><SsoAccountPanel returnTo="/settings/wechat" />{globalAdmin && <SsoSettingsPanel />}</>,
    appearance,
    site: <>{siteSettings}<PublishingDomainPanel workspace={workspace} /><PublishingPathRulePanel workspace={workspace} /></>,
    service: <ServiceStatusPanel workspaceId={workspace.id} />,
    quota: <AccountQuotaPanel key={workspace.id} workspaceId={workspace.id} />,
    reports: <ProjectReportsPanel key={workspace.id} workspaceId={workspace.id} />,
    audit: <AuditLogPanel workspaceId={workspace.id} />,
  };

  return <>
    <Header title={current?.key === "account" ? "账号设置" : "系统设置"} description={current?.key === "appearance" && !globalAdmin ? "调整此浏览器的显示模式。" : current?.description} />
    <div className="settings-layout">
      <nav className="panel settings-index" aria-label="设置分区">
        {sections.map(({ href, label, icon: Icon }) => <Link key={href} href={href} aria-current={href === current?.href ? "page" : undefined}>
          <Icon size={17} aria-hidden="true" />
          <span>{label}</span>
          <ChevronRight className="settings-chevron" size={14} aria-hidden="true" />
        </Link>)}
      </nav>
      <div className="page-column settings-page">
        {current ? panels[current.key] : <section className="panel form-panel" aria-label="此设置不可用">
          <SectionHead title="此设置不可用" />
          <div><Go href="/settings">返回账户与工作空间</Go></div>
        </section>}
      </div>
    </div>
  </>;
}
