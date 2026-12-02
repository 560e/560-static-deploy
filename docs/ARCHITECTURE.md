# 五六零静态项目发布平台架构

2026-12-02 · 阶段 0 评审稿

## 服务边界

| 模块 | 职责 |
| --- | --- |
| `apps/web` | Next.js App Router 管理端。Tailwind、shadcn/ui、Lucide、TanStack Query、React Hook Form、Zod、Recharts。通过同源 `/api/v1` 访问业务服务 |
| `apps/api` | NestJS REST API、OpenAPI、认证授权、项目、版本、托管账户、配额和域名。事务内写入发布任务和待入队事件 |
| `apps/deployment-worker` | 独立消费 BullMQ，下载并校验产物、调用 Provider、持久化远程身份和日志、验证站点 |
| `packages/provider-sdk` 和 `packages/providers/*` | 共享类型、能力注册表和模块化适配器。Provider 不依赖 Web、API、Prisma 或 BullMQ |
| `packages/storage` | 提供本地文件和 S3/R2 Adapter，并用契约测试保持一致 |
| `apps/cli`、`apps/mcp` 与 `packages/api-client` | CLI 和 MCP 通过相同的版本化 API 与 Scope 完成上传、查询和发布 |

~~~mermaid
flowchart LR
  C["Web / CLI / MCP"] --> A["NestJS API"]
  A --> P["PostgreSQL"]
  A --> S["私有存储"]
  P --> O["待入队事件转发器"]
  O --> Q["Redis / BullMQ"]
  Q --> W["Deployment Worker"]
  W --> P
  W --> S
  W --> R["Cloudflare Workers / Pages / EdgeOne"]
  U["网站访客"] --> R
~~~

生产由 Nginx 将同源 `/api/v1` 和管理界面分流。SSE 路由关闭缓冲。已发布网站直接由目标平台提供访问。Windows/Linux 开发使用同一套 pnpm 脚本。Docker Compose 运行 Web、API、Worker、PostgreSQL、Redis，非 Docker 模式在 Debian 13 以独立服务运行。

## 阶段 1 的发布路径

