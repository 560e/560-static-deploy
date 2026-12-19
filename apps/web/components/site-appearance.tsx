"use client";

import { Monitor, Moon, Palette, Sun } from "lucide-react";
import { type FormEvent, useState } from "react";
import { accentColorPattern, defaultSiteAppearance, siteSettingsPath, type DisplayMode, type SiteAppearance, type SiteSettings } from "../../../packages/site-settings";
import { api, errorText } from "../lib/api";
import { Button } from "./button";
import { Problem, SectionHead } from "./ui";

const modes = [
  { value: "system", label: "跟随系统", icon: Monitor },
  { value: "light", label: "白天", icon: Sun },
  { value: "dark", label: "夜晚", icon: Moon },
] as const;

const colors = [
  { name: "海青", value: defaultSiteAppearance.accentColor },
  { name: "靛蓝", value: "#4338ca" },
  { name: "蓝色", value: "#2563eb" },
  { name: "青绿", value: "#0f766e" },
  { name: "紫色", value: "#7e22ce" },
  { name: "玫红", value: "#be185d" },
  { name: "橙色", value: "#b45309" },
];

function ModeOptions({ label, value, select, useDefault }: {
  label: string; value: DisplayMode | null; select(value: DisplayMode): void; useDefault?(): void;
}) {
  return <div className="theme-options" role="group" aria-label={label}>
    {modes.map(({ value: mode, label, icon: Icon }) => (
      <button className="theme-option" key={mode} type="button" aria-pressed={value === mode} onClick={() => select(mode)}>
        <Icon size={14} aria-hidden="true" />{label}
      </button>
    ))}
    {useDefault && <button className="theme-option" type="button" aria-pressed={value === null} onClick={useDefault}>使用站点默认</button>}
  </div>;
}

export function SiteAppearancePanel({ appearance, globalAdmin, browserMode, onBrowserMode, onSaved }: {
  appearance: SiteAppearance;
  globalAdmin: boolean;
  browserMode: DisplayMode | null;
  onBrowserMode(value: DisplayMode | null): void;
  onSaved(updated: Partial<SiteSettings>): Promise<void>;
}) {
  const [draft, setDraft] = useState<SiteAppearance>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const value = draft ?? appearance;
  const color = value.accentColor.trim().toLowerCase();
  const colorValid = accentColorPattern.test(color);
  const dirty = value.defaultMode !== appearance.defaultMode || color !== appearance.accentColor;

  function change(fields: Partial<SiteAppearance>) {
    setDraft(current => ({ ...(current ?? appearance), ...fields }));
    setError("");
    setSaved(false);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!colorValid || !dirty || busy) return;
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      const updated = await api<SiteSettings>(siteSettingsPath + "/appearance", undefined, {
        method: "PUT", body: { defaultMode: value.defaultMode, accentColor: color },
      });
      await onSaved({ appearance: updated.appearance });
      setDraft(undefined);
      setSaved(true);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel form-panel appearance-panel" aria-label="外观">
    <SectionHead title="外观" action={<Palette size={18} aria-hidden="true" />} />
    {globalAdmin && <form className="stack" noValidate onSubmit={save}>
      <fieldset className="appearance-fields stack" disabled={busy}>
        <legend className="sr-only">站点默认外观</legend>
        <div className="appearance-row">
          <div className="appearance-label-block"><strong>主题颜色</strong><small>用于登录页和管理台的主操作与选中状态</small></div>
          <div className="appearance-color-controls">
            <div className="theme-swatches" role="group" aria-label="预设颜色">
              {colors.map(({ name, value }) => <button key={value} className="theme-swatch" type="button" title={name}
                aria-label={name} aria-pressed={color === value} onClick={() => change({ accentColor: value })}>
                <span style={{ backgroundColor: value }} aria-hidden="true" />
              </button>)}
            </div>
            <div className="theme-custom-color">
              <input type="color" aria-label="自定义主题颜色" value={colorValid ? color : appearance.accentColor}
                onChange={event => change({ accentColor: event.target.value })} />
              <input type="text" aria-label="主题颜色 HEX" placeholder={defaultSiteAppearance.accentColor} value={value.accentColor}
                maxLength={7} spellCheck={false} aria-invalid={!colorValid}
                onChange={event => change({ accentColor: event.target.value })} />
            </div>
            {!colorValid && <small className="appearance-error">请输入以 # 开头的六位颜色值</small>}
          </div>
        </div>
        <div className="appearance-row">
          <div className="appearance-label-block"><strong>默认显示模式</strong><small>适用于登录页与跟随站点默认的浏览器</small></div>
          <ModeOptions label="站点默认显示模式" value={value.defaultMode} select={defaultMode => change({ defaultMode })} />
        </div>
      </fieldset>
      <Problem message={error} />
      {saved && <div className="notice good" role="status">站点外观已保存</div>}
      <div className="form-actions"><Button type="submit" variant="primary" disabled={!dirty || !colorValid || busy}>{busy ? "正在保存…" : "保存外观"}</Button></div>
    </form>}
    <div className="appearance-row appearance-personal">
      <div className="appearance-label-block"><strong>此浏览器</strong></div>
      <ModeOptions label="此浏览器显示模式" value={browserMode} select={onBrowserMode} useDefault={() => onBrowserMode(null)} />
    </div>
  </section>;
}
