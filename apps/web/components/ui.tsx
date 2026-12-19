"use client";

import Link from "next/link";
import { ArrowRight, ArrowUpRight, Cloud, CloudCog, ExternalLink, FileArchive, Globe2, LoaderCircle, PackageOpen, Plus, Triangle, TriangleAlert, UploadCloud, X } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { useId, useRef, useState } from "react";
import type { SiteSettings } from "../../../packages/site-settings";
import { errorText, packDirectory } from "../lib/api";
import { formatBytes, providerNames, statusNames, webUrl, type ProviderId } from "../lib/models";
import { Button } from "./button";

export function Brand({ large = false, settings }: { large?: boolean; settings: SiteSettings }) {
  const { title, subtitle, logoUrl } = settings;
  const [brokenLogo, setBrokenLogo] = useState<string>();
  const showLogo = logoUrl && brokenLogo !== logoUrl;
  return <div className={large ? "brand brand-large" : "brand"}>
    <span className={showLogo ? "brand-mark custom-logo" : "brand-mark"} aria-hidden="true">{showLogo
      ? <img className="brand-logo" src={logoUrl} alt="" onError={() => setBrokenLogo(logoUrl)} />
      : <svg viewBox="0 0 64 44" fill="currentColor" focusable="false">
          <path d="M4 22C14 19 16 3 32 3c12 0 16 14 31 6-6 10-15 15-25 10C23 11 20 29 4 22Z" />
          <path d="M0 37c12-2 18-17 30-16 12 0 18 13 31 5-5 10-15 16-27 11C20 30 14 44 0 37Z" />
        </svg>}</span>
    <span><strong title={title}>{title}</strong>{subtitle && <small title={subtitle}>{subtitle}</small>}</span>
  </div>;
}

export function Header({ title, description, actions, eyebrow }: { title: string; description?: string; actions?: ReactNode; eyebrow?: ReactNode }) {
  return <header className="page-header" data-enter><div>{eyebrow}<h1>{title}</h1>{description && <p>{description}</p>}</div>{actions && <div className="header-actions">{actions}</div>}</header>;
}

export function SectionHead({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return <div className="section-head"><div><h2>{title}</h2>{description && <p>{description}</p>}</div>{action}</div>;
}

export function Go({ href, children, kind = "secondary" }: { href: string; children: ReactNode; kind?: "primary" | "secondary" | "ghost" }) {
  return <Button asChild variant={kind}><Link href={href}>{children}</Link></Button>;
}

export function NewRelease({ href = "/deployments/new" }: { href?: string }) {
  return <Go href={href} kind="primary"><Plus size={17} />新建发布</Go>;
}

export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  return <Link className="text-link" href={href}>{children}<ArrowRight size={15} /></Link>;
}

export function External({ url, children }: { url?: string | null; children?: ReactNode }) {
  const safe = webUrl(url);
  if (!safe) return <span className="muted">—</span>;
  return <a className="text-link external-link" href={safe} target="_blank" rel="noreferrer"><span>{children ?? new URL(safe).hostname}</span><ExternalLink size={13} /></a>;
}

export function Status({ value, fallback = "待验证" }: { value?: string | null; fallback?: string }) {
  const status = value?.toUpperCase() ?? "";
  const tone = /SUCCESS|SUCCEEDED|^VERIFIED$|^VALID$|^ACTIVE$|^READY$|^CONNECTED$|^ONLINE$/.test(status) && !/PARTIAL/.test(status) ? "success" :
    /FAIL|ERROR|^INVALID$|OFFLINE/.test(status) ? "danger" :
    /PENDING|QUEUED|UNKNOWN|UNCERTAIN|UNVERIFIED|PARTIAL|RECONCILIATION/.test(status) ? "warning" :
    /RUNNING|DEPLOYING|UPLOADING|VERIFYING/.test(status) ? "info" : "neutral";
  return <span className={"status " + tone}><i />{statusNames[status] ?? (value || fallback)}</span>;
}

