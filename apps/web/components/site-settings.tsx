"use client";

import { Globe2 } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { copyrightOwner, siteAssetMaxBytes, siteSettingsLimits, siteSettingsPath, type SiteSettings } from "../../../packages/site-settings";
import { api, errorText } from "../lib/api";
import { Button } from "./button";
import { ImageAssetSettings } from "./image-asset-settings";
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
        <ImageAssetSettings<SiteSettings> label="站点 Logo" removeLabel="移除 Logo" path={siteSettingsPath + "/assets/logo"}
          maxBytes={siteAssetMaxBytes.logo} url={settings.logoUrl} onSaved={saved => onSaved({ logoUrl: saved.logoUrl })} />
        <ImageAssetSettings<SiteSettings> label="站点图标" removeLabel="移除图标" path={siteSettingsPath + "/assets/icon"}
          maxBytes={siteAssetMaxBytes.icon} url={settings.iconUrl} icon onSaved={saved => onSaved({ iconUrl: saved.iconUrl })} />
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
      <div className="field-group-body site-identity-fields">
        <Field label="站点标题"><input required maxLength={siteSettingsLimits.title} aria-invalid={Boolean(errors.title)} {...register("title", {
            validate: value => Boolean(value.trim()) || "请输入站点标题。",
          })} /></Field>
        <Field label="站点副标题"><input maxLength={siteSettingsLimits.subtitle} {...register("subtitle")} /></Field>
        <Field label="附加版权信息" help={"固定署名为「" + copyrightOwner + "」。"}><input maxLength={siteSettingsLimits.copyrightText} {...register("copyrightText")} /></Field>
      </div>
    </fieldset>
    <Problem message={errors.title?.message ?? errors.root?.server?.message} />
    {saved && !isDirty && <div className="notice good" role="status">站点设置已保存</div>}
    <div className="inline-actions"><Button type="submit" variant="primary" disabled={isSubmitting || !isDirty}>{isSubmitting ? "正在保存…" : "保存站点设置"}</Button></div>
  </form>;
}
