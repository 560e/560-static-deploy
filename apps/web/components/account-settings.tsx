"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { loginNamePattern } from "../../../packages/security/src/login-name";
import { avatarMaxBytes, avatarPath } from "../../../packages/account-profile";
import { api, errorText, useResource } from "../lib/api";
import { ImageAssetSettings } from "./image-asset-settings";
import { Field, Loading, Problem, SectionHead } from "./ui";

type Account = { email: string; username: string | null };

export function AvatarSettings({ url, onSaved }: { url?: string | null; onSaved(url: string | null): void }) {
  return <section className="panel form-panel profile-avatar" aria-label="个人头像">
    <SectionHead title="个人头像" description="头像显示在后台账号入口和侧栏。" />
    <ImageAssetSettings<{ avatarUrl: string | null }> label="用户头像" removeLabel="移除头像" path={avatarPath}
      maxBytes={avatarMaxBytes} url={url} onSaved={({ avatarUrl }) => onSaved(avatarUrl)} />
  </section>;
}

export function AccountSettings({ userId, onPasswordChanged }: { userId: string; onPasswordChanged(): void }) {
  const key = ["account-settings", userId];
  const query = useQueryClient();
  const account = useResource(key, signal => api<Account>("/auth/account", undefined, { signal }));
  if (!account.data) return account.error ? <Problem message={account.error} retry={account.reload} /> : <Loading label="正在读取账号设置" />;
  return <AccountForms key={userId} account={account.data} onUsernameSaved={async saved => {
    await query.cancelQueries({ queryKey: key, exact: true });
    query.setQueryData(key, saved);
  }} onPasswordChanged={onPasswordChanged} />;
}

function AccountForms({ account, onUsernameSaved, onPasswordChanged }: {
  account: Account; onUsernameSaved(account: Account): Promise<void>; onPasswordChanged(): void;
}) {
  const [username, setUsername] = useState(account.username ?? "");
  const [usernameError, setUsernameError] = useState("");
  const [usernameSaved, setUsernameSaved] = useState(false);
  const [passwordError, setPasswordError] = useState("");
  const [busy, setBusy] = useState<"username" | "password" | null>(null);
  const normalizedUsername = username.trim().toLowerCase();

  async function saveUsername(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setUsernameError("");
    setUsernameSaved(false);
    if (!loginNamePattern.test(normalizedUsername)) {
      setUsernameError("用户名须为 3 到 40 位字母、数字、短横线或下划线，并以字母或数字开头");
      return;
    }
    setBusy("username");
    try {
      const saved = await api<Account>("/auth/account/username", undefined, { method: "PATCH", body: { username: normalizedUsername } });
      await onUsernameSaved(saved);
      setUsername(saved.username ?? "");
      setUsernameSaved(true);
    } catch (error) { setUsernameError(errorText(error)); }
    finally { setBusy(null); }
  }

  async function savePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setPasswordError("");
    const form = event.currentTarget;
    const fields = new FormData(form);
    const currentPassword = String(fields.get("currentPassword") ?? "");
    const newPassword = String(fields.get("newPassword") ?? "");
    if (newPassword !== fields.get("confirmPassword")) {
      setPasswordError("两次输入的新密码不一致");
      return;
    }
    setBusy("password");
    try {
      await api("/auth/account/password", undefined, { method: "PATCH", body: { currentPassword, newPassword } });
      form.reset();
      onPasswordChanged();
    } catch (error) { setPasswordError(errorText(error)); }
    finally { setBusy(null); }
  }

  return <div className="page-columns equal-columns panel-row">
    <section className="panel form-panel" aria-label="修改登录用户名">
      <SectionHead title="登录用户名" description="保存后使用用户名登录。邮箱仍用于识别账号。" />
      <dl className="admin-facts"><div><dt>账号邮箱</dt><dd>{account.email}</dd></div></dl>
      <form className="stack" onSubmit={saveUsername}>
        <Field label="登录用户名"><input type="text" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false}
          required maxLength={40} value={username} disabled={Boolean(busy)} onChange={event => { setUsername(event.target.value); setUsernameSaved(false); }} /></Field>
        <Problem message={usernameError} />
        {usernameSaved && <div className="notice good" role="status">用户名已更新</div>}
        <div className="form-actions"><button type="submit" className="button primary" disabled={Boolean(busy) || normalizedUsername === (account.username ?? "")}>
          {busy === "username" ? "保存中…" : "保存用户名"}
        </button></div>
      </form>
    </section>
    <section className="panel form-panel" aria-label="修改密码">
      <SectionHead title="修改密码" description="新密码为 12 到 128 个字符。保存后请重新登录。" />
      <form className="stack" onSubmit={savePassword}>
        <Field label="原密码"><input type="password" name="currentPassword" autoComplete="current-password" required maxLength={128} disabled={Boolean(busy)} /></Field>
        <Field label="新密码"><input type="password" name="newPassword" autoComplete="new-password" required minLength={12} maxLength={128} disabled={Boolean(busy)} /></Field>
        <Field label="确认新密码"><input type="password" name="confirmPassword" autoComplete="new-password" required minLength={12} maxLength={128} disabled={Boolean(busy)} /></Field>
        <Problem message={passwordError} />
        <div className="form-actions"><button type="submit" className="button primary" disabled={Boolean(busy)}>
          {busy === "password" ? "保存中…" : "保存密码"}
        </button></div>
      </form>
    </section>
  </div>;
}
