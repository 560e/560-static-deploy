"use client";

import { Globe2, ImageIcon, Upload } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { copyrightOwner, siteAssetMaxBytes, siteSettingsLimits, siteSettingsPath, type SiteSettings } from "../../../packages/site-settings";
import { api, errorText } from "../lib/api";
import { Button } from "./button";
import { Field, Loading, Problem, SectionHead } from "./ui";

type ApplySettings = (updated: Partial<SiteSettings>) => Promise<void>;
type SiteTextSettings = Pick<SiteSettings, "title" | "subtitle" | "copyrightText">;

function textSettings({ title, subtitle, copyrightText }: SiteSettings): SiteTextSettings {
  return { title, subtitle, copyrightText };
}

export function SiteCopyright({ text, className }: { text: string; className: string }) {
  const extra = text.trim();
  return <footer className={className} role="contentinfo">
    <small>© {new Date().getFullYear()} {copyrightOwner}{extra && extra !== copyrightOwner && <> · <bdi>{extra}</bdi></>}</small>
  </footer>;
}

export function SiteSettingsPanel({ settings, error, reload, onSaved }: {
  settings?: SiteSettings; error?: string; reload(): void; onSaved: ApplySettings;
}) {
  return <section className="panel form-panel site-settings-panel" aria-label="站点设置">
    <SectionHead title="站点设置" description="登录页和管理台共用这些设置。" action={<Globe2 size={20} aria-hidden="true" />} />
    <Problem message={error} retry={reload} />
    {settings ? <div className="site-settings-body">
      <SiteSettingsForm settings={settings} onSaved={onSaved} />
      <div className="site-asset-list section-divider" role="group" aria-label="品牌素材">
        <h3>品牌素材</h3>
        <SiteAssetSettings kind="logo" url={settings.logoUrl} onSaved={onSaved} />
        <SiteAssetSettings kind="icon" url={settings.iconUrl} onSaved={onSaved} />
      </div>
    </div> : !error && <Loading label="正在读取站点设置" />}
  </section>;
}

function SiteSettingsForm({ settings, onSaved }: { settings: SiteSettings; onSaved: ApplySettings }) {
  const [saved, setSaved] = useState(false);
  const { register, handleSubmit, reset, setError, formState: { errors, isDirty, isSubmitting } } = useForm<SiteTextSettings>({ defaultValues: textSettings(settings) });
  const submit = handleSubmit(async values => {
    setSaved(false);
    try {
      const result = await api<SiteSettings>(siteSettingsPath, undefined, { method: "PUT", body: values });
      const updated = textSettings(result);
      reset(updated);
      await onSaved(updated);
      setSaved(true);
    } catch (error) {
      setError("root.server", { message: errorText(error) });
    }
  });

  return <form className="stack" noValidate onSubmit={submit}>
    <fieldset className="field-group">
      <legend>站点标识</legend>
      <div className="field-group-body">
        <div className="form-columns">
          <Field label="站点标题"><input required maxLength={siteSettingsLimits.title} aria-invalid={Boolean(errors.title)} {...register("title", {
            validate: value => Boolean(value.trim()) || "请输入站点标题。",
          })} /></Field>
          <Field label="站点副标题"><input maxLength={siteSettingsLimits.subtitle} {...register("subtitle")} /></Field>
        </div>
        <Field label="附加版权信息" help={"固定署名为「" + copyrightOwner + "」。"}><input maxLength={siteSettingsLimits.copyrightText} {...register("copyrightText")} /></Field>
      </div>
    </fieldset>
    <Problem message={errors.title?.message ?? errors.root?.server?.message} />
    {saved && !isDirty && <div className="notice good" role="status">站点设置已保存</div>}
    <div className="inline-actions"><Button type="submit" variant="primary" disabled={isSubmitting || !isDirty}>{isSubmitting ? "正在保存…" : "保存站点设置"}</Button></div>
  </form>;
}

function SiteAssetSettings({ kind, url, onSaved }: { kind: "logo" | "icon"; url?: string | null; onSaved: ApplySettings }) {
  const input = useRef<HTMLInputElement>(null);
  const helpId = useId();
  const [draft, setDraft] = useState<{ file: File; preview: string }>();
  const [busy, setBusy] = useState<"upload" | "remove">();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const icon = kind === "icon";
  const label = icon ? "站点图标" : "站点 Logo";
  const actionName = icon ? "图标" : " Logo";
  const formats = icon ? "PNG、JPEG、WebP 或 ICO" : "PNG、JPEG 或 WebP";
  const limit = icon ? "256 KiB" : "1 MiB";
  const path = siteSettingsPath + "/assets/" + kind;
  const preview = draft?.preview ?? url;

  useEffect(() => {
    if (draft) return () => URL.revokeObjectURL(draft.preview);
  }, [draft]);

  function choose(file?: File) {
    setDraft(undefined);
    setError("");
    setNotice("");
    if (!file) return;
    if (!(icon ? /\.(png|jpe?g|webp|ico)$/i : /\.(png|jpe?g|webp)$/i).test(file.name)) {
      setError("请选择 " + formats + " 图片。");
    } else if (!file.size || file.size > siteAssetMaxBytes[kind]) {
      setError("请选择非空且不超过 " + limit + " 的图片。");
    } else {
      setDraft({ file, preview: URL.createObjectURL(file) });
      return;
    }
    if (input.current) input.current.value = "";
  }

  async function save(method: "PUT" | "DELETE") {
    if (busy || (method === "PUT" && !draft)) return;
    setBusy(method === "PUT" ? "upload" : "remove");
    setError("");
    setNotice("");
    try {
      const result = await api<SiteSettings>(path, undefined, { method, body: method === "PUT" ? draft?.file : undefined });
      await onSaved(icon ? { iconUrl: result.iconUrl } : { logoUrl: result.logoUrl });
      setDraft(undefined);
      if (input.current) input.current.value = "";
      setNotice(label + (method === "PUT" ? "已更新。" : "已移除。"));
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(undefined);
    }
  }

  return <div className="site-asset" role="group" aria-label={label}>
    <div className="site-asset-preview">{preview ? <img src={preview} alt={label + "预览"} /> : <ImageIcon size={19} aria-hidden="true" />}</div>
    <div className="site-asset-info">
      <strong>{label}</strong>
      <small className="field-help" id={helpId}>{formats} · 最大 {limit}</small>
      {draft && <small className="site-asset-filename" title={draft.file.name}>{draft.file.name}</small>}
    </div>
    <div className="inline-actions site-asset-actions">
      <label className="button secondary compact site-asset-picker">
        <Upload size={13} aria-hidden="true" /><span>选择文件</span>
        <input ref={input} aria-label="选择文件" aria-describedby={helpId} type="file" disabled={Boolean(busy)}
          accept={".png,.jpg,.jpeg,.webp" + (icon ? ",.ico" : "")} onChange={event => choose(event.currentTarget.files?.[0])} />
      </label>
      <Button type="button" size="compact" disabled={Boolean(busy) || !draft} onClick={() => void save("PUT")}>
        {busy === "upload" ? "正在上传…" : (url ? "更换" : "上传") + actionName}
      </Button>
      {url && <Button type="button" size="compact" variant="ghost" disabled={Boolean(busy)} onClick={() => void save("DELETE")}>
        {busy === "remove" ? "正在移除…" : "移除" + actionName}
      </Button>}
    </div>
    <Problem message={error} />
    {notice && <div className="notice good" role="status">{notice}</div>}
  </div>;
}
