"use client";

import { AdminOperations } from "./admin-operations";

import { Activity, BookOpen, CheckCircle2, Cloud, Code2, Copy, Eye, EyeOff, HardDrive, KeyRound, Monitor, Moon, Plus, Server, Settings2, ShieldCheck, Sun, Terminal, Trash2, UsersRound, Webhook, X } from "lucide-react";
import { type FormEvent, type ReactNode, useCallback, useState } from "react";
import { api, errorText, items, useResource } from "../lib/api";
import { canAdmin, formatBytes, formatDate, providerNames, roleNames, type Account, type ApiToken, type Member, type Provider, type ProviderId, type Stats, type Workspace } from "../lib/models";
import { Empty, Field, Header, Loading, Problem, ProviderMark, SectionHead, Status } from "./ui";

function accountIdField(provider: ProviderId) {
  return provider === "vercel" ? {
    label: "Vercel Team ID", pattern: "team_[A-Za-z0-9]{6,64}", placeholder: "输入以 team_ 开头的团队标识",
  } : {
    label: "Cloudflare Account ID", pattern: "[a-fA-F0-9]{32}", placeholder: "输入 32 位 Cloudflare 账户标识",
  };
}

function AccountTokenField({ replacement = false }: { replacement?: boolean }) {
  const [reveal, setReveal] = useState(false);
  return <Field label={replacement ? "新 API Token" : "API Token"} help={replacement ? "留空保留已保存的令牌。更换后请重新验证连接。" : "凭证通过加密保存。"}>
    <span className="password-field">
      <input name="token" placeholder="粘贴托管服务 API Token" required={!replacement} minLength={8} maxLength={4096} type={reveal ? "text" : "password"} autoComplete="off" />
      <button type="button" className="icon-button" aria-label={reveal ? "隐藏 Token" : "显示 Token"} onClick={() => setReveal(!reveal)}>{reveal ? <EyeOff size={17} /> : <Eye size={17} />}</button>
    </span>
  </Field>;
}

