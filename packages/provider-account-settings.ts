export const connectionOnlyProviders = ['netlify', 'github-pages', 'render', 'firebase-hosting', 'sftp-hosting', 'custom-provider'] as const;
export type ConnectionOnlyProvider = typeof connectionOnlyProviders[number];

export function isConnectionOnlyProvider(value: string): value is ConnectionOnlyProvider {
  return (connectionOnlyProviders as readonly string[]).includes(value);
}

export const accountFields = {
  netlify: { label: 'Netlify 项目 ID', placeholder: 'App ID / Project ID', tokenLabel: '个人访问令牌', help: '填入已建静态项目的 ID 和可读取该项目的个人访问令牌。' },
  'github-pages': { label: 'GitHub 仓库', placeholder: '组织或账号/仓库', tokenLabel: 'GitHub 访问令牌', help: '仓库需已开启 Pages。细粒度令牌需要该仓库的 Pages 读取权限。' },
  render: { label: 'Render 服务 ID', placeholder: 'srv-…', tokenLabel: 'Render API Key', help: '使用静态站点的服务 ID 和有权读取该服务的 API Key。' },
  'firebase-hosting': { label: 'Firebase 站点 ID', placeholder: '例如 my-site', tokenLabel: '服务账号 JSON', help: '粘贴具有 Firebase Hosting 查看权限的服务账号密钥 JSON。' },
  'sftp-hosting': { label: 'SFTP 地址', placeholder: 'sftp://deploy@host.example.com:22/www', tokenLabel: 'SSH 私钥', help: '使用专用部署账号的未加密私钥，并填写服务器的 SHA256 主机指纹。' },
  'custom-provider': { label: 'HTTPS 验证地址', placeholder: 'https://deploy.example.com/health', tokenLabel: 'Bearer Token', help: '填写支持 Bearer Token 的公网 HTTPS 验证接口。平台会发送 GET 检查连接。' },
} as const;
