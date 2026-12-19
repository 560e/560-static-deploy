"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Activity, ArrowRight, ArrowUpRight, BookOpen, Boxes, ChevronDown, ChevronRight, CircleUserRound, Ellipsis, Eye, EyeOff, KeyRound, LayoutGrid, LockKeyhole, LogOut, Moon, QrCode, Server, Settings2, Sun, UserRound, UsersRound, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { loginNamePattern } from "../../../packages/security/src/login-name";
import { accentColorPattern, defaultSiteAppearance, displayModes, siteSettingsPath, type DisplayMode, type SiteSettings } from "../../../packages/site-settings";
import { api, ApiError, errorText, useResource } from "../lib/api";
import { themeInk } from "../lib/appearance";
import type { Session, Workspace } from "../lib/models";
import { roleNames } from "../lib/models";
import { Accounts, Developer, Team } from "./admin";
import { AccountSettings, AvatarSettings } from "./account-settings";
import { Button } from "./button";
import { BatchDetail, Deployments, ReleaseDetail } from "./deployments";
import { LoginScene } from "./login-scene";
import { NewProject } from "./new-project";
import { Dashboard, ProjectDetail, Projects } from "./projects";
import { PlatformOperations } from "./platform-operations";
import { ReleaseWizard } from "./release-wizard";
import { Settings } from "./settings";
import { SiteAppearancePanel } from "./site-appearance";
import { SiteCopyright, SiteSettingsPanel } from "./site-settings";
import { InlineWechatLogin, SsoAccountPanel, SsoSettingsPanel, useSilentWechatLogin, useSso } from "./sso";
import { Brand, Empty, Field, Loading, Problem } from "./ui";
import { WorkspaceManagement } from "./workspace-management";
import { ProviderUsagePage } from "./provider-usage";

const navigation = [
  { heading: "工作空间", links: [
    { href: "/", label: "概览", icon: LayoutGrid },
    { href: "/projects", label: "项目", icon: Boxes },
  ] },
  { heading: "管理", links: [
    { href: "/accounts", label: "托管账户", icon: Server },
    { href: "/team", label: "成员与权限", icon: UsersRound },
    { href: "/developer", label: "开发接入", icon: KeyRound },
    { href: "/settings", label: "系统设置", icon: Settings2 },
  ] },
  { heading: "平台", globalOnly: true, links: [
    { href: "/platform", label: "平台管理", icon: Activity }
  ] }
];

const mobileNavigation = [...navigation[0].links, navigation[1].links[0]];

function currentPage(pathname: string, href: string) {
  return pathname === href || (href !== "/" && pathname.startsWith(href + "/"));
}

function writeWorkspacePreference(id: string) {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = "deploy560-workspace=" + encodeURIComponent(id) + "; Path=/; SameSite=Lax; Max-Age=31536000" + secure;
}

const siteSettingsKey = ["site-settings"] as const;
const emptyFavicon = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=";

const credentials = z.object({
  account: z.string().trim().pipe(z.union([z.email().max(200), z.string().regex(loginNamePattern)], {
    error: "请输入有效的邮箱或用户名。",
  })),
  password: z.string().min(1, "请输入密码。").max(128, "密码最多 128 个字符。"),
});

function ThemeToggle({ onToggle }: { onToggle(): void }) {
  return <button type="button" className="icon-button" title="切换显示主题" aria-label="切换显示主题" onClick={onToggle}>
    <Sun size={18} className="theme-sun" aria-hidden="true" /><Moon size={18} className="theme-moon" aria-hidden="true" />
  </button>;
}