export function Accounts({ workspace }: { workspace: Workspace }) {
  const id = workspace.id;
  const load = useCallback(async (signal: AbortSignal) => {
    const [accounts, providers] = await Promise.all([items<Account>("/provider-accounts", id, signal), items<Provider>("/providers", id, signal)]);
    return { accounts, providers };
  }, [id]);
  const result = useResource(["account-management", id], load);
  const [show, setShow] = useState(false);
  const [provider, setProvider] = useState<ProviderId>("cloudflare-workers");
  const [active, setActive] = useState<{ id: string; mode: "view" | "edit" } | null>(null);
  const [failure, setFailure] = useState("");
  const [success, setSuccess] = useState("");
  const [busy, setBusy] = useState("");
  const writable = canAdmin(workspace);
  const providers = result.data?.providers ?? [];
  const available = providers.filter(item => item.available !== false);
  const selectedProvider = available.some(item => item.id === provider) ? provider : available[0]?.id ?? provider;
  const edgeOne = selectedProvider === "tencent-edgeone";
  const createIdField = accountIdField(selectedProvider);

  function open(accountId: string, mode: "view" | "edit") {
    setShow(false); setFailure(""); setSuccess("");
    setActive(current => current?.id === accountId && current.mode === mode ? null : { id: accountId, mode });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setFailure(""); setSuccess(""); setBusy("create");
    try {
      const fieldsForProvider = edgeOne ? { region: fields.get("region"), area: fields.get("area") } : { accountId: String(fields.get("accountId")).trim() };
      await api<Account>("/provider-accounts", id, { body: { provider: selectedProvider, name: String(fields.get("name")).trim(), token: String(fields.get("token")).trim(), ...fieldsForProvider } });
      setShow(false); setSuccess("托管账户已保存。"); result.reload();
    } catch (error) { setFailure(errorText(error)); }
    finally { setBusy(""); }
  }

  async function update(event: FormEvent<HTMLFormElement>, account: Account) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const name = String(fields.get("name")).trim();
    const token = String(fields.get("token") ?? "").trim();
    const identifier = String(fields.get("accountId") ?? "").trim();
    const accountId = account.provider === "vercel" ? identifier : identifier.toLowerCase();
    setFailure(""); setSuccess(""); setBusy("edit");
    try {
      await api<Account>("/provider-accounts/" + account.id, id, { method: "PATCH", body: {
        name,
        ...(token && { token }),
        ...(accountId && accountId !== account.accountId ? { accountId } : {}),
      } });
      setActive({ id: account.id, mode: "view" });
      setSuccess("托管账户已更新。");
      result.reload();
    } catch (error) { setFailure(errorText(error)); }
    finally { setBusy(""); }
  }

  async function test(account: Account) {
    setFailure(""); setSuccess(""); setBusy(account.id);
    try {
      const check = await api<{ status?: string; connection?: string; message?: string; code?: string; ok?: boolean }>("/provider-accounts/" + account.id + "/test", id, { method: "POST" });
      const invalid = check?.ok === false || /INVALID|FAILED|ERROR|UNAUTHORIZED|FORBIDDEN/.test(check?.connection ?? check?.status ?? "");
      if (invalid) setFailure(check?.message ?? "连接验证失败。" + (check?.code ? " " + check.code : ""));
      else setSuccess(check?.message ?? "已完成连接检查。");
      result.reload();
    } catch (error) { setFailure(errorText(error)); }
    finally { setBusy(""); }
  }

  return <>
    <Header title="托管账户" description="连接并验证静态站点发布所用的服务账户。" actions={writable && <button className="button primary" disabled={Boolean(busy)} onClick={() => { setShow(!show); setActive(null); setFailure(""); setSuccess(""); }}><Plus size={17} />连接账户</button>} />
    <Problem message={result.error ?? (active?.mode === "edit" ? undefined : failure)} retry={result.error ? result.reload : undefined} />
    {success && <div className="notice good" role="status"><CheckCircle2 size={17} />{success}</div>}
    {show && writable && <section className="panel form-panel"><SectionHead title="连接托管账户" action={<button className="icon-button" aria-label="关闭账户表单" disabled={Boolean(busy)} onClick={() => { setShow(false); setFailure(""); }}><X size={18} /></button>} />
      <form className="stack" onSubmit={save}>
        <div className="form-columns">
          <Field label="托管平台"><select value={selectedProvider} onChange={event => setProvider(event.target.value as ProviderId)} required>{available.map(item => <option key={item.id} value={item.id}>{item.name ?? providerNames[item.id]}</option>)}</select></Field>
          <Field label="账户名称"><input name="name" required maxLength={100} placeholder="例如 团队测试账户" /></Field>
        </div>
        {edgeOne ? <div className="form-columns"><Field label="账户区域"><select name="region"><option value="global">国际站</option><option value="china">中国站</option></select></Field><Field label="加速区域"><select name="area"><option value="global">全球</option><option value="overseas">中国大陆以外</option><option value="mainland">中国大陆</option></select></Field></div> :
          <Field key={createIdField.label} label={createIdField.label}><input name="accountId" required pattern={createIdField.pattern} placeholder={createIdField.placeholder} autoComplete="off" /></Field>}
        <AccountTokenField />
        {!available.length && <p className="muted">当前没有可配置的托管平台。</p>}
        <div className="inline-actions"><button className="button primary" disabled={Boolean(busy) || !available.length}>保存账户</button><button className="button ghost" type="button" disabled={Boolean(busy)} onClick={() => { setShow(false); setFailure(""); }}>取消</button></div>
      </form>
    </section>}
    {result.loading && !result.data ? <Loading /> : result.data && <section className="panel form-panel"><SectionHead title="已连接的账户" />
      {result.data.accounts.length ? <div className="detail-list">{result.data.accounts.map(account => {
        const mode = active?.id === account.id ? active.mode : undefined;
        const status = account.enabled === false ? "DISABLED" : account.connection ?? account.status;
        const checked = account.checkedAt ?? account.lastCheckedAt;
        const masked = account.credential?.masked ?? account.credentialMask ?? account.tokenMask ?? account.maskedToken;
        const isEdgeOne = account.provider === "tencent-edgeone";
        const editableId = account.accountIdEditable ?? (!account.sourceAccountId && account._count?.targets === 0);
        const idField = accountIdField(account.provider);
        return <div key={account.id}>
          <div className="account-row">
            <ProviderMark provider={account.provider} /><span><strong>{account.name}</strong><small>{providerNames[account.provider]} {masked}</small></span>
            <span className="account-status"><Status value={status} />{checked && <small>{formatDate(checked)}</small>}</span>
            <div className="inline-actions">
              <button className="button secondary compact" aria-label={"查看 " + account.name} aria-expanded={mode === "view"} disabled={Boolean(busy)} onClick={() => open(account.id, "view")}>查看</button>
              {writable && <>
                <button className="button secondary compact" aria-label={"编辑 " + account.name} aria-expanded={mode === "edit"} disabled={Boolean(busy)} onClick={() => open(account.id, "edit")}>编辑</button>
                <button className="button secondary compact" disabled={Boolean(busy) || mode === "edit"} onClick={() => void test(account)}>{busy === account.id ? "验证中…" : "验证连接"}</button>
              </>}
            </div>
          </div>
          {mode === "view" && <section className="account-details stack" aria-label="账户详情">
            <SectionHead title="账户详情" />
            <dl className="info-grid">
              <div><dt>账户名称</dt><dd>{account.name}</dd></div>
              <div><dt>托管平台</dt><dd>{providerNames[account.provider]}</dd></div>
              {isEdgeOne ? <>
                <div><dt>账户区域</dt><dd>{account.region === "china" ? "中国站" : "国际站"}</dd></div>
                <div><dt>加速区域</dt><dd>{account.area === "mainland" ? "中国大陆" : account.area === "overseas" ? "中国大陆以外" : "全球"}</dd></div>
              </> : <div><dt>{idField.label}</dt><dd><code>{account.accountId ?? "—"}</code></dd></div>}
              <div><dt>API Token</dt><dd>{masked ?? "—"}</dd></div>
              <div><dt>连接状态</dt><dd><Status value={status} /></dd></div>
              <div><dt>上次验证</dt><dd>{formatDate(checked)}</dd></div>
            </dl>
          </section>}
          {mode === "edit" && writable && <section className="account-details stack" aria-label="编辑托管账户">
            <SectionHead title="编辑托管账户" />
            <form className="stack" onSubmit={event => void update(event, account)}>
              <Field label="账户名称"><input name="name" defaultValue={account.name} required maxLength={100} /></Field>
              {!isEdgeOne && <Field label={idField.label} help={editableId ? "修改后请重新验证连接。" : "该账户保留现有账户标识。"}>
                <input name="accountId" defaultValue={account.accountId ?? ""} required pattern={idField.pattern} disabled={!editableId} autoComplete="off" />
              </Field>}
              {account.sourceAccountId ? <p className="muted">共享账户的令牌由账户所有者维护。</p> : <AccountTokenField replacement />}
              <Problem message={failure} />
              <div className="inline-actions">
                <button className="button primary" disabled={Boolean(busy)}>{busy === "edit" ? "保存中…" : "保存修改"}</button>
                <button className="button ghost" type="button" disabled={Boolean(busy)} onClick={() => open(account.id, "view")}>取消</button>
              </div>
            </form>
          </section>}
        </div>;
      })}</div> : <Empty title="暂无托管账户" description="连接工作空间的托管账户，开始发布静态项目。" icon={Cloud} action={writable && !show && <button className="button secondary" onClick={() => setShow(true)}><Plus size={16} />连接账户</button>} />}
    </section>}
  </>;
}

