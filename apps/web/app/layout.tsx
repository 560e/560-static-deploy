import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Providers } from "../components/providers";
import "./styles.css";

export const metadata: Metadata = {
  title: "五六零静态发布",
  description: "管理静态站点、产物版本和托管目标。"
};

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="zh-CN" suppressHydrationWarning><body><Providers>{children}</Providers></body></html>;
}
