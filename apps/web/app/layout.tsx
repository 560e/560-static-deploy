import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Providers } from "../components/providers";
import "./styles.css";
import "./section-layout.css";
import "./project-layout.css";
import "./release-layout.css";
import "./admin-layout.css";

export const metadata: Metadata = {
  description: "管理静态站点、产物版本和托管目标。"
};

export const viewport: Viewport = {
  viewportFit: "cover"
};

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="zh-CN" suppressHydrationWarning><body><Providers>{children}</Providers></body></html>;
}
