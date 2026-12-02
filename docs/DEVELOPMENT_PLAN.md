# 五六零静态项目发布平台开发计划

> 后续实现按 Superpowers 执行计划逐项开发，先写验收测试，再实现并验证。

**目标** · 用户通过 Web、REST API、CLI 或 MCP 上传一次静态产物，部署到一个或多个第三方托管平台，管理每个平台的版本、域名与历史。

**架构** · pnpm Monorepo 内由 NestJS 业务 API 持久化发布意图，独立 Worker 消费 BullMQ 任务。Provider SDK 隔离服务商，Storage Adapter 分离本地和私有 R2 文件，网站直接从第三方托管服务提供访问。

**技术栈** · Node.js 24 LTS、pnpm Workspace、Next.js App Router、NestJS、PostgreSQL、Prisma、Redis、BullMQ、Wrangler、EdgeOne Makers SDK、Vitest、Playwright。

**设计** · [总体架构](ARCHITECTURE.md) · [数据库设计](DATABASE_DESIGN.md) · [Provider 能力](PROVIDER_CAPABILITIES.md)。

## 阶段与交付边界

| 阶段 | 交付范围 | 结束条件 |
| --- | --- | --- |
| 0 · 源码与设计 | 五个参考项目、许可证、SDK 类型、兼容性验证、总体架构、数据库模型和实现顺序 | 提交架构评审材料，获得任务书要求的架构评审结论 |
| 1 · Workers 闭环 | 登录、工作空间授权、账户连接、创建项目、HTML 版本、本地存储、任务、发布、真实 HTTPS、第二版、远程历史 | 同一新建测试 Worker 先后正确提供 V1 与 V2，保留各自版本、部署 ID 与探针证据 |
| 2 · 多云发布 | Pages 与 EdgeOne 适配器、账户同步、按能力导入、ZIP 与目录、发布批次、SSE、重试 | 同一版本在三个真实目标通过 HTTPS 验证，部分成功与失败目标重试测试通过 |
| 3 · 管理与生产存储 | R2、分类/标签/收藏/归档、版本下载/删除、原生或重发回滚、域名、DNS、迁移、团队及配额、推荐、完整 UI | 验证四类示例、跨工作空间权限、R2 原件恢复、迁移前后网站及授权后的域名切换 |
| 4 · 开发者生态 | 完善 REST/OpenAPI，Scope Token、560deploy CLI、MCP、Webhook、Codex 配置、外部接入手册 | CLI 与 MCP 分别经 `/api/v1` 跑通发布和状态读取，Codex 获得真实 URL |
| 5 · 生产发布 | Compose、Debian 13 非 Docker、Nginx/HTTPS、备份、日志、健康、容量、恢复和运营文档 | 两种安装路径验收，备份还原、重启对账、负载及安全回归完成 |

每阶段保留独立 Git 提交。发布结果记录测试环境、提供商、目标、远程 ID、HTTP 检查和测试时间。缺凭证的真实测试标记为待实测。所有服务商写操作使用经授权的测试账户和新目标，自定义测试域名另走授权流程。

## 默认运行环境

