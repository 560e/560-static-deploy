"use client";

import { QrCode } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { api, ApiError, errorText, useResource } from "../lib/api";
import { Button } from "./button";
import { Field, Loading, Problem, SectionHead } from "./ui";

type SsoStart = { mode: "LOGIN" } | { mode: "LINK"; password: string; returnTo?: "/settings/wechat" };
type SsoMode = SsoStart["mode"];
type SsoStatus = { enabled: boolean; linked: boolean };

const ssoPath = "/auth/sso";
const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

function trustedAuthorizationUrl(value: string) {
  const url = new URL(value);
  const fromLocalDevelopment = window.location.protocol === "http:" && loopbackHosts.has(window.location.hostname);
  const toLocalDevelopment = url.protocol === "http:" && loopbackHosts.has(url.hostname);
  if (url.username || url.password || (url.protocol !== "https:" && !(fromLocalDevelopment && toLocalDevelopment))) {
    throw new Error("五六零授权地址无效。");
  }
  return url.href;
}

function callbackProblem(mode: SsoMode, result: string | null) {
  if (mode === "LOGIN" && result === "unlinked") return "此五六零账号尚未绑定。请先用密码登录，再到系统设置扫码绑定。";
  if (mode === "LINK" && result === "conflict") return "绑定冲突。此工作台账号或五六零账号已有绑定。";
  if (result === "cancelled") return "已取消五六零授权，可以重新扫码。";
  if (result === "failed") return mode === "LOGIN" ? "五六零扫码登录失败，请重试或使用密码登录。" : "五六零账号绑定失败，请重试。";
}

export function useSso(mode: SsoMode) {
  const params = useSearchParams();
  const result = params.get("sso");
  const scan = params.get("scan");
  const pendingScan = mode === "LOGIN" && result === "bind" && scan && /^[A-Za-z0-9_-]{43}$/.test(scan) ? scan : null;
  const status = useResource<SsoStatus>(["sso", mode], signal => api(ssoPath, undefined, { signal }));
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string>();
  const activeRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    function onPageShow(event: PageTransitionEvent) {
      if (!event.persisted) return;
      activeRequest.current?.abort();
      activeRequest.current = null;
      setStarting(false);
    }

    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("pageshow", onPageShow);
      activeRequest.current?.abort();
      activeRequest.current = null;
    };
  }, []);

  async function start(body: SsoStart) {
    if (activeRequest.current) return;
    const request = new AbortController();
    activeRequest.current = request;
    setStarting(true);
    setProblem(undefined);
    try {
      const { authorizationUrl } = await api<{ authorizationUrl: string }>(ssoPath + "/start", undefined, { body, signal: request.signal });
      if (!request.signal.aborted) window.location.assign(trustedAuthorizationUrl(authorizationUrl));
    } catch (error) {
      if (request.signal.aborted) return;
      activeRequest.current = null;
      setStarting(false);
      const status = error instanceof ApiError ? error.status : undefined;
      if (status === 429) setProblem("操作过于频繁，请稍后重试。");
      else if (body.mode === "LINK" && status === 401) setProblem("无法验证当前密码，请确认密码后重试。");
      else setProblem("无法发起五六零授权，请重试。");
    }
  }

  return { status, starting, pendingScan, problem: problem ?? callbackProblem(mode, result), start };
}

type SsoSettings = { configured: boolean; enabled: boolean; issuer: string; clientId: string; provider: string; callback: string; secretConfigured: boolean };