export function Team({ workspace }: { workspace: Workspace }) {
  const id = workspace.id;
  const load = useCallback((signal: AbortSignal) => items<Member>("/members", id, signal), [id]);
  const result = useResource(["workspace-members", id], load);
  const [show, setShow] = useState(false);
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const writable = canAdmin(workspace);
  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setFailure(""); setBusy(true);
    try {
      await api("/members", id, { body: { email: String(fields.get("email")).trim(), name: String(fields.get("name")).trim() || undefined, role: fields.get("role"), password: fields.get("password") || undefined } });
      setShow(false); result.reload();
    } catch (error) { setFailure(errorText(error)); }
    finally { setBusy(false); }
  }
  return <>
    <Header title="成员" description="管理工作空间成员和角色。" actions={writable && <button className="button primary" onClick={() => setShow(!show)}><Plus size={17} />添加成员</button>} />
    <Problem message={result.error ?? failure} retry={result.error ? result.reload : undefined} />
    {show && writable && <section className="panel form-panel"><SectionHead title="添加成员" /><form className="stack" onSubmit={add}>
      <div className="form-columns"><Field label="邮箱"><input name="email" type="email" required placeholder="name@example.com" /></Field><Field label="显示名称"><input name="name" maxLength={100} placeholder="选填" /></Field></div>
      <div className="form-columns"><Field label="角色"><select name="role" defaultValue="MEMBER"><option value="VIEWER">只读成员</option><option value="MEMBER">成员</option><option value="DEVELOPER">开发者</option><option value="ADMIN">管理员</option></select></Field>
        <Field label="初始密码" help="为新账号设置。已有账号可留空。"><input name="password" type="password" minLength={12} autoComplete="new-password" placeholder="至少 12 个字符" /></Field></div>
      <div className="inline-actions"><button className="button primary" disabled={busy}>添加成员</button><button className="button ghost" type="button" onClick={() => setShow(false)}>取消</button></div>
    </form></section>}
    <section className="panel form-panel"><SectionHead title="工作空间成员" />
      {result.data?.length ? <div className="detail-list">{result.data.map(member => <div className="member-row" key={member.id}><span className="avatar">{(member.name || member.email)[0].toUpperCase()}</span><span><strong>{member.name || member.email}</strong><small>{member.email}</small></span><span className="tag">{roleNames[member.role] ?? member.role}</span></div>)}</div> :
        result.loading ? <Loading /> : result.data && <Empty title="暂无成员记录" icon={UsersRound} />}
    </section>
  </>;
}

