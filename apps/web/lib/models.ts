import type { ProjectReleaseTarget } from "./project-release-status";
import type { ConnectionOnlyProvider } from "../../../packages/provider-account-settings";

export type Workspace = { id: string; name: string; role: string };
export type Session = { user: { id: string; email: string; name?: string; globalAdmin: boolean; avatarUrl?: string | null }; workspaces: Workspace[] };
export type ProviderId = "cloudflare-workers" | "cloudflare-pages" | "tencent-edgeone" | "vercel" | ConnectionOnlyProvider;
export type Routing = "STATIC" | "SPA";
export const defaultProjectType = "静态站点";
export type Project = {
  id: string; name: string; slug: string; description?: string | null; routing: Routing; archivedAt?: string | null;
  projectType?: string; coverUrl?: string | null; unifiedPublicUrl?: string;
  createdAt?: string; updatedAt?: string; favorite?: boolean; favorites?: { id?: string }[]; tags?: string[]; categoryId?: string | null;
  targets?: ProjectReleaseTarget[];
};
export type Provider = { id: ProviderId; name: string; available: boolean; configurable?: boolean; capabilities?: Record<string, unknown> };
export type Account = {
  id: string; provider: ProviderId; name: string; accountId?: string; accountIdEditable?: boolean; region?: string; area?: string;
  credentialMask?: string; tokenMask?: string; maskedToken?: string; status?: string; connection?: string;
  credential?: { masked?: string }; enabled?: boolean; createdAt?: string;
  lastCheckedAt?: string; checkedAt?: string; sourceAccountId?: string | null; _count?: { targets: number };
};
export type Target = {
  id: string; accountId?: string; name?: string; provider?: ProviderId; url?: string | null;
  currentVersionId?: string | null; currentDeploymentId?: string | null; remoteProjectId?: string | null; remoteState?: string; status?: string;
};
export type Version = {
  id: string; number: number; message?: string | null; artifactId?: string; filename?: string;
  artifact?: { filename?: string; originalName?: string; size?: number; totalBytes?: number };
  size?: number; routing?: Routing; routingMode?: Routing; createdAt?: string; githubSourceKey?: string | null; canDownload?: boolean;
};
export type Deployment = {
  id: string; status: string; provider: ProviderId; projectId?: string; project?: { id: string; name: string };
  targetId?: string; target?: Target; versionId?: string; version?: Version;
  url?: string | null; createdAt?: string; updatedAt?: string; remoteDeploymentId?: string | null;
  remoteVersionId?: string | null; errorMessage?: string | null; errorCode?: string | null; mode?: string; actualMode?: string | null;
  previewUrl?: string | null; finishedAt?: string | null; verifiedAt?: string | null; batchId?: string;
};
export type Batch = { id: string; status: string; deployments: Deployment[] };
export type Domain = { id: string; hostname: string; status?: string; dnsStatus?: string; tlsStatus?: string; verifiedAt?: string | null; records?: { type: string; name: string; value: string }[] | null };
export type DeploymentLog = { id?: string | number; level?: string; stage?: string; message: string; createdAt?: string };
export type Stats = { projects?: number; online?: number; providers?: number; connectedAccounts?: number; deployments?: number; successRate?: number | null; storageBytes?: number };
export type Member = { id: string; email: string; name?: string; role: string };
export type ApiToken = { id: string; name: string; scopes: string[]; token?: string; prefix?: string; createdAt?: string; expiresAt?: string; revokedAt?: string | null };

export const providerNames: Record<ProviderId, string> = {
  "cloudflare-workers": "Cloudflare Workers",
  "cloudflare-pages": "Cloudflare Pages",
  "tencent-edgeone": "腾讯云 EdgeOne",
  vercel: "Vercel",
  netlify: "Netlify",
  "github-pages": "GitHub Pages",
  render: "Render",
  "firebase-hosting": "Firebase Hosting",
  "sftp-hosting": "SFTP",
  "custom-provider": "自定义服务商",
};

export const statusNames: Record<string, string> = {
  QUEUED: "排队中", PENDING: "待处理", VALIDATING: "校验中", PREPARING: "准备中", RUNNING: "发布中", DEPLOYING: "发布中", UPLOADING: "上传中",
  VERIFYING: "验证中", RECONCILING: "自动核对中", SUCCEEDED: "已成功", SUCCESS: "已成功", ACTIVE: "已启用", READY: "就绪",
  FAILED: "失败", ERROR: "异常", CANCELLED: "已取消", CANCELED: "已取消", UNKNOWN: "待对账",
  REMOTE_UNKNOWN: "待对账", UNCERTAIN: "待对账", PARTIAL_SUCCESS: "部分成功", PARTIALLY_SUCCEEDED: "部分成功",
  CONNECTED: "已连接", VALID: "有效", INVALID: "无效", UNTESTED: "待验证", DISCONNECTED: "未连接",
  VERIFIED: "已验证", UNVERIFIED: "待验证", REVOKED: "已撤销", ARCHIVED: "已归档", DRAFT: "草稿",
  CONFIGURED: "已配置", MISSING: "缺少记录", NOT_CONFIGURED: "未配置", NOT_TESTED: "待验证",
  ONLINE: "已上线", OFFLINE: "离线", DEPLOYED_UNVERIFIED: "已发布 · 待验证", NEEDS_RECONCILIATION: "待对账",
  OUTDATED: "待更新", DISABLED: "已禁用", DEPLOYED: "已发布", HTTPS_VERIFIED: "HTTPS 已验证"
};

export const terminal = (status: string) => /^(SUCCEEDED|SUCCESS|FAILED|ERROR|CANCELLED|CANCELED|UNKNOWN|REMOTE_UNKNOWN|UNCERTAIN|PARTIAL_SUCCESS|PARTIALLY_SUCCEEDED|DEPLOYED_UNVERIFIED|NEEDS_RECONCILIATION|HTTPS_VERIFIED)$/i.test(status);
export const deploymentActive = (value: Pick<Deployment, "status" | "finishedAt">) => !terminal(value.status) || (value.status === "UNKNOWN" && value.finishedAt === null);
export const deploymentStatus = (value: Deployment) => value.status === "UNKNOWN" && deploymentActive(value) ? "RECONCILING" : value.status;
export const succeeded = (status: string) => /^(SUCCEEDED|SUCCESS|HTTPS_VERIFIED)$/i.test(status);
export const canWrite = (workspace: Workspace) => /^(OWNER|ADMIN|DEVELOPER|EDITOR)$/i.test(workspace.role);
export const canAdmin = (workspace: Workspace) => /^(OWNER|ADMIN)$/i.test(workspace.role);

export const roleNames: Record<string, string> = { OWNER: "所有者", ADMIN: "管理员", EDITOR: "编辑者", MEMBER: "成员", DEVELOPER: "开发者", VIEWER: "只读成员" };
export function formatDate(value?: string) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "—" : new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" }).format(date);
}
export function formatBytes(bytes?: number) {
  if (bytes == null) return "—";
  if (bytes < 1024) return bytes + " B";
  const power = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), 4);
  return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 }).format(bytes / 1024 ** power) + " " + ["B", "KB", "MB", "GB", "TB"][power];
}
export function webUrl(value?: string | null) {
  try {
    const url = new URL(value ?? "");
    if (url.protocol === "https:" || url.protocol === "http:") return url.href;
  } catch {
    return null;
  }
  return null;
}
