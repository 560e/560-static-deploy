"use client";

import { BookOpen, ChevronLeft, ChevronRight, Globe2, Layers3, PackageOpen, X } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import type { SiteSettings } from "../../../packages/site-settings";
import lettering from "../app/coast/lettering.webp";
import { SiteCopyright } from "./site-settings";
import { Brand } from "./ui";

const scenes = ["银滩帆影", "红树林", "渔港灯火"];

export function LoginScene({ settings, themeToggle, children }: {
  settings: SiteSettings; themeToggle: ReactNode; children: ReactNode;
}) {
  const [scene, setScene] = useState(0);
  const guideId = useId();
  const change = (step: number) => setScene(index => (index + step + scenes.length) % scenes.length);

  return <main className="login" data-scene={scene}>
    <div className="login-art" aria-hidden="true" />
    <header className="login-brand">
      <Brand settings={settings} />
      <div className="login-tools">
        <button className="icon-button" type="button" aria-label="发布流程" popoverTarget={guideId}>
          <BookOpen size={19} aria-hidden="true" /><span>发布流程</span>
        </button>
        {themeToggle}
      </div>
    </header>
    <aside id={guideId} className="login-pipeline" popover="auto" aria-label="发布流程">
      <div className="section-head">
        <h2>发布流程</h2>
        <button className="icon-button" type="button" aria-label="关闭发布流程" popoverTarget={guideId} popoverTargetAction="hide"><X size={18} /></button>
      </div>
      <ol>
        <li><PackageOpen /><span><strong>导入站点</strong><small>上传静态文件或连接 GitHub</small></span></li>
        <li><Layers3 /><span><strong>管理版本</strong><small>保留每次发布的站点产物</small></span></li>
        <li><Globe2 /><span><strong>发布与验证</strong><small>选择托管平台，验证公网 HTTPS</small></span></li>
      </ol>
    </aside>
    <div className="login-title">
      <img src={lettering.src} alt="潮起北海" width={lettering.width} height={lettering.height} />
      <span lang="en">BEIHAI · GUANGXI</span>
    </div>
    {children}
    <div className="scene-controls" role="group" aria-label="切换北海风景">
      <button type="button" className="icon-button" onClick={() => change(-1)} aria-label="上一张背景"><ChevronLeft /></button>
      <span aria-live="polite" aria-atomic="true"><span className="sr-only">{scenes[scene]}</span>
        {String(scene + 1).padStart(2, "0")}<i />{String(scenes.length).padStart(2, "0")}
      </span>
      <button type="button" className="icon-button" onClick={() => change(1)} aria-label="下一张背景"><ChevronRight /></button>
    </div>
    <SiteCopyright className="login-footer" text={settings.copyrightText} />
  </main>;
}
