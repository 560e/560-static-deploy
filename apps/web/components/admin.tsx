"use client";

import { AdminOperations } from "./admin-operations";

import { Activity, BookOpen, CheckCircle2, Cloud, Code2, Copy, Eye, EyeOff, HardDrive, KeyRound, Monitor, Moon, Plus, Server, Settings2, ShieldCheck, Sun, Terminal, Trash2, UsersRound, Webhook, X } from "lucide-react";
import { type FormEvent, type ReactNode, useCallback, useState } from "react";
import { api, errorText, items, useResource } from "../lib/api";
import { canAdmin, formatBytes, formatDate, providerNames, roleNames, type Account, type ApiToken, type Member, type Provider, type ProviderId, type Stats, type Workspace } from "../lib/models";
import { SsoAccountPanel } from "./sso";
import { Empty, Field, Header, Loading, Problem, ProviderMark, SectionHead, Status } from "./ui";
import { WorkspaceBackup } from "./workspace-backup";
import { PublishingDomainPanel } from "./publishing-links";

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
  const [showBackup, setShowBackup] = useState(false);
  const [provider, setProvider] = useState<ProviderId>("cloudflare-workers");
  const [active, setActive] = useState<{ id: string; mode: "view" | "edit" } | null>(null);
  const [failure, setFailure] = useState("");
  const [success, setSuccess] = useState("");
  const [busy, setBusy] = useState("");
  const writable = canAdmin(workspace);
  const providers = result.data?.providers ?? [];
  const accounts = result.data?.accounts;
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
    <Header title="托管账户" description="连接并验证静态站点发布所用的服务账户。" actions={writable && <>
      <button type="button" className="button secondary" aria-expanded={showBackup} onClick={() => setShowBackup(!showBackup)}>导入导出</button>
      <button type="button" className="button primary" disabled={Boolean(busy)} onClick={() => { setShow(!show); setActive(null); setFailure(""); setSuccess(""); }}><Plus size={17} />连接账户</button>
    </>} />
    {showBackup && writable && <WorkspaceBackup key={workspace.id} workspace={workspace} kind="accounts" onImported={result.reload} onClose={() => setShowBackup(false)} />}
    <Problem message={result.error ?? (active?.mode === "edit" ? undefined : failure)} retry={result.error ? result.reload : undefined} />
    {success && <div className="notice good" role="status"><CheckCircle2 size={17} />{success}</div>}
    {show && writable && <section className="panel form-panel" aria-label="连接托管账户">
      <SectionHead title="连接托管账户" action={<button className="icon-button" aria-label="关闭账户表单" disabled={Boolean(busy)} onClick={() => { setShow(false); setFailure(""); }}><X size={18} /></button>} />
      <form className="stack" onSubmit={save}>
        <div className="account-setup">
          <fieldset className="field-group">
            <legend>平台</legend>
            <div className="field-group-body">
              <Field label="托管平台"><select value={selectedProvider} onChange={event => setProvider(event.target.value as ProviderId)} required>{available.map(item => <option key={item.id} value={item.id}>{item.name ?? providerNames[item.id]}</option>)}</select></Field>
              {!available.length && <p className="muted">当前没有可配置的托管平台。</p>}
            </div>
          </fieldset>
          <fieldset className="field-group">
            <legend>账户标识</legend>
            <div className="field-group-body">
              <Field label="账户名称"><input name="name" required maxLength={100} placeholder="例如 团队测试账户" /></Field>
              {edgeOne ? <div className="form-columns">
                <Field label="账户区域"><select name="region"><option value="global">国际站</option><option value="china">中国站</option></select></Field>
                <Field label="加速区域"><select name="area"><option value="global">全球</option><option value="overseas">中国大陆以外</option><option value="mainland">中国大陆</option></select></Field>
              </div> : <Field key={createIdField.label} label={createIdField.label}><input name="accountId" required pattern={createIdField.pattern} placeholder={createIdField.placeholder} autoComplete="off" /></Field>}
            </div>
          </fieldset>
          <fieldset className="field-group">
            <legend>访问凭证</legend>
            <div className="field-group-body"><AccountTokenField /></div>
          </fieldset>
        </div>
        <div className="inline-actions"><button className="button primary" disabled={Boolean(busy) || !available.length}>保存账户</button><button className="button ghost" type="button" disabled={Boolean(busy)} onClick={() => { setShow(false); setFailure(""); }}>取消</button></div>
      </form>
    </section>}
    {result.loading && !accounts ? <Loading /> : accounts && <div className={providers.length ? "page-columns" : "page-column"}>
      <section className="panel form-panel account-list" aria-label="已连接的账户">
        <SectionHead title="已连接的账户" action={<span className="tag">{accounts.length} 个账户</span>} />
      {accounts.length ? <div className="detail-list">{accounts.map(account => {
        const mode = active?.id === account.id ? active.mode : undefined;
        const status = account.enabled === false ? "DISABLED" : account.connection ?? account.status;
        const checked = account.checkedAt ?? account.lastCheckedAt;
        const masked = account.credential?.masked ?? account.credentialMask ?? account.tokenMask ?? account.maskedToken;
        const isEdgeOne = account.provider === "tencent-edgeone";
        const editableId = account.accountIdEditable ?? (!account.sourceAccountId && account._count?.targets === 0);
        const idField = accountIdField(account.provider);
        return <div key={account.id}>
          <div className="account-row">
            <div className="account-row-identity">
              <ProviderMark provider={account.provider} />
              <span><strong>{account.name}</strong><small>{providerNames[account.provider]}{masked && <> · <code>{masked}</code></>}</small></span>
            </div>
            <span className="account-status"><Status value={status} />{checked && <small><time dateTime={checked}>{formatDate(checked)}</time></small>}</span>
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
            <div className="account-detail-grid">
              <div className="account-fact" role="group" aria-label="托管平台">
                <h3>托管平台</h3>
                <div className="account-fact-platform"><ProviderMark provider={account.provider} /><strong>{providerNames[account.provider]}</strong></div>
              </div>
              <div className="account-fact" role="group" aria-label="账户标识">
                <h3>账户标识</h3>
                <dl className="admin-facts">
                  <div><dt>账户名称</dt><dd>{account.name}</dd></div>
                  {isEdgeOne ? <>
                    <div><dt>账户区域</dt><dd>{account.region === "china" ? "中国站" : "国际站"}</dd></div>
                    <div><dt>加速区域</dt><dd>{account.area === "mainland" ? "中国大陆" : account.area === "overseas" ? "中国大陆以外" : "全球"}</dd></div>
                  </> : <div><dt>{idField.label}</dt><dd><code>{account.accountId ?? "—"}</code></dd></div>}
                </dl>
              </div>
              <div className="account-fact" role="group" aria-label="访问凭证">
                <h3>访问凭证</h3>
                <dl className="admin-facts"><div><dt>API Token</dt><dd><code>{masked ?? "—"}</code></dd></div></dl>
              </div>
              <div className="account-fact" role="group" aria-label="连接验证">
                <h3>连接验证</h3>
                <dl className="admin-facts">
                  <div><dt>连接状态</dt><dd><Status value={status} /></dd></div>
                  <div><dt>上次验证</dt><dd>{checked ? <time dateTime={checked}>{formatDate(checked)}</time> : "—"}</dd></div>
                </dl>
              </div>
            </div>
          </section>}
          {mode === "edit" && writable && <section className="account-details stack" aria-label="编辑托管账户">
            <SectionHead title="编辑托管账户" />
            <form className="stack" onSubmit={event => void update(event, account)}>
              <fieldset className="field-group">
                <legend>账户标识</legend>
                <div className="field-group-body">
                  <Field label="账户名称"><input name="name" defaultValue={account.name} required maxLength={100} /></Field>
                  {!isEdgeOne && <Field label={idField.label} help={editableId ? "修改后请重新验证连接。" : "该账户保留现有账户标识。"}>
                    <input name="accountId" defaultValue={account.accountId ?? ""} required pattern={idField.pattern} disabled={!editableId} autoComplete="off" />
                  </Field>}
                </div>
              </fieldset>
              <fieldset className="field-group">
                <legend>访问凭证</legend>
                <div className="field-group-body">{account.sourceAccountId ? <p className="muted">共享账户的令牌由账户所有者维护。</p> : <AccountTokenField replacement />}</div>
              </fieldset>
              <Problem message={failure} />
              <div className="inline-actions">
                <button className="button primary" disabled={Boolean(busy)}>{busy === "edit" ? "保存中…" : "保存修改"}</button>
                <button className="button ghost" type="button" disabled={Boolean(busy)} onClick={() => open(account.id, "view")}>取消</button>
              </div>
            </form>
          </section>}
        </div>;
      })}</div> : <Empty title="暂无托管账户" description="连接工作空间的托管账户，开始发布静态项目。" icon={Cloud} action={writable && !show && <button className="button secondary" onClick={() => setShow(true)}><Plus size={16} />连接账户</button>} />}
      </section>
      {providers.length > 0 && <section className="panel form-panel" aria-label="发布平台">
        <SectionHead title="发布平台" />
        <ul className="admin-list">{providers.map(item => (
          <li className="admin-icon-row" key={item.id}>
            <ProviderMark provider={item.id} />
            <div>
              <strong>{item.name ?? providerNames[item.id]}</strong>
              <small>{item.available === false ? "暂不可配置" : accounts.filter(account => account.provider === item.id).length + " 个账户"}</small>
            </div>
          </li>
        ))}</ul>
      </section>}
    </div>}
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
  const members = result.data;
  const roleCounts = new Map<string, number>();
  for (const member of members ?? []) roleCounts.set(member.role, (roleCounts.get(member.role) ?? 0) + 1);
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
    <div className={roleCounts.size > 0 ? "page-columns" : "page-column"}>
      <div className="page-column">
        {show && writable && <section className="panel form-panel" aria-label="添加成员">
          <SectionHead title="添加成员" />
          <form className="stack" onSubmit={add}>
            <fieldset className="field-group">
              <legend>账号信息</legend>
              <div className="field-group-body">
                <div className="form-columns">
                  <Field label="邮箱"><input name="email" type="email" required placeholder="name@example.com" /></Field>
                  <Field label="显示名称"><input name="name" maxLength={100} placeholder="选填" /></Field>
                </div>
                <Field label="初始密码" help="为新账号设置。已有账号可留空。"><input name="password" type="password" minLength={12} autoComplete="new-password" placeholder="至少 12 个字符" /></Field>
              </div>
            </fieldset>
            <fieldset className="field-group">
              <legend>工作空间权限</legend>
              <div className="field-group-body">
                <Field label="角色"><select name="role" defaultValue="MEMBER"><option value="VIEWER">只读成员</option><option value="MEMBER">成员</option><option value="DEVELOPER">开发者</option><option value="ADMIN">管理员</option></select></Field>
              </div>
            </fieldset>
            <div className="inline-actions"><button className="button primary" disabled={busy}>添加成员</button><button className="button ghost" type="button" onClick={() => setShow(false)}>取消</button></div>
          </form>
        </section>}
        <section className="panel form-panel" aria-label="工作空间成员">
          <SectionHead title="工作空间成员" action={members && <span className="tag">{members.length} 位成员</span>} />
          {members?.length ? <div className="detail-list">{members.map(member => (
            <div className="member-row" key={member.id}>
              <span className="avatar" aria-hidden="true">{(member.name || member.email)[0].toUpperCase()}</span>
              <span><strong>{member.name || member.email}</strong>{member.name && <small>{member.email}</small>}</span>
              <span className="tag">{roleNames[member.role] ?? member.role}</span>
            </div>
          ))}</div> : result.loading ? <Loading /> : members && <Empty title="暂无成员记录" icon={UsersRound} />}
        </section>
      </div>
      {roleCounts.size > 0 && <section className="panel form-panel" aria-label="角色分布">
        <SectionHead title="角色分布" />
        <dl className="admin-facts">{[...roleCounts].map(([role, count]) => (
          <div key={role}><dt>{roleNames[role] ?? role}</dt><dd>{count} 位成员</dd></div>
        ))}</dl>
      </section>}
    </div>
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

  return <section className="panel form-panel integration-panel" aria-label="Webhook 管理">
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
      <fieldset className="field-group">
        <legend>接收设置</legend>
        <div className="field-group-body">
          <Field label="接收地址"><input type="url" name="url" required maxLength={1024} placeholder="https://example.com/webhooks" disabled={busy} /></Field>
          <dl className="admin-facts"><div><dt>触发事件</dt><dd>发布验证成功 <code>deployment.success</code></dd></div></dl>
        </div>
      </fieldset>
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
    <div className={writable ? "page-columns" : "page-column"}>
      {writable && <div className="page-column">
        {secret && <section className="panel form-panel" aria-label="保存新令牌">
          <SectionHead title="保存新令牌" description="明文仅在创建时显示，复制后请存入机密管理工具。" action={<button className="icon-button" aria-label="关闭令牌" onClick={() => setSecret("")}><X size={18} /></button>} />
          <div className="copy-row"><input readOnly aria-label="新 API 令牌" value={secret} /><button className="button secondary" onClick={() => void copy()}><Copy size={16} />{copied ? "已复制" : "复制"}</button></div>
        </section>}
        {show && <section className="panel form-panel" aria-label="创建 API 令牌">
          <SectionHead title="创建 API 令牌" />
          <form className="stack" onSubmit={create}>
            <fieldset className="field-group">
              <legend>基本信息</legend>
              <div className="field-group-body form-columns">
                <Field label="令牌名称"><input name="name" required maxLength={100} placeholder="例如 自动发布" /></Field>
                <Field label="有效期（天）"><input name="expiresInDays" type="number" required min={1} max={365} defaultValue={30} /></Field>
              </div>
            </fieldset>
            <fieldset className="field-group">
              <legend>权限范围</legend>
              <div className="admin-scope-grid">{tokenScopes.map(scope => <label key={scope}><input type="checkbox" name="scope" value={scope} /><code>{scope}</code></label>)}</div>
            </fieldset>
            <div className="inline-actions"><button className="button primary" disabled={busy}>创建令牌</button><button type="button" className="button ghost" onClick={() => setShow(false)}>取消</button></div>
          </form>
        </section>}
        <section className="panel form-panel integration-panel" aria-label="API 令牌">
          <SectionHead title="API 令牌" />
          {result.data?.length ? <div className="detail-list">{result.data.map(token => (
            <div className="token-row" key={token.id}>
              <span className="item-icon"><KeyRound size={17} aria-hidden="true" /></span>
              <span><strong>{token.name} {token.prefix && <code>{token.prefix}…</code>}</strong><small>{token.scopes.join(" · ")}</small></span>
              <small className="muted">{token.revokedAt ? "已撤销" : token.expiresAt ? "到期 " + formatDate(token.expiresAt) : formatDate(token.createdAt)}</small>
              {!token.revokedAt && (revokeId === token.id ? <div className="inline-actions">
                <button className="button danger-button compact" onClick={() => void revoke(token.id)} disabled={busy}>确认撤销</button>
                <button className="icon-button" aria-label="取消撤销" onClick={() => setRevokeId("")}><X size={16} /></button>
              </div> : <button className="button secondary compact" onClick={() => setRevokeId(token.id)} disabled={busy}><Trash2 size={15} />撤销</button>)}
            </div>
          ))}</div> : result.loading ? <Loading /> : result.data && <Empty title="暂无 API 令牌" icon={KeyRound} />}
        </section>
        <WebhookSettings key={id} workspaceId={id} />
      </div>}
      <section className="panel form-panel admin-guide" aria-label="接入指南">
        <SectionHead title="接入指南" />
        <div className="admin-guide-list">
          <div className="admin-icon-row">
            <span className="item-icon"><Code2 size={19} aria-hidden="true" /></span>
            <div>
              <h3>REST API</h3>
              <p>使用 Bearer Token 和工作空间 ID 调用 <code>/api/v1</code>。</p>
              <a className="button secondary compact" href="/api/docs-json" target="_blank" rel="noreferrer"><BookOpen size={15} />OpenAPI</a>
            </div>
          </div>
          <div className="admin-icon-row">
            <span className="item-icon"><Terminal size={19} aria-hidden="true" /></span>
            <div>
              <h3>CLI / MCP</h3>
              <p>连接时配置以下环境变量。</p>
              <ul>
                <li><code>DEPLOY560_ORIGIN</code></li>
                <li><code>DEPLOY560_TOKEN</code></li>
                <li><code>DEPLOY560_WORKSPACE</code></li>
              </ul>
            </div>
          </div>
        </div>
      </section>
    </div>
  </>;
}

