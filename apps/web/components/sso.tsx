"use client";

import { QrCode } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, errorText, useResource } from "../lib/api";
import type { Session } from "../lib/models";
import { Button } from "./button";
import { Field, Loading, Problem, SectionHead } from "./ui";

type SsoStart = { mode: "LOGIN" } | { mode: "LINK"; password: string; returnTo?: "/settings/wechat" };
type SsoMode = SsoStart["mode"];
type SsoStatus = { enabled: boolean; linked: boolean; passwordLoginEnabled: boolean; browserReuse?: boolean };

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

function callbackProblem(mode: SsoMode, result: string | null, passwordLoginEnabled: boolean) {
  if (mode === "LOGIN" && (result === "unlinked" || (result === "bind" && !passwordLoginEnabled))) {
    return passwordLoginEnabled
      ? "此五六零账号尚未绑定。请先用密码登录，再到系统设置扫码绑定。"
      : "此微信尚未绑定工作台账号。请联系平台管理员。";
  }
  if (mode === "LINK" && result === "conflict") return "绑定冲突。此工作台账号或五六零账号已有绑定。";
  if (result === "cancelled") return "已取消五六零授权，可以重新扫码。";
  if (result === "failed") return mode === "LOGIN" ? "五六零扫码登录失败，请重新扫码。" : "五六零账号绑定失败，请重试。";
}

export function useSso(mode: SsoMode) {
  const params = useSearchParams();
  const result = params.get("sso");
  const scan = params.get("scan");
  const status = useResource<SsoStatus>(["sso", mode], signal => api(ssoPath, undefined, { signal }));
  const passwordLoginEnabled = status.data?.passwordLoginEnabled !== false;
  const pendingScan = passwordLoginEnabled && mode === "LOGIN" && result === "bind" && scan && /^[A-Za-z0-9_-]{43}$/.test(scan) ? scan : null;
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

  const start = useCallback(async (body: SsoStart) => {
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
  }, []);

  return { status, starting, pendingScan, passwordLoginEnabled, problem: problem ?? callbackProblem(mode, result, passwordLoginEnabled), start };
}

const callbackPath = "/api/v1/auth/sso/callback";

async function checkBrowserSession(authorizationUrl: string, state: string, signal: AbortSignal) {
  const auth = new URL(trustedAuthorizationUrl(authorizationUrl));
  const sameSite = (location.origin === "https://demo.560e.com" && auth.origin === "https://auth.560e.com") ||
    (location.protocol === "http:" && auth.protocol === "http:" &&
      loopbackHosts.has(location.hostname) && auth.hostname === location.hostname);
  if (!sameSite || auth.pathname !== "/login/oauth/authorize" || auth.hash ||
    auth.searchParams.get("redirect_uri") !== new URL(callbackPath, location.origin).href ||
    auth.searchParams.get("prompt") !== "none" || auth.searchParams.get("state") !== state || !/^[\w-]{43}$/.test(state)) {
    return false;
  }
  // The browser sends its own same-site SSO cookie. Only Demo's callback can
  // record a verified result. An opaque response alone grants nothing.
  await fetch(auth, { mode: "no-cors", credentials: "include", redirect: "follow", referrerPolicy: "no-referrer",
    cache: "no-store", signal });
  return true;
}

export function useSilentWechatLogin(enabled: boolean, onSuccess: (session: Session) => void) {
  const [finished, setFinished] = useState(false);
  useEffect(() => {
    if (!enabled || finished) return;
    const request = new AbortController();
    const { signal } = request;
    let disposed = false;
    const timeout = setTimeout(() => request.abort(), 6500);
    async function attempt() {
      try {
        const { authorizationUrl, state } = await api<{ authorizationUrl: string; state: string }>(ssoPath + "/start", undefined,
          { body: { mode: "SILENT" }, signal });
        if (!await checkBrowserSession(authorizationUrl, state, signal) || signal.aborted) return;
        const result = await api<{ status: string }>(ssoPath + "/silent/complete", undefined, { body: { state }, signal });
        if (result.status !== "signed_in" || signal.aborted) return;
        const session = await api<Session>("/auth/session", undefined, { signal });
        if (!signal.aborted) onSuccess(session);
      } catch { /* The normal login controls remain available when reuse fails. */ }
      finally {
        clearTimeout(timeout);
        if (!disposed) setFinished(true);
      }
    }
    void attempt();
    return () => { disposed = true; request.abort(); clearTimeout(timeout); };
  }, [enabled, finished, onSuccess]);
  return enabled && !finished;
}

