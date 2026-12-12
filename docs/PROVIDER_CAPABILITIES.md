# Provider 能力矩阵

2026-12-02 · 基于官方文档和 SDK 类型。表中能力均为实现范围与条件，实际账户能力须通过发布或读取验证。运行时能力同时取决于适配器接入状态、账户权限、项目来源、区域和套餐。

| 能力 | Cloudflare Workers | Cloudflare Pages | 腾讯 EdgeOne Makers |
| --- | --- | --- | --- |
| Provider ID | `cloudflare-workers` | `cloudflare-pages` | `tencent-edgeone` |
| 实现优先级 | 阶段 1 生产发布和历史，阶段 3 域名/回滚 | 阶段 2 发布和历史，阶段 3 域名/回滚 | 阶段 2 发布和历史，阶段 3 域名/重发回滚 |
| 凭证 | Account ID、Workers 作用域 Token，可选 Zone/DNS 授权 | Account ID、Pages 作用域 Token，可选 Zone/DNS 授权 | API Token、`china` 或 `global`，项目另配置加速区域 |
| 连接验证 | 对指定 Account ID 读取 Workers 资源 | 按账户读取 Pages 项目 | `projects.list`，区分鉴权、限流和网络异常 |
| 导入与创建 | 读取 Worker，确认适合静态接管，首次资产发布可创建 | Pages API 建 Direct Upload 项目，识别 Git 项目 | `projects.create` 返回 ID，列表按 `provider: 'Upload'` 过滤以判定可部署目标 |
| 纯静态发布 | Wrangler Static Assets，禁止用户脚本 | Wrangler Pages Direct Upload，清理 Functions 与动态配置 | `deployments.deploy` 上传规范化产物 ZIP，明确 `Production`/`Preview` 环境 |
| 正式访问 | 已启用的 `workers.dev` 或已验证自定义域名 | 项目 API 的 `subdomain` 或已验证自定义域名 | 已验证自定义域名，或在账户和访问地允许范围内使用预设域名 |
| 预览发布 | 独立 Previews 流程评估后开放。版本 URL 与预览环境分别建模 | 预览分支及独立部署 URL，受访问策略和历史保留约束 | 预览要求先有生产部署，部分预设链接有时效和地域限制 |
| 部署查询 | Workers REST 区分版本与流量部署 | Pages API 查询阶段、URL、环境和历史 | `deployments.get/list/wait`，逐个归一化服务商状态 |
| 日志 | Wrangler 脱敏后结构化进度 | Wrangler 脱敏进度与可读取的部署阶段 | `deployments.getLog` 返回日志 URL，按需服务端受限读取并脱敏 |
| 原生回滚 | 有条件，历史版本仍可用，回滚生成新部署 | 有条件，成功且仍保留的生产部署 | 接入的 SDK 未提供，基于本地历史版本重发 |
| 自定义域名 | Workers Domains API，账户 Zone、权限与现有记录检查 | Pages Domains API，DNS 与证书单独检查 | `domains.create/list/delete/verifyOwnership`，区域、审核、备案和证书条件 |
| 远程项目删除 | 支持，有专用权限和确认 | 支持，有专用权限和确认 | `projects.delete`，有专用权限和确认 |
| 配额 | 读取实际可见项目数。流量和其他指标逐项标来源 | 项目数可从列表统计。常规建站配额和计费按当前规则 | 列表 total 只代表调用者可见项目。SDK 无统一账户配额或流量接口 |
| 取消 | 只取消确定尚未发出远程写入的本地任务。官方远程取消能力单独验证 | 同左 | 同左 |

## Cloudflare 实现约束