const tokenScopes = ["projects", "accounts", "deployments", "artifacts", "domains", "members", "system"].flatMap(resource => [resource + ":read", resource + ":write"]);

type WebhookEndpoint = { id: string; url: string; events: string[]; enabled: boolean; createdAt: string };

function WebhookSettings({ workspaceId }: { workspaceId: string }) {
  const load = useCallback((signal: AbortSignal) => items<WebhookEndpoint>("/webhooks", workspaceId, signal), [workspaceId]);
  const result = useResource(["webhooks", workspaceId], load);
  const [show, setShow] = useState(false);
  const [secret, setSecret] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [disableId, setDisableId] = useState("");

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setFailure("");
    try {
      const { secret: createdSecret } = await api<WebhookEndpoint & { secret: string }>("/webhooks", workspaceId, {
        body: { url: String(fields.get("url")).trim(), events: ["deployment.success"] },
      });
      setSecret(createdSecret);
      setCopied(false);
      setShow(false);
      result.reload();
    } catch (error) { setFailure(errorText(error)); }
    finally { setBusy(false); }
  }

  async function disable(endpointId: string) {
    setBusy(true);
    setFailure("");
    try {
      await api("/webhooks/" + encodeURIComponent(endpointId), workspaceId, { method: "DELETE" });
      setDisableId("");
      result.reload();
    } catch (error) { setFailure(errorText(error)); }
    finally { setBusy(false); }
  }

  async function copy() {
    setFailure("");
    try { await navigator.clipboard.writeText(secret); setCopied(true); }
    catch { setFailure("复制签名密钥失败。请手动复制。"); }
  }

  return <section className="panel form-panel" aria-label="Webhook 管理">
    <SectionHead title="Webhook" description="将验证成功的发布发送到公网 HTTPS 接收地址。" action={
      <button type="button" className="button secondary compact" aria-expanded={show} disabled={busy}
        onClick={() => { setShow(!show); setFailure(""); }}><Plus size={15} />创建 Webhook</button>
    } />
    <Problem message={result.error} retry={result.reload} />
    <Problem message={failure} />
    {secret && <div className="confirm-box">
      <p>签名密钥仅在创建时显示。请复制并保存到机密管理工具。</p>
      <div className="copy-row">
        <input readOnly aria-label="Webhook 签名密钥" value={secret} />
        <button type="button" className="button secondary compact" onClick={() => void copy()}><Copy size={15} />{copied ? "已复制" : "复制"}</button>
        <button type="button" className="icon-button" aria-label="关闭签名密钥" onClick={() => setSecret("")}><X size={16} /></button>
      </div>
    </div>}
    {show && <form className="stack" onSubmit={create}>
      <Field label="接收地址"><input type="url" name="url" required maxLength={1024} placeholder="https://example.com/webhooks" disabled={busy} /></Field>
      <p className="muted">发布验证成功 <code>deployment.success</code></p>
      <div className="inline-actions"><button className="button primary" disabled={busy}>保存 Webhook</button>
        <button className="button ghost" type="button" disabled={busy} onClick={() => setShow(false)}>取消</button></div>
    </form>}
    {result.data?.length ? <div className="detail-list">{result.data.map(endpoint => <div className="token-row" key={endpoint.id}>
      <span className="item-icon"><Webhook size={17} /></span><span><strong>{endpoint.url}</strong><small>{endpoint.events.join(" · ")} · {formatDate(endpoint.createdAt)}</small></span>
      <Status value={endpoint.enabled ? "ACTIVE" : "DISABLED"} />
      {endpoint.enabled && (disableId === endpoint.id ? <div className="inline-actions">
        <button className="button danger-button compact" disabled={busy} onClick={() => void disable(endpoint.id)}>确认停用</button>
        <button className="icon-button" aria-label="取消停用" disabled={busy} onClick={() => setDisableId("")}><X size={16} /></button>
      </div> : <button className="button secondary compact" aria-label={"停用 Webhook " + endpoint.url} disabled={busy} onClick={() => setDisableId(endpoint.id)}>停用</button>)}
    </div>)}</div> : result.loading ? <Loading /> : result.data && <Empty title="暂无 Webhook" icon={Webhook} />}
  </section>;
}