function Login({ settings, notice, onToggleTheme, onSuccess }: {
  settings: SiteSettings; notice: string; onToggleTheme(): void; onSuccess(session: Session): void;
}) {
  const sso = useSso("LOGIN");
  const [showPassword, setShowPassword] = useState(false);
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { register, handleSubmit, setError, formState: { errors, isSubmitting } } = useForm<z.input<typeof credentials>, unknown, z.output<typeof credentials>>({
    resolver: zodResolver(credentials),
    defaultValues: { account: "", password: "" },
  });
  const checkingBrowser = useSilentWechatLogin(sso.status.data?.browserReuse === true && !params.has("sso") &&
    !currentPage(pathname, "/platform") && !isSubmitting && !sso.starting, onSuccess);
  const submit = handleSubmit(async ({ account, password }) => {
    if (!sso.passwordLoginEnabled) return;
    const body = account.includes("@") ? { email: account, password } : { username: account, password };
    try {
      if (sso.pendingScan) {
        const result = await api<Session>("/auth/sso/bind", undefined, { body: { scan: sso.pendingScan, credentials: body } });
        router.replace("/");
        onSuccess(result);
      } else onSuccess(await api<Session>("/auth/login", undefined, { body }));
    }
    catch (error) { setError("root.server", { message: errorText(error) }); }
  });
  return <LoginScene settings={settings} themeToggle={<ThemeToggle onToggle={onToggleTheme} />}>
    <div className="login-form-wrap">
      <h1>{sso.pendingScan ? "绑定微信并登录" : "登录工作台"}</h1>
      <p>{sso.pendingScan ? "微信验证已完成。请用已注册的工作台账号和密码完成绑定。" :
        sso.passwordLoginEnabled ? "管理你的静态站点、版本和托管目标。" : "使用微信扫码登录"}</p>
      {sso.status.data?.enabled && sso.passwordLoginEnabled && !sso.pendingScan &&
        <div className="login-methods">
          <strong>账号登录</strong>
          <button type="button" aria-label="五六零微信扫码登录" disabled={isSubmitting || sso.starting}
            onClick={() => void sso.start({ mode: "LOGIN" })}>
            <QrCode size={17} aria-hidden="true" />{sso.starting ? "正在跳转…" : "微信扫码"}
          </button>
        </div>}
      <div className="stack">
        {notice && <div className="notice good" role="status">{notice}</div>}
        <Problem message={sso.problem} />
        {sso.status.loading && <Loading label="正在读取登录方式" />}
        {!sso.status.loading && sso.passwordLoginEnabled && <form className="stack" noValidate onSubmit={submit}>
          <fieldset className="field-group">
            <legend className="sr-only">工作台账号</legend>
            <div className="field-group-body">
              <Field label="邮箱或用户名">
                <span className="login-input"><UserRound size={20} aria-hidden="true" />
                  <input required aria-invalid={Boolean(errors.account)} autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder="输入邮箱或用户名" {...register("account")} />
                </span>
              </Field>
              <div className="login-password">
                <Field label="密码">
                  <span className="login-input"><LockKeyhole size={19} aria-hidden="true" />
                    <input type={showPassword ? "text" : "password"} required aria-invalid={Boolean(errors.password)} autoComplete="current-password" placeholder="输入密码" {...register("password")} />
                  </span>
                </Field>
                <button className="icon-button" type="button" title={showPassword ? "隐藏密码" : "显示密码"} onClick={() => setShowPassword(value => !value)}>
                  {showPassword ? <EyeOff size={19} /> : <Eye size={19} />}
                </button>
              </div>
            </div>
          </fieldset>
          <Problem message={errors.account?.message ?? errors.password?.message ?? errors.root?.server?.message} />
          <Button variant="primary" type="submit" className="login-submit" disabled={isSubmitting || sso.starting}>{isSubmitting ? "登录中…" : sso.pendingScan ? "绑定并登录" : "登录"}<ArrowRight size={17} /></Button>
        </form>}
        {!sso.passwordLoginEnabled && !sso.status.data?.enabled && <Problem message="微信扫码登录当前不可用，请联系平台管理员。" />}
        {sso.pendingScan && <Link className="button secondary" href="/">返回登录</Link>}
        {checkingBrowser && <Loading label="正在检查五六零账号会话" />}
        {sso.status.data?.enabled && !sso.passwordLoginEnabled && !checkingBrowser &&
          <InlineWechatLogin onSuccess={onSuccess} onPolicyChange={sso.status.reload} />}
      </div>
    </div>
  </LoginScene>;
}