- Workers 阶段 1 使用 Wrangler 官方结构化输出与 REST 历史对账，获取真实发布结果。SPA 使用 `assets.not_found_handling=single-page-application`，多页面按需求使用 `404-page` 和默认 HTML 路由处理。导入的动态 Worker 或由其他系统管理的 Worker 禁止被静态部署覆盖。 [Workers 静态直接上传](https://developers.cloudflare.com/workers/static-assets/direct-upload/) · [SPA](https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/) · [自定义 404](https://developers.cloudflare.com/workers/static-assets/routing/static-site-generation/) · [版本与部署](https://developers.cloudflare.com/workers/versions-and-deployments/) · [回滚](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)
- Pages 以远程返回的来源、项目 ID、生产分支及子域名为准。第一版对 Git 集成项目只读导入。Direct Upload 项目与 Git 项目按能力分别展示。Pages 的 SPA 回退与顶层 `404.html` 有冲突，依据路由模式和发布前校验显示实际行为。多页面模式在目标暂存目录补充默认 404 文件时保留原始版本不变。 [Pages REST API](https://developers.cloudflare.com/api/resources/pages/) · [Direct Upload](https://developers.cloudflare.com/pages/get-started/direct-upload/) · [CI 发布](https://developers.cloudflare.com/pages/how-to/use-direct-upload-with-continuous-integration/) · [路由](https://developers.cloudflare.com/pages/configuration/serving-pages/) · [回滚](https://developers.cloudflare.com/pages/configuration/rollbacks/) · [自定义域名](https://developers.cloudflare.com/pages/configuration/custom-domains/)

## 适配器契约

- `HostingProvider` 提供账户测试、账户信息和配额、远程项目查询/创建/删除、发布及部署查询。原生回滚、绑定/解绑/验证域名和远程取消使用能力控制的可选方法。
- 每个适配器声明运行时可用的能力。API 将其与用户权限、远程项目来源和账户条件合并。相关动作必须在服务端重新鉴权。Web、CLI 与 MCP 读取同一能力映射。
- 发布输入包含内部部署 ID、关联标记、远程项目引用、已校验静态产物、路由和环境。返回值分开建模发布状态、远程部署/版本 ID、可访问地址类别、到期信息和安全错误码。统一错误分类包括权限不足、限流、输入拒绝、远程不存在、临时网络错误和已发起但结果未知。

## Vercel 实现约束

- 在托管账户中保存团队级 Access Token 和 `team_` 开头的 Vercel Team ID。发布服务使用受控的 Build Output v3 配置和已校验的静态文件，通过 API 上传产物并创建部署。上传的 HTML、CSS 和浏览器脚本以静态文件提供访问。 [Vercel REST API](https://vercel.com/docs/rest-api) · [Build Output 静态文件](https://vercel.com/docs/build-output-api/primitives#static-files)
- 新目标使用平台创建的静态项目。支持生产、预览、历史和通过重发历史静态版本回滚。生产发布核对实际绑定到部署的 `vercel.app` 地址，再验证 HTTPS 入口内容。访问保护照团队设置生效。 [部署保护](https://vercel.com/docs/deployment-protection)
- 自定义域名使用 Vercel 返回的推荐 A、CNAME 和验证 TXT 记录。域名绑定及 DNS 自动配置按工作空间授权。 [自定义域名](https://vercel.com/docs/domains/set-up-custom-domain)

## EdgeOne 实现约束

- `Makers({ token, region, timeout, retries })` 接受中国站或国际站 Token。加速区域是独立的 `ProjectArea`，取值 `mainland`、`overseas` 或 `global`。SDK `MakersOptions` 不含 `workspaceId`，工作空间字段先作为元数据保留。两个站点的 Token 和 workspace 作用范围均需实测。 [SDK 概览](https://pages.edgeone.ai/document/sdk-overview) · [项目操作](https://pages.edgeone.ai/zh/document/sdk-project-operations)
- `Project` 的类型不返回来源。对现有资源导入，使用 `projects.list({ projectIds, provider: 'Upload' })` 确认类型。`deployments.deploy({ projectId, artifact: { archive }, env, wait: false })` 先记录真实部署 ID，再由 Worker 查询。`get` 返回状态，`wait` 可在终态补充可访问地址。SDK 不承诺一个物理部署请求可任意重放，远程写入超时或 429 时按操作阶段决定是否对账。
- `previewUrl` 的字段名不能用来区分生产和预览。实际 SDK 在 `wait` 中按项目配置返回已通过的自定义域名或预设地址，部分预设地址附临时签名。控制台按 `env` 和返回值区分永久、区域受限、临时或未知。临时签名与日志链接禁止写入日志和公开列表，只向有权限的用户按需提供或刷新。默认域名 401、链接过期和远程保留限制分别处理。 [部署管理 SDK](https://pages.edgeone.ai/zh/document/sdk-deployment) · [域名和访问错误](https://pages.edgeone.ai/document/error-codes) · [部署历史与失效](https://pages.edgeone.ai/document/deployment-overview)
- 在中国大陆或包含中国大陆的加速区域，域名备案按官方规则验证。SSL、CNAME 状态接口另有 `zoneId` 等前置条件，条件未满足时返回不可检测。生产长期地址使用经用户确认和验证的测试域名验收。 [EdgeOne 自定义域名](https://pages.edgeone.ai/document/custom-domain)

## 配额与预留

- 指标来源为服务商 API、管理员配置、平台统计或未知。限制政策按时点和套餐更新，不能把官方文档中的套餐总上限当成某个账户当前可用余额。共享账户的商业适用范围以生效条款及账户授权为准。 [Workers 限制](https://developers.cloudflare.com/workers/platform/limits/) · [Pages 限制](https://developers.cloudflare.com/pages/platform/limits/)
- 概览按账户显示本工作空间已发布的不同项目数，以及托管 API 在当前凭证下可见的不同远程项目数。共享账户只显示本工作空间的发布数。管理员打开概览时刷新缺失或超过 15 分钟的数据，也可单独刷新账户。
- 当前支持 Cloudflare Pages 公布的 100 个项目默认上限，以及按 Vercel 团队套餐读取结果匹配官方参考上限。账户实际配额和管理员配置均可覆盖套餐参考。有配额来源和托管方可见项目数时，剩余名额按同口径计算。 [Vercel 团队 API](https://vercel.com/docs/rest-api/teams/get-a-team) · [Vercel 套餐限制](https://vercel.com/docs/limits)
- 管理员可登记月流量、构建次数、日请求数、存储和 API 调用量，记录实际观测时间，并配置商用许可及月费用估计。登记数据标为管理员来源。发布向导可按已保存版本的解包体积、文件数、历史成功率、账户余额、地域偏好和预算推荐账户。
- Netlify、GitHub Pages、Render、Firebase Hosting、SFTP 和自定义服务商支持托管账户的配置、凭证轮换和连接验证。发布目标、远程项目导入与远程用量仍以运行时能力矩阵为准。
- Firebase Hosting 使用服务账号 JSON 申请只读访问令牌。SFTP 使用公网地址、部署私钥和 SHA256 主机指纹验证远程目录。自定义服务商使用带 Bearer Token 的公网 HTTPS GET 验证接口。
- Mock Provider 仅在开发与测试配置启用，标识为模拟，发布结果与正式环境隔离。
