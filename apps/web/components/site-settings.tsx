"use client";

import { Globe2 } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { copyrightOwner, siteSettingsLimits, siteSettingsPath, type SiteSettings } from "../../../packages/site-settings";
import { api, errorText } from "../lib/api";
import { Button } from "./button";
import { Field, Loading, Problem, SectionHead } from "./ui";

export function SiteCopyright({ text, className }: { text: string; className: string }) {
  return <footer className={className} role="contentinfo">
    <small>© {new Date().getFullYear()} {copyrightOwner}{text && <> · <bdi>{text}</bdi></>}</small>
  </footer>;
}

export function SiteSettingsPanel({ settings, error, reload, onSaved }: {
  settings?: SiteSettings; error?: string; reload(): void; onSaved(settings: SiteSettings): void;
}) {
  return <section className="panel form-panel" aria-label="站点设置">
    <SectionHead title="站点设置" description="登录页和管理台共用这些设置。" action={<Globe2 size={20} />} />
    <Problem message={error} retry={reload} />
    {settings ? <SiteSettingsForm settings={settings} onSaved={onSaved} /> : !error && <Loading label="正在读取站点设置" />}
  </section>;
}

function SiteSettingsForm({ settings, onSaved }: { settings: SiteSettings; onSaved(settings: SiteSettings): void }) {
  const [saved, setSaved] = useState(false);
  const { register, handleSubmit, reset, setError, formState: { errors, isDirty, isSubmitting } } = useForm<SiteSettings>({ defaultValues: settings });
  const submit = handleSubmit(async values => {
    setSaved(false);
    try {
      const result = await api<SiteSettings>(siteSettingsPath, undefined, { method: "PUT", body: values });
      reset(result);
      onSaved(result);
      setSaved(true);
    } catch (error) {
      setError("root.server", { message: errorText(error) });
    }
  });

  return <form className="stack" noValidate onSubmit={submit}>
    <div className="form-columns">
      <Field label="站点标题"><input required maxLength={siteSettingsLimits.title} aria-invalid={Boolean(errors.title)} {...register("title", {
        validate: value => Boolean(value.trim()) || "请输入站点标题。",
      })} /></Field>
      <Field label="站点副标题"><input maxLength={siteSettingsLimits.subtitle} {...register("subtitle")} /></Field>
    </div>
    <Field label="附加版权信息" help={"固定署名为「" + copyrightOwner + "」。"}><input maxLength={siteSettingsLimits.copyrightText} {...register("copyrightText")} /></Field>
    <Problem message={errors.title?.message ?? errors.root?.server?.message} />
    {saved && !isDirty && <div className="notice good" role="status">站点设置已保存</div>}
    <div className="inline-actions"><Button type="submit" variant="primary" disabled={isSubmitting || !isDirty}>{isSubmitting ? "正在保存…" : "保存站点设置"}</Button></div>
  </form>;
}