export function SsoSettingsPanel() {
  const client = useQueryClient();
  const path = ssoPath + "/settings";
  const { data, error, loading, reload } = useResource(["sso-settings"], signal => api<SsoSettings>(path, undefined, { signal }));
  const [busy, setBusy] = useState<"configuration" | "toggle">();
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");

  async function toggle(enabled: boolean) {
    setProblem(""); setNotice(""); setBusy("toggle");
    try {
      const saved = await api<Pick<SsoSettings, "configured" | "enabled">>(path, undefined, { method: "PUT", body: { enabled } });
      client.setQueryData<SsoSettings>(["sso-settings"], current => current && { ...current, ...saved });
      void client.invalidateQueries({ queryKey: ["sso"] });
      setNotice(saved.enabled ? "微信扫码登录已开启。" : "微信扫码登录已关闭。");
    } catch (failure) { setProblem(errorText(failure)); }
    finally { setBusy(undefined); }
  }

  async function saveConfiguration(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const secret = String(values.get("clientSecret") ?? "");
    setProblem(""); setNotice(""); setBusy("configuration");
    try {
      const saved = await api<SsoSettings>(path + "/config", undefined, { method: "PUT", body: {
        issuer: data?.issuer, clientId: String(values.get("clientId")), provider: String(values.get("provider")), ...(secret && { clientSecret: secret }),
      } });
      form.reset();
      client.setQueryData(["sso-settings"], saved);
      void client.invalidateQueries({ queryKey: ["sso"] });
      setNotice("微信登录配置已保存。");
    } catch (failure) { setProblem(errorText(failure)); }
    finally { setBusy(undefined); }
  }

  return <section className="panel form-panel" aria-label="微信扫码登录设置">
    <SectionHead title="微信扫码登录" description="使用五六零账号中心的微信公众号。已注册用户绑定微信后，可扫码直接登录。" action={<QrCode size={20} aria-hidden="true" />} />
    <Problem message={error ?? problem} retry={error ? reload : undefined} />
    {data ? <div className="stack">
      <p>{!data.configured ? "五六零 SSO 客户端尚未配置。" : data.enabled ? "当前已开启扫码登录和微信绑定。" : "当前使用工作台账号和密码登录。"}</p>
      <div className="inline-actions"><Button type="button" disabled={!data.configured || Boolean(busy)} onClick={() => void toggle(!data.enabled)}>
        {busy === "toggle" ? "正在保存…" : data.enabled ? "关闭扫码登录" : "开启扫码登录"}
      </Button></div>
      <form className="stack sso-configuration" key={`${data.clientId}:${data.provider}:${data.secretConfigured}`} onSubmit={saveConfiguration}>
        <div className="page-columns equal-columns">
          <Field label="五六零 SSO 地址"><input value={data.issuer ?? ""} readOnly /></Field>
          <Field label="微信提供方"><input name="provider" defaultValue={data.provider ?? ""} required maxLength={80} autoComplete="off" spellCheck={false} disabled={Boolean(busy)} /></Field>
          <Field label="客户端 ID"><input name="clientId" defaultValue={data.clientId ?? ""} required maxLength={160} autoComplete="off" spellCheck={false} disabled={Boolean(busy)} /></Field>
          <Field label="客户端密钥" help={data.secretConfigured ? "密钥已配置。留空沿用，更换客户端时请填写新密钥。" : "填写五六零 SSO 分配的客户端密钥。"}>
            <input type="password" name="clientSecret" autoComplete="new-password" maxLength={512} required={!data.secretConfigured} disabled={Boolean(busy)} />
          </Field>
        </div>
        <Field label="登录回调地址" help="在五六零账号中心的客户端中登记此地址。"><input value={data.callback ?? ""} readOnly /></Field>
        <div className="form-actions"><Button type="submit" variant="primary" disabled={Boolean(busy)}>{busy === "configuration" ? "正在保存…" : "保存微信登录配置"}</Button></div>
      </form>
      {notice && <div className="notice good" role="status">{notice}</div>}
    </div> : loading && <Loading />}
  </section>;
}

export function SsoAccountPanel({ returnTo }: { returnTo?: "/settings/wechat" } = {}) {
  const sso = useSso("LINK");
  const { enabled, linked } = sso.status.data ?? {};
  if (!returnTo && !enabled && !sso.problem) return null;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const password = new FormData(form).get("password");
    if (typeof password !== "string" || !password) return;
    form.reset();
    void sso.start({ mode: "LINK", password, ...(returnTo && { returnTo }) });
  }

  return <section className="panel form-panel" aria-label="五六零账号">
    <SectionHead title="五六零账号" description="绑定微信公众号后，可以用微信扫码登录此工作台。" action={<QrCode size={20} aria-hidden="true" />} />
    <Problem message={sso.problem} />
    {returnTo && !enabled && (sso.status.loading ? <Loading /> : <p className="muted">当前未开启微信扫码登录。</p>)}
    {enabled && (linked ? <div className="notice good" role="status">已绑定，可以使用微信扫码登录。</div> :
      <form className="stack" method="post" onSubmit={submit}>
        <Field label="当前密码" help="验证工作台密码后，前往五六零使用微信扫码授权。">
          <input type="password" name="password" required maxLength={128} autoComplete="current-password" disabled={sso.starting} />
        </Field>
        <div className="inline-actions"><Button type="submit" disabled={sso.starting}>
          <QrCode size={17} aria-hidden="true" />{sso.starting ? "正在跳转…" : "扫码绑定"}
        </Button></div>
      </form>)}
  </section>;
}