type LoginQr = { state: string; imageUrl: string; expiresIn: number };
type ScanStatus = "waiting" | "awaiting_authorization" | "expired" | "signed_in" | "unlinked" | "failed";

export function InlineWechatLogin({ onSuccess, onPolicyChange }: {
  onSuccess(session: Session): void; onPolicyChange(): void;
}) {
  const [refresh, setRefresh] = useState(0);
  const [qr, setQr] = useState<LoginQr>();
  const [status, setStatus] = useState("");
  const [problem, setProblem] = useState("");
  const [imageFailed, setImageFailed] = useState(false);

  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    let timer: ReturnType<typeof setTimeout>;

    function reloadPolicy() {
      setQr(undefined);
      setStatus("");
      setProblem("登录方式已更新，请重新获取二维码。");
      onPolicyChange();
    }

    async function completeLogin() {
      setQr(undefined);
      setImageFailed(false);
      setStatus("正在登录…");
      try {
        const session = await api<Session>("/auth/session", undefined, { signal });
        if (!signal.aborted) onSuccess(session);
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) {
          setStatus("");
          setProblem("登录会话未建立，请重新扫码。");
          return;
        }
        timer = setTimeout(() => void completeLogin(), 4000);
      }
    }

    async function create() {
      setQr(undefined);
      setImageFailed(false);
      setProblem("");
      setStatus("正在获取二维码…");
      try {
        const issued = await api<LoginQr>(ssoPath + "/qr", undefined, { body: {}, signal });
        if (signal.aborted) return;
        setQr(issued);
        setStatus("等待微信扫码");
        const expiresAt = performance.now() + issued.expiresIn * 1000;
        timer = setTimeout(() => void poll(issued.state, expiresAt), 2000);
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ApiError && error.status === 409) return reloadPolicy();
        setStatus("");
        setProblem("暂时无法获取微信二维码，请重试。");
      }
    }

    async function poll(state: string, expiresAt: number) {
      try {
        const { status } = await api<{ status: ScanStatus }>(ssoPath + "/qr/status", undefined, { body: { state }, signal });
        if (signal.aborted) return;
        if (status === "signed_in") return void completeLogin();
        if (status === "expired" || (status === "waiting" && performance.now() >= expiresAt)) return void create();
        if (status === "unlinked" || status === "failed") {
          setQr(undefined);
          setStatus("");
          setProblem(status === "unlinked" ? "此微信尚未绑定工作台账号。请联系平台管理员。" : "扫码登录未完成，请重新扫码。");
          return;
        }
        setStatus(status === "awaiting_authorization" ? "请打开公众号消息里的授权链接" : "等待微信扫码");
        timer = setTimeout(() => void poll(state, expiresAt), 2000);
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ApiError && error.status === 409) return reloadPolicy();
        if (performance.now() >= expiresAt) return void create();
        setStatus("正在重新连接扫码服务…");
        timer = setTimeout(() => void poll(state, expiresAt), 4000);
      }
    }

    void create();
    return () => { request.abort(); clearTimeout(timer); };
  }, [onPolicyChange, onSuccess, refresh]);

  return <section className="login-qr" aria-label="微信公众号扫码登录">
    {qr && !imageFailed && <div className="login-qr-image">
      <img src={qr.imageUrl} alt="五六零人工智能微信公众号登录二维码" width={200} height={200}
        referrerPolicy="no-referrer" onError={() => setImageFailed(true)} />
    </div>}
    <p className="login-qr-account">公众号 · <strong>五六零人工智能</strong></p>
    {(imageFailed || problem) && <Problem message={imageFailed ? "二维码图片加载失败，请重新获取。" : problem} />}
    <div role="status" aria-live="polite">{!imageFailed && status}</div>
    {qr && !imageFailed && <p>用微信扫一扫，按提示关注公众号并打开授权链接。二维码过期后自动更新。</p>}
    {(qr || problem) && <Button type="button" onClick={() => setRefresh(value => value + 1)}>重新获取二维码</Button>}
  </section>;
}

