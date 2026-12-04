import Link from "next/link";

export const releaseRecordsPath = "/projects/releases";
export const accountUsagePath = "/accounts/usage";

export function WorkspaceTabs({ group, secondary = false }: { group: "projects" | "accounts"; secondary?: boolean }) {
  const projects = group === "projects";
  return <nav className="workspace-tabs" aria-label={projects ? "项目页面" : "托管账户页面"}>
    <Link href={projects ? "/projects" : "/accounts"} aria-current={!secondary ? "page" : undefined}>
      {projects ? "项目列表" : "账户列表"}
    </Link>
    <Link href={projects ? releaseRecordsPath : accountUsagePath} aria-current={secondary ? "page" : undefined}>
      {projects ? "发布记录" : "使用量"}
    </Link>
  </nav>;
}