export function Workbench({ initialSiteSettings, initialSession, initialWorkspaceId }: {
  initialSiteSettings: SiteSettings;
  initialSession?: Session | null;
  initialWorkspaceId?: string;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const pathname = usePathname();
  const siteSettings = useResource(siteSettingsKey, signal => api<SiteSettings>(siteSettingsPath, undefined, { signal }));
  const settings = siteSettings.data ?? initialSiteSettings;
  const appearance = settings.appearance ?? defaultSiteAppearance;
  const [session, setSession] = useState<Session | null | undefined>(initialSession);
  const [loginNotice, setLoginNotice] = useState("");
  const [sessionError, setSessionError] = useState("");
  const [workspaceId, setWorkspaceId] = useState<string | undefined>(initialWorkspaceId);
  const [menuOpen, setMenuOpen] = useState(false);
  const [browserMode, setBrowserMode] = useState<DisplayMode | null | undefined>(undefined);
  const theme = browserMode ?? appearance.defaultMode;
  const [logoutError, setLogoutError] = useState("");
  const [logoutBusy, setLogoutBusy] = useState(false);
  const mobileMenuButton = useRef<HTMLButtonElement>(null);
  const mobileDismissButton = useRef<HTMLButtonElement>(null);

  const dismissNavigation = useCallback(() => {
    setMenuOpen(false);
    requestAnimationFrame(() => mobileMenuButton.current?.focus());
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const smallScreen = matchMedia("(max-width: 820px)");
    const closeOnResize = () => { if (!smallScreen.matches) setMenuOpen(false); };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismissNavigation();
    };
    mobileDismissButton.current?.focus();
    smallScreen.addEventListener("change", closeOnResize);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      smallScreen.removeEventListener("change", closeOnResize);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [menuOpen, dismissNavigation]);

  const refreshSession = useCallback(async (signal?: AbortSignal) => {
    setSessionError("");
    try {
      const result = await api<Session>("/auth/session", undefined, { signal });
      if (!signal?.aborted) setSession(result);
    } catch (error) {
      if (signal?.aborted) return;
      if (error instanceof ApiError && error.status === 401) setSession(null);
      else setSessionError(errorText(error));
    }
  }, []);

  const finishLogin = useCallback((result: Session) => {
    setLoginNotice("");
    setSession(result);
    router.refresh();
  }, [router]);

  useEffect(() => {
    const storedTheme = localStorage.getItem("560deploy-theme") as DisplayMode | null;
    setBrowserMode(storedTheme && displayModes.includes(storedTheme) ? storedTheme : null);
    const storedWorkspace = localStorage.getItem("560deploy-workspace");
    setWorkspaceId(storedWorkspace ?? initialWorkspaceId ?? "");
    const controller = new AbortController();
    void refreshSession(controller.signal);
    return () => controller.abort();
  }, [refreshSession, initialWorkspaceId]);

  useEffect(() => {
    if (browserMode === undefined) return;
    const preferred = matchMedia("(prefers-color-scheme: dark)");
    const color = accentColorPattern.test(appearance.accentColor) ? appearance.accentColor : defaultSiteAppearance.accentColor;
    const apply = () => {
      const dark = theme === "dark" || (theme === "system" && preferred.matches);
      const root = document.documentElement;
      root.dataset.theme = dark ? "dark" : "light";
      root.style.setProperty("--theme-color", color);
      root.style.setProperty("--theme-ink", themeInk(color, dark));
    };
    apply();
    preferred.addEventListener("change", apply);
    return () => preferred.removeEventListener("change", apply);
  }, [browserMode, theme, appearance.accentColor]);

  const workspace = session?.workspaces.find(value => value.id === workspaceId) ?? session?.workspaces[0];
  useEffect(() => {
    if (workspaceId !== undefined && workspace?.id && workspace.id !== initialWorkspaceId) {
      writeWorkspacePreference(workspace.id);
    }
  }, [initialWorkspaceId, workspace?.id, workspaceId]);
  const parts = pathname.split("/").filter(Boolean);
  const newProject = parts[0] === "projects" && parts[1] === "new" && parts.length === 2;
  const navigationPath = parts[0] === "deployments" ? "/projects" : pathname;
  const title = pathname === "/settings/account" ? "账号设置" : newProject ? "新建项目" : parts[0] === "deployments" && parts[1] === "new" ? "新建发布" : navigation.flatMap(group => group.links).find(item => currentPage(navigationPath, item.href))?.label ?? "工作台";

  function pickTheme(value: DisplayMode | null) {
    setBrowserMode(value);
    if (value === null) localStorage.removeItem("560deploy-theme");
    else localStorage.setItem("560deploy-theme", value);
  }

  function toggleTheme() {
    pickTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
  }

  function selectWorkspace(value: string) {
    localStorage.setItem("560deploy-workspace", value);
    writeWorkspacePreference(value);
    setWorkspaceId(value);
    setMenuOpen(false);
    router.push("/");
  }

  function addWorkspace(created: Workspace) {
    setSession(current => current && current.user.id === session?.user.id && !current.workspaces.some(item => item.id === created.id)
      ? { ...current, workspaces: [...current.workspaces, created] }
      : current);
  }

  async function applySiteSettings(updated: Partial<SiteSettings>) {
    await queryClient.cancelQueries({ queryKey: siteSettingsKey });
    queryClient.setQueryData<SiteSettings>(siteSettingsKey, (current = initialSiteSettings) => ({ ...current, ...updated }));
  }

  function endSession(notice = "") {
    queryClient.clear();
    if (siteSettings.data) queryClient.setQueryData(siteSettingsKey, siteSettings.data);
    setLoginNotice(notice);
    setSession(null);
    router.replace("/");
    router.refresh();
  }

  async function logout() {
    if (menuOpen) dismissNavigation();
    setLogoutBusy(true);
    setLogoutError("");
    try {
      await api("/auth/logout", workspace?.id, { method: "POST" });
      endSession();
    } catch (error) { setLogoutError(errorText(error)); }
    finally { setLogoutBusy(false); }
  }

  const documentMetadata = <><title>{settings.title}</title><link rel="icon" href={settings.iconUrl || emptyFavicon} /></>;
  if (session === undefined || (session && session.workspaces.length > 1 && workspaceId === undefined)) {
    return <>{documentMetadata}<main className="loading-screen">{sessionError ? <Problem message={sessionError} retry={() => void refreshSession()} /> : <Loading label="正在连接工作台" />}</main></>;
  }
  if (session === null) return <>{documentMetadata}<Login settings={settings} notice={loginNotice} onToggleTheme={toggleTheme} onSuccess={finishLogin} /></>;
  const siteSettingsPanel = session.user.globalAdmin && <SiteSettingsPanel settings={siteSettings.data} error={siteSettings.error} reload={siteSettings.reload}
    onSaved={applySiteSettings} />;
  const accountSettings = <>
    <AvatarSettings key={session.user.id} url={session.user.avatarUrl} onSaved={avatarUrl => setSession(current =>
      current?.user.id === session.user.id ? { ...current, user: { ...current.user, avatarUrl } } : current)} />
    {session.user.globalAdmin && <AccountSettings userId={session.user.id} onPasswordChanged={() => endSession("密码已更新，请重新登录")} />}
  </>;
  const avatar = session.user.avatarUrl && <img className="user-avatar-image" src={session.user.avatarUrl} alt="" />;
  const appearancePanel = <SiteAppearancePanel appearance={appearance} globalAdmin={session.user.globalAdmin}
    browserMode={browserMode ?? null} onBrowserMode={pickTheme} onSaved={applySiteSettings} />;
  const workspaceManagement = {
    workspaces: session.workspaces,
    activeWorkspaceId: workspace?.id,
    onCreated: addWorkspace,
    onSwitch: selectWorkspace,
  };
  if (!workspace) return <>{documentMetadata}<main className="loading-screen">
    <Brand large settings={settings} />
    <Empty title="暂无可用工作空间" description={session.user.globalAdmin ? undefined : "请联系管理员加入工作空间。"} action={<button className="button secondary" onClick={() => void logout()} disabled={logoutBusy}>退出登录</button>} />
    <Problem message={logoutError} />
    {pathname === "/settings/account" ? accountSettings : <Link className="button secondary" href="/settings/account">账号设置</Link>}
    <SsoAccountPanel returnTo={pathname === "/settings/wechat" ? "/settings/wechat" : undefined} />
    {session.user.globalAdmin && <SsoSettingsPanel />}
    {session.user.globalAdmin && <WorkspaceManagement {...workspaceManagement} />}
    {session.user.globalAdmin && appearancePanel}
    {siteSettingsPanel}
    <SiteCopyright className="login-footer" text={settings.copyrightText} />
  </main></>;

  let screen;
  switch (parts[0]) {
    case undefined: screen = <Dashboard workspace={workspace} />; break;
    case "projects":
      screen = parts[1] === "releases" ? <Deployments workspace={workspace} /> :
        newProject ? <NewProject key={workspace.id} workspace={workspace} /> :
        parts[1] ? <ProjectDetail key={pathname} workspace={workspace} id={parts[1]} /> : <Projects workspace={workspace} />;
      break;
    case "deployments":
      screen = parts[1] === "new" ? <ReleaseWizard key={pathname} workspace={workspace} projectId={parts[2]} versionId={parts[3]} /> :
        parts[1] === "batch" && parts[2] ? <BatchDetail workspace={workspace} id={parts[2]} /> :
        parts[1] ? <ReleaseDetail key={pathname} workspace={workspace} id={parts[1]} /> : <Deployments workspace={workspace} />;
      break;
    case "accounts": screen = parts[1] === "usage" ? <ProviderUsagePage workspace={workspace} /> : <Accounts workspace={workspace} />; break;
    case "team": screen = <Team workspace={workspace} />; break;
    case "developer": screen = <Developer workspace={workspace} />; break;
    case "settings": screen = <Settings pathname={pathname} workspace={workspace} siteSettings={siteSettingsPanel} globalAdmin={session.user.globalAdmin}
      appearance={appearancePanel} accountSettings={accountSettings} />; break;
    case "platform": screen = session.user.globalAdmin ? <PlatformOperations {...workspaceManagement} /> : <Empty title="需要平台管理员权限" />; break;
    default: screen = <Empty title="页面不存在" action={<Link className="button secondary" href="/">返回概览</Link>} />;
  }

  return <>{documentMetadata}<div className="shell">
    <a href="#main-content" className="skip-navigation" tabIndex={menuOpen ? -1 : undefined} aria-hidden={menuOpen}>跳到主要内容</a>
    <button type="button" tabIndex={-1} aria-hidden="true" className={"menu-scrim " + (menuOpen ? "visible" : "")} onClick={dismissNavigation} />
    <aside id="console-sidebar" className={"sidebar " + (menuOpen ? "open" : "")}>
      <Link href="/" className="brand-link" onClick={() => setMenuOpen(false)}><Brand settings={settings} /></Link>
      <button ref={mobileDismissButton} className="icon-button mobile-dismiss" aria-label="关闭导航" onClick={dismissNavigation}><X size={19} /></button>
      {session.workspaces.length > 1 && <label className="workspace-picker"><span className="workspace-icon">{workspace.name.slice(0, 1).toUpperCase()}</span><span><small>当前工作空间</small><strong>{workspace.name}</strong></span><ChevronDown size={16} />
        <select aria-label="切换工作空间" value={workspace.id} onChange={event => selectWorkspace(event.target.value)}>
          {session.workspaces.map(value => <option key={value.id} value={value.id}>{value.name}</option>)}
        </select>
      </label>}
      <nav className="navigation" aria-label="主导航">{navigation.filter(group => !group.globalOnly || session.user.globalAdmin).map(group => <div className="nav-group" key={group.heading}>
        <span>{group.heading}</span>{group.links.map(item => {
          const selected = currentPage(navigationPath, item.href);
          return <Link key={item.href} href={item.href} aria-current={selected ? "page" : undefined} className={"nav-item" + (selected ? " selected" : "")} onClick={() => setMenuOpen(false)}>
            <span className="nav-icon"><item.icon size={17} strokeWidth={1.8} /></span>{item.label}
          </Link>;
        })}
      </div>)}</nav>
      <div className="sidebar-foot"><Link href="/developer#developer-guide" className="nav-item" onClick={() => setMenuOpen(false)}><BookOpen size={18} strokeWidth={1.8} />接入指南<ArrowUpRight size={14} className="guide-arrow" /></Link><div className="identity">
        <span className="avatar">{avatar || session.user.name?.slice(0, 1) || session.user.email.slice(0, 1).toUpperCase()}</span>
        <span><strong>{session.user.name || session.user.email}</strong><small>{roleNames[workspace.role] ?? workspace.role}</small></span>
        <button className="icon-button" aria-label="退出登录" title="退出登录" disabled={logoutBusy} onClick={() => void logout()}><LogOut size={17} /></button>
      </div></div>
    </aside>
    <div className="body-area" inert={menuOpen}>
      <header className="topbar"><div className="breadcrumbs"><Link href="/" className="crumb-root"><LayoutGrid size={15} aria-hidden="true" />工作台</Link><ChevronRight className="divider-crumb" size={13} aria-hidden="true" /><span>{title}</span></div><div className="top-actions">
        <ThemeToggle onToggle={toggleTheme} />
        <Link href="/settings/account" className="icon-button" aria-label="账号设置" title="账号设置">{avatar || <CircleUserRound size={20} />}<span>我的账户</span></Link>
      </div></header>
      <main className="content" id="main-content" data-view={parts[0] ?? "overview"} tabIndex={-1} key={workspace.id}>{logoutError && <Problem message={logoutError} />}{screen}</main>
      <SiteCopyright className="console-footer" text={settings.copyrightText} />
      <nav className="mobile-dock" aria-label="移动导航">
        {mobileNavigation.map(item => <Link key={item.href} href={item.href} aria-current={currentPage(navigationPath, item.href) ? "page" : undefined}>
          <item.icon size={20} strokeWidth={1.9} /><span>{item.label}</span>
        </Link>)}
        <button className={mobileNavigation.some(item => currentPage(navigationPath, item.href)) ? undefined : "selected"} type="button" ref={mobileMenuButton}
          aria-label="更多，打开导航" aria-expanded={menuOpen} aria-controls="console-sidebar" onClick={() => setMenuOpen(true)}>
          <Ellipsis size={22} /><span>更多</span>
        </button>
      </nav>
    </div>
  </div></>;
}