export function ProviderMark({ provider }: { provider?: ProviderId }) {
  const isEdge = provider === "tencent-edgeone";
  const isVercel = provider === "vercel";
  const Icon = isVercel ? Triangle : isEdge ? Globe2 : provider === "cloudflare-workers" ? CloudCog : Cloud;
  return <span className="provider-mark" data-provider={provider} aria-hidden="true"><Icon size={18} strokeWidth={1.8} /></span>;
}

export function ProviderLabel({ provider }: { provider?: ProviderId }) {
  return <span className="provider-label"><ProviderMark provider={provider} />{provider ? providerNames[provider] ?? provider : "—"}</span>;
}

export function Empty({ title, description, action, icon: Icon = PackageOpen }: { title: string; description?: string; action?: ReactNode; icon?: ComponentType<{ size?: number; strokeWidth?: number }> }) {
  return <div className="empty"><span className="empty-icon"><Icon size={25} strokeWidth={1.6} /></span><strong>{title}</strong>{description && <p>{description}</p>}{action}</div>;
}

export function Problem({ message, retry }: { message?: string; retry?: () => void }) {
  if (!message) return null;
  return <div className="notice error" role="alert"><TriangleAlert size={18} /><span>{message}</span>{retry && <Button size="compact" onClick={retry}>重试</Button>}</div>;
}

export function Loading({ label = "正在加载" }: { label?: string }) {
  return <div className="loading" role="status"><LoaderCircle className="spin" size={18} />{label}…</div>;
}

export function UploadPicker({ file, onChange, disabled }: { file: File | null; onChange(value: File | null): void; disabled?: boolean }) {
  const id = useId();
  const directoryInput = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState("");
  const [packing, setPacking] = useState(false);
  const [dragging, setDragging] = useState(false);
  function pick(value?: File) {
    if (!value) return;
    if (!/\.(html?|zip)$/i.test(value.name) || value.size === 0) {
      setProblem("请选择非空的 HTML 或 ZIP 文件。");
      return;
    }
    setProblem("");
    onChange(value);
  }
  async function directory(files: File[]) {
    if (!files.length) return;
    setPacking(true);
    setProblem("");
    try { onChange(await packDirectory(files)); }
    catch (error) { setProblem(errorText(error)); }
    finally { setPacking(false); }
  }
  return <div className="upload-picker">
    <div className={"drop-zone" + (dragging ? " dragging" : "")} onDragOver={event => { event.preventDefault(); if (!disabled && !packing) setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={event => {
      event.preventDefault();
      setDragging(false);
      if (disabled || packing) return;
      if (event.dataTransfer.files.length !== 1) { setProblem("请逐次上传一个 HTML 或 ZIP 文件。"); return; }
      pick(event.dataTransfer.files[0]);
    }}>
      <span className="empty-icon"><UploadCloud size={27} strokeWidth={1.7} /></span>
      <strong>{packing ? "正在打包目录…" : "拖放发布文件到这里"}</strong>
      <p>支持 HTML、ZIP 或包含 index.html 的静态目录</p>
      <div className="inline-actions">
        <label htmlFor={id} className="button secondary">选择文件</label>
        <input id={id} className="sr-only" type="file" accept=".html,.htm,.zip" disabled={disabled || packing} aria-label="选择文件" onChange={event => { pick(event.target.files?.[0]); event.target.value = ""; }} />
        <button type="button" className="button ghost" onClick={() => directoryInput.current?.click()} disabled={disabled || packing}>选择目录</button>
        <input ref={directoryInput} className="sr-only" tabIndex={-1} type="file" multiple {...{ webkitdirectory: "" }} disabled={disabled || packing} aria-label="选择目录" onChange={event => { void directory(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
      </div>
    </div>
    {file && <div className="picked-file"><FileArchive size={20} /><div><strong>{file.name}</strong><small>{formatBytes(file.size)}</small></div><button type="button" className="icon-button" aria-label="移除文件" onClick={() => onChange(null)} disabled={disabled || packing}><X size={18} /></button></div>}
    <Problem message={problem} />
  </div>;
}

export function Field({ label, help, children }: { label: string; help?: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}{help && <small>{help}</small>}</label>;
}

export function SiteArrow() { return <ArrowUpRight size={15} aria-hidden="true" />; }