export function Developer({ workspace }: { workspace: Workspace }) {
  const id = workspace.id;
  const writable = canAdmin(workspace);
  const load = useCallback((signal: AbortSignal) => writable ? items<ApiToken>("/api-tokens", id, signal) : Promise.resolve([]), [id, writable]);
  const result = useResource(["api-tokens", id], load);
  const [show, setShow] = useState(false);
  const [secret, setSecret] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [revokeId, setRevokeId] = useState("");

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const scopes = fields.getAll("scope");
    if (!scopes.length) { setFailure("请至少选择一个权限范围。"); return; }
    setFailure(""); setBusy(true);
    try {
      const value = await api<ApiToken>("/api-tokens", id, { body: { name: String(fields.get("name")).trim(), expiresInDays: Number(fields.get("expiresInDays")), scopes } });
      setSecret(value.token ?? ""); setCopied(false); setShow(false); result.reload();
    } catch (error) { setFailure(errorText(error)); }
    finally { setBusy(false); }
  }

  async function revoke(idToRevoke: string) {
    setBusy(true); setFailure("");
    try { await api("/api-tokens/" + idToRevoke, id, { method: "DELETE" }); setRevokeId(""); result.reload(); }
    catch (error) { setFailure(errorText(error)); }
    finally { setBusy(false); }
  }

  async function copy() {
    try { await navigator.clipboard.writeText(secret); setCopied(true); }
    catch (error) { setFailure(errorText(error)); }
  }

  return <>
    <Header title="开发者" description="管理访问令牌和发布通知，接入 REST API、CLI 和 MCP。" actions={writable && <button className="button primary" onClick={() => { setShow(!show); setFailure(""); }}><Plus size={17} />创建令牌</button>} />
    <Problem message={result.error ?? failure} retry={result.error ? result.reload : undefined} />
    {secret && <section className="panel form-panel"><SectionHead title="保存新令牌" description="明文仅在创建时显示，复制后请存入机密管理工具。" action={<button className="icon-button" aria-label="关闭令牌" onClick={() => setSecret("")}><X size={18} /></button>} /><div className="copy-row"><input readOnly aria-label="新 API 令牌" value={secret} /><button className="button secondary" onClick={() => void copy()}><Copy size={16} />{copied ? "已复制" : "复制"}</button></div></section>}
    {show && writable && <section className="panel form-panel"><SectionHead title="创建 API 令牌" /><form className="stack" onSubmit={create}>
      <div className="form-columns"><Field label="令牌名称"><input name="name" required maxLength={100} placeholder="例如 自动发布" /></Field><Field label="有效期（天）"><input name="expiresInDays" type="number" required min={1} max={365} defaultValue={30} /></Field></div>
      <fieldset className="scope-box"><legend>权限范围</legend>{tokenScopes.map(scope => <label key={scope}><input type="checkbox" name="scope" value={scope} /><code>{scope}</code></label>)}</fieldset>
      <div className="inline-actions"><button className="button primary" disabled={busy}>创建令牌</button><button type="button" className="button ghost" onClick={() => setShow(false)}>取消</button></div>
    </form></section>}
    {writable && <section className="panel form-panel"><SectionHead title="API 令牌" />
      {result.data?.length ? <div className="detail-list">{result.data.map(token => <div className="token-row" key={token.id}><span className="item-icon"><KeyRound size={17} /></span><span><strong>{token.name} {token.prefix && <code>{token.prefix}…</code>}</strong><small>{token.scopes.join(" · ")}</small></span><small className="muted">{token.revokedAt ? "已撤销" : token.expiresAt ? "到期 " + formatDate(token.expiresAt) : formatDate(token.createdAt)}</small>{writable && !token.revokedAt && (revokeId === token.id ? <div className="inline-actions"><button className="button danger-button compact" onClick={() => void revoke(token.id)} disabled={busy}>确认撤销</button><button className="icon-button" aria-label="取消撤销" onClick={() => setRevokeId("")}><X size={16} /></button></div> : <button className="button secondary compact" onClick={() => setRevokeId(token.id)} disabled={busy}><Trash2 size={15} />撤销</button>)}</div>)}</div> :
        result.loading ? <Loading /> : result.data && <Empty title="暂无 API 令牌" icon={KeyRound} />}
    </section>}
    {writable && <WebhookSettings key={id} workspaceId={id} />}
    <section className="panel form-panel"><SectionHead title="接入指南" /><div className="guide-grid">
      <div><Code2 size={21} /><strong>REST API</strong><p>使用 Bearer Token 和工作空间 ID 调用 <code>/api/v1</code>。</p><a className="button secondary compact" href="/api/docs-json" target="_blank" rel="noreferrer"><BookOpen size={15} />OpenAPI</a></div>
      <div><Terminal size={21} /><strong>CLI / MCP</strong><p>通过环境变量配置 <code>DEPLOY560_ORIGIN</code>、<code>DEPLOY560_TOKEN</code> 和 <code>DEPLOY560_WORKSPACE</code>。</p></div>
    </div></section>
  </>;
}

