"use client";

import { QrCode } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { api, ApiError, useResource } from "../lib/api";
import { Button } from "./button";
import { Field, Problem, SectionHead } from "./ui";

type SsoStart = { mode: "LOGIN" } | { mode: "LINK"; password: string };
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
  const result = useSearchParams().get("sso");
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

  return { status, starting, problem: problem ?? callbackProblem(mode, result), start };
}

export function SsoAccountPanel() {
  const sso = useSso("LINK");
  const { enabled, linked } = sso.status.data ?? {};
  if (!enabled && !sso.problem) return null;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const password = new FormData(form).get("password");
    if (typeof password !== "string" || !password) return;
    form.reset();
    void sso.start({ mode: "LINK", password });
  }

  return <section className="panel form-panel" aria-label="五六零账号">
    <SectionHead title="五六零账号" action={<QrCode size={20} aria-hidden="true" />} />
    <Problem message={sso.problem} />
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