type Theme = "system" | "light" | "dark";
export function Settings({ workspace, theme, onTheme, siteSettings, globalAdmin }: {
  workspace: Workspace; theme: Theme; onTheme(value: Theme): void; siteSettings?: ReactNode; globalAdmin: boolean;
}) {
  const id = workspace.id;
  const load = useCallback((signal: AbortSignal) => api<Stats>("/system/stats", id, { signal }), [id]);
  const result = useResource(["settings", id], load);
  const themes = [{ id: "system", label: "跟随系统", icon: Monitor }, { id: "light", label: "浅色", icon: Sun }, { id: "dark", label: "深色", icon: Moon }] as const;
  const appearance = <section className="panel form-panel appearance-panel" aria-label="外观">
    <SectionHead title="外观" action={<Settings2 size={20} aria-hidden="true" />} />
    <div className="theme-options" role="group" aria-label="显示主题">
      {themes.map(({ id, label, icon: Icon }) => (
        <button className={"theme-option" + (theme === id ? " active" : "")} key={id} type="button" aria-pressed={theme === id} onClick={() => onTheme(id)}>
          <span className="appearance-label"><Icon size={14} aria-hidden="true" />{label}</span>
        </button>
      ))}
    </div>
  </section>;
  return <>
    <Header title="系统设置" description="查看工作空间信息、资源用量并调整显示偏好。" />
    <nav className="panel settings-index" aria-label="设置分区">
      <a href="#settings-site">{globalAdmin ? "站点与域名" : "显示设置"}</a>
      <a href="#settings-workspace">账户与工作空间</a>
      {canAdmin(workspace) && <>
        <a href="#settings-service-status">服务状态</a>
        <a href="#settings-quota">托管账户配额</a>
        <a href="#settings-reports">项目举报</a>
        <a href="#settings-audit">操作日志</a>
      </>}
    </nav>
    <div className="page-column settings-group" id="settings-site">
      {siteSettings}
      {globalAdmin ? <div className="page-columns equal-columns panel-row">
        {appearance}
        <PublishingDomainPanel workspace={workspace} />
      </div> : appearance}
    </div>
    <div className="page-column settings-group" id="settings-workspace">
      <SsoAccountPanel />
      <div className="page-columns equal-columns panel-row">
        <section className="panel form-panel" aria-label="工作空间">
          <SectionHead title="工作空间" action={<ShieldCheck size={20} aria-hidden="true" />} />
          <dl className="admin-facts">
            <div><dt>工作空间名称</dt><dd>{workspace.name}</dd></div>
            <div><dt>当前角色</dt><dd>{roleNames[workspace.role] ?? workspace.role}</dd></div>
            <div><dt>工作空间 ID</dt><dd><code>{workspace.id}</code></dd></div>
          </dl>
        </section>
        <section className="panel form-panel" aria-label="资源用量">
          <SectionHead title="资源用量" />
          <Problem message={result.error} retry={result.reload} />
          {result.loading && !result.data ? <Loading /> : result.data && <dl className="admin-facts">
            <div><dt><HardDrive size={16} aria-hidden="true" />产物存储</dt><dd>{formatBytes(result.data.storageBytes)}</dd></div>
            <div><dt><Server size={16} aria-hidden="true" />可用托管平台</dt><dd>{result.data.providers ?? "—"}</dd></div>
            <div><dt><Activity size={16} aria-hidden="true" />发布成功率</dt><dd>{result.data.successRate != null ? new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 }).format(result.data.successRate) + "%" : "—"}</dd></div>
          </dl>}
        </section>
      </div>
    </div>
    <AdminOperations key={workspace.id} workspace={workspace} />
  </>;
}