采用固定 Wrangler 发布纯静态资源，另用 Cloudflare REST 获取账户权限、读取脚本与版本、核对部署记录。Wrangler 封装 Cloudflare 上传协议，阶段 1 可集中验证持久化、恢复、真实 URL 与权限。完全使用 REST 的方案可单独持久化每一步上传句柄，代价是维护 manifest 哈希、分批上传、临时 Token 与版本部署协议，保留为后续适配器内部选项。 [Workers Direct Upload](https://developers.cloudflare.com/workers/static-assets/direct-upload/) · [Wrangler 结构化输出](https://developers.cloudflare.com/workers/wrangler/system-environment-variables/)

- 连接测试针对选择的 Account ID 读取 Workers 资源，返回失效、权限不足或网络异常。读权限验证成功与首次写入成功分别记录。首次验收使用已开通 `workers.dev` 的测试账户和新建目标。首次发布前确认候选目标在远程不存在，后续发布前核对账户、既有 Worker 的远程身份和当前版本。远程未知或已有其他所有者时停止写入。
- Worker 生成专属临时目录。已校验站点放在 `public/`，生成的 `wrangler.json` 放在目录外层。配置只提供服务端生成的 Worker 名、固定 `compatibility_date`、静态目录和路由行为，使用显式 `--config`、`--autoconfig=false` 和 `--strict`。不提供脚本入口、动态绑定、触发器或用户配置。
- 通过 Node 启动本机锁定的 Wrangler JS 入口，采用参数数组和 `shell: false`，只传运行所需系统环境及本任务 Cloudflare 凭证。按任务隔离配置、工作目录、日志、缓存与账户上下文。限制运行时长、输出、临时存储和并发。
- 每次发布先持久化唯一关联标记，用 `--tag` 将标记附加到 Worker 版本。结构化输出提供实际 Worker 名、版本 ID 和发布目标。API 通过版本 ID 或远程版本注释中的关联标记查找版本，再核对该版本对应的部署 ID 与流量。两个远程 ID 分开存储。 [Wrangler deploy 参数](https://developers.cloudflare.com/workers/wrangler/commands/workers/) · [Workers 版本查询](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/versions/)
- 探针以标明平台身份的 User-Agent 访问服务商返回、经账户子域名校验的 HTTPS 地址。首阶段可用站点根路径的预期内容或哈希验证页面版本。验收样例用唯一标记校验 HTML，并用浏览器验证脚本执行。服务商状态、远程版本和访问探针写入发布记录，再事务更新目标当前版本。 [workers.dev 路由](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)

## API、工作空间与凭证

- 所有业务 API 使用 `/api/v1` 和 OpenAPI。DTO 在请求边界校验，错误输出 `{ code, message, requestId }`，分页统一游标格式，创建发布使用 `Idempotency-Key`。会话和 API Token 进入同一授权层。
- Web 以不透明会话 Cookie 登录，生产设置 HttpOnly、Secure、SameSite、过期和撤销。写请求检查 Origin 与 CSRF。独立账号预置首个管理员，密码使用 Argon2id。管理员、开发者、成员和只读权限由显式动作授权。机器 Token 的 Scope 与工作空间成员权限取交集，独立存储散列和到期时间。
- Provider Token 使用版本化 AES-256-GCM 密钥和随机 nonce，绑定记录 ID、Provider 与所属账户到 AAD。密钥位于环境机密或服务机密文件，数据库保存密文、nonce、认证标签、密钥版本和掩码。轮换采用新写入用新密钥、后台按版本重加密。
- 共享账户由超级管理员授权给指定工作空间，默认关闭。每次查询和任务执行验证工作空间、项目和账户授权。第三方权限、UI 显示的能力和本地角色均由服务端判断。OAuth/OIDC/SSO 接入复用同一用户与工作空间模型。
- 审计记录操作者、目标、追踪 ID 和结果。限制登录、API 与发布调用频率。远程删除、自定义域名切换、DNS 修改均需独立授权和确认。

## 上传与不可变版本

1. 申请上传会话，预留应用配额；本地直接流式上传，生产 R2 可使用短时预签名 PUT。原始文件进入私有暂存区。
2. 完成上传时将大小与 SHA-256 核验过的字节写入服务端独占的最终键。客户端可写的暂存键不作为最终文件引用。单个 HTML 原样保存，发布副本命名为 `index.html`。目录、ZIP 用受限的流式遍历，校验文件、根目录、入口、文件数量、单文件和总展开大小。
3. 统一规范化 POSIX 路径，拒绝不安全路径、链接、Windows 保留名、大小写/Unicode 冲突、敏感文件和危险服务端配置。仅接受静态浏览器资产。多个候选入口返回列表供用户明确选择。
4. 保存原文件、规范化发布文件及稳定排序的 Manifest，记录媒体类型、大小、逐文件 SHA-256、总哈希和入口。重复完成操作返回同一个 Artifact。单独通过版本接口把该 Artifact 绑定到项目并保存路由快照。对象验证未完成时禁止创建版本。
5. Storage Adapter 接受受控对象键，提供流式 `put/get/head/delete`。S3 实现生产可用的预签名操作，文件系统实现通过 API 签名下载。设暂存过期和孤儿对象清理，删除时检查版本引用并异步清理。 [R2 预签名 URL](https://developers.cloudflare.com/r2/api/s3/presigned-urls/)

验证后的原始文件保存在私有存储。下载响应使用附件和短效授权。若引入管理端嵌入预览，使用隔离域与受限 iframe，用户 HTML 不与管理后台共享来源、Cookie 或存储。

## 发布编排和恢复

1. 事务写入发布批次、每个目标的部署和待入队事件，同时记录请求指纹。相同幂等键与指纹返回已有批次，同键不同请求返回 409。
2. 待入队事件转发器可重跑。BullMQ 使用部署和调度代数确定任务 ID。PostgreSQL 持久化进度和恢复阶段，Redis 队列只保存 ID。定时从数据库检查漏投和过期租约。
3. 每个目标只执行一个待确认生产操作。数据库原子取得执行租约及递增 fencing 值，临界写校验该值。Worker 重启或租约丢失时转入恢复查询，先确认远程是否产生副作用，再安排后续写入。明确的前置失败按指数退避和服务商限流等待重试。
4. 在外部写操作前持久化远程项目身份、部署输入指纹、调用开始时间及现有远程版本基线。取得远程 ID 后立即保存。超时或回复丢失进入 `UNKNOWN` 并按已知 ID 或供应商可验证的关联标识对账。若只能看到候选记录，保留未知并支持人工检查，禁止静默重复发布或仅凭时间推定成功。
5. 状态依次为 `QUEUED`、`VALIDATING`、`PREPARING`、`UPLOADING`、`DEPLOYING`、`VERIFYING`，终态含 `SUCCESS`、`FAILED`、`CANCELED`，`UNKNOWN` 表示结果待对账。批次聚合为 `PENDING`、`RUNNING`、`SUCCESS`、`PARTIAL_SUCCESS` 或 `FAILED`。部分失败保留成功目标，只重试有明确结论的失败目标。
6. 日志脱敏后入库，按部署内递增序列提供 SSE `Last-Event-ID` 重放与心跳。定时检查会话有效期和工作空间访问。远程历史按 Provider 能力同步，可对比产物版本与实时远程状态。 [BullMQ 生产配置](https://docs.bullmq.io/guide/going-to-production)

## 域名、配额和迁移

- 托管平台绑定、DNS 解析、域名审核与证书状态各自记录。DNS 自动管理单独授权，并只更新有本地所有权记录且远程标识匹配的记录。
- 远程 URL 探针只允许经过适配器验证的 HTTPS 地址。自定义域名访问需要归属验证，通过专用出口拒绝私网、回环和链路本地地址，约束重定向及 DNS 解析与实际连接的地址。
- 配额以带来源和时间戳的快照存储。未知仍为未知，可使用带来源的管理员限制执行保守预检，只在同口径已知数值下计算剩余。手动选择、自动推荐和多平台发布共用预检。推荐按账户授权、区域、文件数/大小、已知余额、服务能力、历史成功率、商业使用范围和成本预算排序，默认免费优先。费用未知或可能额外计费时要求明确授权。
- 迁移从同一不可变版本部署新目标并验证。域名切换另行确认。回滚创建独立操作，优先使用可用的原生能力，远程历史过期或能力缺失时从存储重新发布。
- 上线前验证备份恢复、Token 脱敏、限速、故障重启、用户工作空间隔离及举报下架流程。