type Theme = "system" | "light" | "dark";
export function Settings({ workspace, theme, onTheme, siteSettings }: { workspace: Workspace; theme: Theme; onTheme(value: Theme): void; siteSettings?: ReactNode }) {
  const id = workspace.id;
  const load = useCallback((signal: AbortSignal) => api<Stats>("/system/stats", id, { signal }), [id]);
  const result = useResource(["settings", id], load);
  const themes = [{ id: "system", label: "跟随系统", icon: Monitor }, { id: "light", label: "浅色", icon: Sun }, { id: "dark", label: "深色", icon: Moon }] as const;
  return <>
    <Header title="系统设置" description="查看工作空间信息、资源用量并调整显示偏好。" />
    {siteSettings}
    <section className="panel form-panel"><SectionHead title="工作空间" action={<ShieldCheck size={20} />} /><dl className="info-grid"><div><dt>工作空间名称</dt><dd>{workspace.name}</dd></div><div><dt>当前角色</dt><dd>{roleNames[workspace.role] ?? workspace.role}</dd></div><div><dt>工作空间 ID</dt><dd><code>{workspace.id}</code></dd></div></dl></section>
    <section className="panel form-panel"><SectionHead title="外观" action={<Settings2 size={20} />} /><div className="theme-options" role="group" aria-label="显示主题">{themes.map(({ id, label, icon: Icon }) => <button className={"theme-option" + (theme === id ? " active" : "")} key={id} aria-pressed={theme === id} onClick={() => onTheme(id)}><Icon size={22} /><strong>{label}</strong></button>)}</div></section>
    <section className="panel form-panel"><SectionHead title="资源用量" /><Problem message={result.error} retry={result.reload} />{result.loading && !result.data ? <Loading /> : result.data && <dl className="info-grid"><div><dt><HardDrive size={16} />产物存储</dt><dd>{formatBytes(result.data.storageBytes)}</dd></div><div><dt><Server size={16} />可用托管平台</dt><dd>{result.data.providers ?? "—"}</dd></div><div><dt><Activity size={16} />发布成功率</dt><dd>{result.data.successRate != null ? new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 }).format(result.data.successRate) + "%" : "—"}</dd></div></dl>}</section>
    <AdminOperations key={workspace.id} workspace={workspace} />
  </>;
}
