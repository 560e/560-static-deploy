import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Providers } from "../components/providers";
import "@fontsource-variable/inter";
import "@fontsource-variable/source-sans-3";
import "./styles.css";
import "./section-layout.css";
import "./project-layout.css";
import "./release-layout.css";
import "./admin-layout.css";

export const metadata: Metadata = {
  description: "管理静态站点、产物版本和托管目标。",
  other: { "page-type": "software", "site-kind": "software" }
};

export const viewport: Viewport = {
  viewportFit: "cover"
};

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="zh-CN" data-type="software" suppressHydrationWarning><body><Providers>{children}</Providers></body></html>;
}