type SsoSettings = { configured: boolean; enabled: boolean; passwordLoginEnabled: boolean; canDisablePasswordLogin: boolean; issuer: string; clientId: string; provider: string; callback: string; secretConfigured: boolean };

export function SsoSettingsPanel() {
  const client = useQueryClient();
  const path = ssoPath + "/settings";
  const { data, error, loading, reload } = useResource(["sso-settings"], signal => api<SsoSettings>(path, undefined, { signal }));
  const [busy, setBusy] = useState<"configuration" | "toggle" | "password">();
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");

  async function toggle(enabled: boolean, passwordLoginEnabled?: boolean) {
    setProblem(""); setNotice(""); setBusy(passwordLoginEnabled === undefined ? "toggle" : "password");
    try {
      const saved = await api<SsoSettings>(path, undefined, { method: "PUT", body: { enabled, passwordLoginEnabled } });
      client.setQueryData<SsoSettings>(["sso-settings"], current => current && { ...current, ...saved });
      void client.invalidateQueries({ queryKey: ["sso"] });
      setNotice(passwordLoginEnabled === undefined
        ? (saved.enabled ? "微信扫码登录已开启。" : "微信扫码登录已关闭。")
        : (passwordLoginEnabled ? "账号密码登录已开启。" : "已切换为仅允许微信扫码登录。"));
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
      <p>{!data.configured ? "五六零 SSO 客户端尚未配置。" : data.passwordLoginEnabled === false
        ? "当前仅允许微信扫码登录。" : data.enabled ? "当前可用微信扫码或账号密码登录。" : "当前使用工作台账号和密码登录。"}</p>
      <div className="inline-actions">
        <Button type="button" disabled={!data.configured || data.passwordLoginEnabled === false || Boolean(busy)} onClick={() => void toggle(!data.enabled)}>
          {busy === "toggle" ? "正在保存…" : data.enabled ? "关闭扫码登录" : "开启扫码登录"}
        </Button>
        {data.enabled && <Button type="button" disabled={Boolean(busy) || (data.passwordLoginEnabled !== false && !data.canDisablePasswordLogin)}
          onClick={() => void toggle(true, data.passwordLoginEnabled === false)}>
          {busy === "password" ? "正在保存…" : data.passwordLoginEnabled === false ? "恢复密码登录" : "仅允许微信扫码登录"}
        </Button>}
      </div>
      {data.enabled && data.passwordLoginEnabled !== false && !data.canDisablePasswordLogin &&
        <p className="muted">绑定微信并用扫码重新登录后，即可关闭密码登录。</p>}
      {data.passwordLoginEnabled === false && <p className="muted">修改 SSO 配置或关闭扫码登录前，请先恢复密码登录。</p>}
      <form className="stack sso-configuration" key={`${data.clientId}:${data.provider}:${data.secretConfigured}`} onSubmit={saveConfiguration}>
        <div className="page-columns equal-columns">
          <Field label="五六零 SSO 地址"><input value={data.issuer ?? ""} readOnly /></Field>
          <Field label="微信提供方"><input name="provider" defaultValue={data.provider ?? ""} required maxLength={80} autoComplete="off" spellCheck={false} disabled={Boolean(busy) || data.passwordLoginEnabled === false} /></Field>
          <Field label="客户端 ID"><input name="clientId" defaultValue={data.clientId ?? ""} required maxLength={160} autoComplete="off" spellCheck={false} disabled={Boolean(busy) || data.passwordLoginEnabled === false} /></Field>
          <Field label="客户端密钥" help={data.secretConfigured ? "密钥已配置。留空沿用，更换客户端时请填写新密钥。" : "填写五六零 SSO 分配的客户端密钥。"}>
            <input type="password" name="clientSecret" autoComplete="new-password" maxLength={512} required={!data.secretConfigured} disabled={Boolean(busy) || data.passwordLoginEnabled === false} />
          </Field>
        </div>
        <Field label="登录回调地址" help="在五六零账号中心的客户端中登记此地址。"><input value={data.callback ?? ""} readOnly /></Field>
        <div className="form-actions"><Button type="submit" variant="primary" disabled={Boolean(busy) || data.passwordLoginEnabled === false}>{busy === "configuration" ? "正在保存…" : "保存微信登录配置"}</Button></div>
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