- Node.js `24.14.0` 和 pnpm `10.13.1` 为阶段 0 Windows 实测工具链。主要模块采用 TypeScript ESM 与明确的包导出。Next.js 按官方 App Router 构建配置。 [Node.js 发布计划](https://nodejs.org/en/about/previous-releases)
- PostgreSQL 选 17。Redis 选 7.2 或以上的受支持发布线，采用 AOF 与 `noeviction`。Windows 优先通过容器或 WSL 中的 Linux 服务运行，亦可接入独立测试服务。生产镜像和平台版本用阶段 1/5 测试结果锁定。 [Prisma 7 PostgreSQL 驱动](https://docs.prisma.io/docs/orm/v7/core-concepts/supported-databases/database-drivers) · [BullMQ 启动](https://docs.bullmq.io/quick-start) · [生产配置](https://docs.bullmq.io/guide/going-to-production)
- Wrangler 以 `4.170.0`、EdgeOne SDK 以 `0.3.1` 为当前验证对象。阶段 1 生成产品 `pnpm-lock.yaml`，用 `--frozen-lockfile` 复验 Windows/Linux。每个任务使用自身开始时的账户和产物快照，执行前检查账户当前有效状态。

## 阶段 0 验证结果

Windows 验证在相邻目录 `560-static-deploy-references/compatibility-spike/` 独立进行。下列版本是实验的实际解析版本，产品仓库的依赖将在阶段 1 验证后锁定。

| 验证 | 实测版本 | 结果 |
| --- | --- | --- |
| Next.js App Router | Next.js 16.4.6、React 19.3.1 | `next build` 通过，生成的首页包含预期 HTML |
| NestJS 与 SDK | NestJS 11.2.12、EdgeOne SDK 0.3.1 | 本地 HTTP 服务启动，SDK ESM 导入和 China/Global 客户端初始化通过。远程鉴权和双区部署待实测 |
| Prisma/PostgreSQL | Prisma 和 adapter-pg 7.10.1、PostgreSQL 17.10 | Schema validate、generate、临时数据库同步及生成客户端读写通过。Windows CLI 自动取得引擎等待超时，本次经官方二进制下载、SHA-256 校验后测试通过，干净 CI 安装需复验 |
| BullMQ | BullMQ 5.81.6、ioredis 5.11.1、本机 Redis 5.0.14.1 | 任务入队、Worker 执行、完成事件通过，BullMQ 提示 Redis 版本低于推荐值。正式 Redis 7.2+、重启恢复和并发待实测 |
| Wrangler | 4.170.0 | `deploy --dry-run --config wrangler.json --autoconfig=false --tag phase0-compatibility-check --strict` 通过，读取 1 个静态文件。实际 Workers 写入、版本对账和公共 HTTPS 待实测 |
| EdgeOne Makers Tools | 调研提交 `1297036` | 登录/工作空间契约 8 项通过。上游 `doctor` 报告 9 处二级引用、2 处超长文档。SDK 类型与运行环境单独核验 |

当前环境缺少可运行的 Docker/WSL Linux 测试环境。云端部署、R2 连通、域名和公共站点结果均待后续阶段使用专用账户验证。

## 阶段 1 实施顺序

第一阶段使用精简管理界面覆盖登录、账户、项目、上传、进度和真实访问地址。先验证发布链路，完整导航与仪表盘在阶段 3 落地。

### 1. 登录、账户与项目

- 文件范围 `apps/api/src/{auth,workspaces,projects,provider-accounts}/`、`packages/{database,security}/`、`apps/web/app/`，以及初始 Prisma migration、workspace/锁文件、本地基础服务配置和 `.env.example`。
- [ ] 编写集成测试覆盖登录、过期、会话撤销、跨工作空间不可访问、保存 Token 后仅返回掩码、Worker 可按密钥版本解密、无写权限用户被拒绝。执行 `pnpm test phase1-foundation` 验证初始失败。
- [ ] 实现 `POST /api/v1/auth/login`、`GET /api/v1/auth/session` 和会话撤销。提供 `GET/POST /api/v1/projects`、项目详情、`GET/POST /api/v1/provider-accounts` 及 `POST /api/v1/provider-accounts/:id/test`。定义 `CredentialCipher.seal/open` 和 `AccountConnectionResult`，结果含连接状态、检查时间及错误分类。
- [ ] 从空 PostgreSQL 应用迁移，运行 `pnpm test phase1-foundation`。连接测试对指定 Account ID 读取真实 Workers 资源，分开记录读取、写入及网络结论。

### 2. 单 HTML 上传与不可变版本

- 文件范围 `apps/api/src/{uploads,versions}/` 和 `packages/{storage,validation}/`。
- [ ] 先编写测试，校验原 HTML 字节保存、发布入口为 `index.html`、Manifest 哈希、大小超限、跨空间读取拒绝、完成及创建重放分别只生成一条 Artifact 和版本记录。执行 `pnpm test phase1-artifact` 验证初始失败。
- [ ] `POST /api/v1/uploads` 创建会话并返回受权的字节传输入口，本地使用 `PUT /api/v1/uploads/:id/content`。`POST /api/v1/uploads/:id/complete` 验证并生成 Artifact，`POST /api/v1/projects/:id/versions` 以 Artifact 创建版本。提供项目版本列表、版本详情和下载。Storage Adapter 流式读写，创建版本时锁定项目序号，`ManifestV1` 记录 `entrypoint`、`files[]`、`totalBytes` 和 `sha256`，版本行保存 `routingMode`。
- [ ] 运行 `pnpm test phase1-artifact`。验证挂起、过期和提交后重试分别得到一致的版本结果。

### 3. 异步发布与真实 Cloudflare 验证

- 文件范围 `apps/api/src/deployments/`、`apps/deployment-worker/src/`、`packages/provider-sdk/src/`、`packages/providers/cloudflare-workers/src/`、`examples/single-html/`、`tests/`。
- [ ] 用测试先验证同键同请求与异请求、Redis 延迟、任务恢复、远程超时状态未知且不重复提交、不同 Worker 并发同目标、版本 ID 与部署 ID 分别记录、日志脱敏、站点不可访问保留验证状态。执行 `pnpm test phase1-deployment` 验证初始失败。
- [ ] 实现 `GET/POST /api/v1/projects/:id/targets`，选择经授权的账户后创建本地目标。`POST /api/v1/projects/:id/deployments` 接收版本与目标 ID。`GET /api/v1/deployments` 和任务详情、日志及历史支持界面查询。协议 `HostingProvider.deploy(input): Promise<RemoteRelease>` 传受控资产与上下文，返回可验证的 Provider、远程项目、远程版本或部署引用、状态、URL。通过数据库待入队事件、BullMQ、Worker 执行租约与对账实现持久运行。
- [ ] Wrangler 通过进程隔离部署样例，记录结构化输出并通过 REST 关联远程版本和部署。在测试账户发布 V1、V2，核对 HTTPS 和页面标记已切换，部署历史保留两条。运行 `pnpm test phase1-deployment` 与 Playwright 登录到发布浏览器流程。

### 4. 阶段 1 交付检查

- [ ] 执行 `pnpm lint`、`pnpm typecheck`、`pnpm test` 和 `pnpm build`。在 Windows 和 Linux 执行生产构建或等价 CI 验证。
- [ ] 核验本地与远程 ID/URL、两版访问证据、错误回传与文档中的实际验证范围，提交阶段 1。

## 阶段 2 至 5 的任务与验收

- **阶段 2** · 落实 Worker 构建和测试中统一的 Provider 能力接口。Cloudflare Pages 用固定 Wrangler 部署，REST 管理项目、环境和历史。EdgeOne 用官方 SDK、按上传项目筛选、异步 ID 对账。ZIP 与目录走统一 Manifest。并行批次、SSE 游标重放、单平台重试由数据库和队列协作。验收 A、B、E、H 的对应子项。
- **阶段 3** · 私有 R2 与本地存储契约一致。项目完整 CRUD，版本下载和回滚，用户权限及配额快照。域名、DNS、证书和迁移独立授权。实现项目列表、发布向导、详情 Tabs、日志、账户、团队、系统区与响应式深色模式。验收 A–I，其中测试 C 实际 WebGL/资源加载，测试 D 检查 SPA 路由深链与刷新。
- **阶段 4** · 建立 `packages/api-client`，封装会话或 Scope Token 的 REST 交互。CLI 支持 `login`、`projects list`、`init`、`deploy`、`status`、`logs`、`rollback`，含 JSON 输出与退出码。MCP 暴露任务书指定工具和 JSON Schema，本地上传只读取授权目录并验证真实路径。实现签名 Webhook 并提供 Codex 与 REST 接入示例。验收 G、I、J 的对应子项。
- **阶段 5** · 构建独立运行镜像与系统服务，启动依赖、迁移、健康探针和滚动重启。演练 PostgreSQL、R2、加密密钥恢复，校验 Redis 重启补投与 Worker 续跑。验证 Debian 13、HTTPS、限速、日志轮换、恶意内容处理和数据恢复。形成 A–J 最终验收表。

## 阶段 0 评审核对

1. 确认阶段 1 方案采用锁定 Wrangler 加 Cloudflare REST 核验，并优先使用新建的 `workers.dev` 测试目标。
2. 确认工作空间/Provider 账户隔离、部署记录与实际流量版本的关系、R2 存储及任务恢复模型。
3. 验收只需阶段 1 的 Workers 测试账号。Cloudflare Pages、EdgeOne 账号和专用测试域名随后按阶段准备。通过客户端安全登录后的托管账户表单配置凭证，CI 使用机密管理。任务记录和文档只保存脱敏证据。
