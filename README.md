<div align="center">

**五六零人工智能 · 560 AI**

# 五六零静态项目发布平台

**560 Static Deploy**

面向开发与运维团队的自托管静态发布平台。<br>
上传一次构建产物，在同一个管理台完成多平台发布、HTTPS 验证和历史版本恢复。

[![Next.js 管理台](https://img.shields.io/badge/Web-Next.js-4338ca?style=flat-square&logo=nextdotjs&logoColor=white)](docs/ARCHITECTURE.md)
[![NestJS API](https://img.shields.io/badge/API-NestJS-4338ca?style=flat-square&logo=nestjs&logoColor=white)](docs/DEVELOPERS.md)
[![PostgreSQL 数据库](https://img.shields.io/badge/Data-PostgreSQL-4338ca?style=flat-square&logo=postgresql&logoColor=white)](docs/DATABASE_DESIGN.md)
[![Docker Compose 部署](https://img.shields.io/badge/Deploy-Docker%20Compose-4338ca?style=flat-square&logo=docker&logoColor=white)](docs/OPERATIONS.md#docker-compose)
[![MIT 开源许可](https://img.shields.io/badge/License-MIT-4338ca?style=flat-square)](LICENSE)

[支持的托管平台](#支持的托管平台) · [首次发布](#首次发布) · [技术架构](#技术架构) · [本地运行](#本地运行) · [生产部署](#生产部署) · [版本更新记录](CHANGELOG.md)

</div>

![管理台概览，上方显示发布统计，下方并排显示近期发布和托管账户用量](docs/screenshots/overview.png)

<details>
<summary>查看项目卡片、托管平台状态和发布链接</summary>

![项目管理台的四列紧凑卡片，显示项目缩略图、上线状态、各托管平台的发布结果和访问链接](docs/screenshots/projects.png)

</details>

## 项目简介

五六零静态项目发布平台由**五六零人工智能科技（北海）有限公司**开发。它接收可直接托管的 HTML、ZIP 或前端构建目录，将文件和入口配置保存为不可变版本。团队可以用同一版本先做预览，再发布到一个或多个正式目标；更换托管平台时也能直接复用原产物。

| 使用场景 | 发布方式 |
| --- | --- |
| **静态专题、活动页和单页应用** | 上传 HTML 或构建产物，为项目选择静态路由或 SPA 路由。 |
| **VitePress 和 VuePress 文档站** | 使用项目预设，让 GitHub Actions 构建并写入产物分支，平台同步版本后发布。 |
| **多个项目共用一个发布域名** | 发布时自动分配项目路径，通过 `demo.example.com/<项目路径>/` 对外访问。路径可修改，并可保留旧路径跳转。 |
| **静态前端连接云端 API** | 关联腾讯云 CloudBase 的公网 HTTPS API，分别保存和测试预览、正式环境的地址。 |

## 支持的托管平台

当前提供 **4 个正式发布适配器**。下表描述本项目已经接入的能力。

| 托管平台 | 正式发布 | 预览发布 | 历史版本恢复 | 自定义域名 |
| --- | --- | --- | --- | --- |
| **Cloudflare Workers** | Wrangler Static Assets | 暂未接入 | 原生版本回滚 | 支持同一账户下的 Cloudflare 区域 |
| **Cloudflare Pages** | Pages Direct Upload | 独立预览部署 | 原生回滚至仍保留的正式部署 | 支持绑定，外部 DNS 自动配置适用于子域名 |
| **Vercel** | Build Output API v3 静态部署 | 支持 | 重发历史静态版本 | 支持根域名和子域名 |
| **腾讯云 EdgeOne Pages** | Makers SDK 静态 ZIP 上传，支持中国站和国际站配置 | 先完成正式发布 | 重发历史静态版本 | 支持绑定与验证，受站点及加速区域要求约束 |

实际可用能力受账户权限、项目来源、区域和套餐限制。EdgeOne 部分预设地址带临时签名，长期访问可绑定自定义域名。[账号配置与能力矩阵](docs/PROVIDER_CAPABILITIES.md) · [真实发布验收](docs/ACCEPTANCE.md)

### 配套集成

- **DNS** · Cloudflare DNS、阿里云云解析 DNS。为获授权的区域配置域名记录。
- **GitHub** · 读取静态产物和 GitHub Actions 构建结果，支持同步与私有仓库存档。可读取 `gh-pages` 分支作为发布来源。
- **腾讯云 CloudBase** · 关联外部后端，独立配置和验证预览、正式环境的 HTTPS API 地址。

## 发布运营与团队管理

| 能力 | 说明 |
| --- | --- |
| **发布记录** | 按项目查看每次发布状态、远程部署 ID、访问地址和日志。多目标发布分别显示成功或失败的结果。 |
| **账户用量与配额** | 按账户查看平台内已发布项目数、托管方返回的可见项目数，以及上限已知时的剩余名额。 |
| **团队与审计** | 支持工作空间角色、操作审计和五六零 SSO 微信扫码登录。凭证和发布权限按工作空间管理。 |

## 首次发布

1. **连接托管账户。** 在「托管账户」选择服务商，保存凭证并测试连接。发布能力还取决于托管项目来源和凭证权限。
2. **保存项目版本。** 新建项目，上传单个 HTML 或包含 `index.html` 的 ZIP。ZIP 包含多层目录时，选择实际发布根目录。平台校验文件并记录哈希，再保存静态产物和路由配置。
3. **选择发布目标。** 选择托管账户和发布环境，再提交已保存的版本。一个版本可以部署到多个目标，每个目标都有独立的任务和发布记录。
4. **核对发布结果。** 在发布详情查看实时日志、远程部署 ID 和 HTTPS 校验结果。网络中断导致远程结果不明确时，后台会自动查询服务商状态。
5. **设置正式访问地址。** 可使用托管平台地址、已完成 DNS 和 HTTPS 验证的自定义域名，或平台生成的统一访问地址。使用路径前缀时，文档站和 SPA 的构建基路径需与访问地址一致。[统一发布地址配置](docs/OPERATIONS.md#统一发布地址)

**回滚与迁移。** 发布异常时，可选择已保存的历史版本恢复。更换托管商时，先把原版本发布到新目标并验证 HTTPS，再切换域名。更换本平台服务器时，先导入加密的托管账户备份，再导入项目备份，以恢复账户对应关系、远程资源 ID 和访问地址。[工作空间迁移](docs/OPERATIONS.md#工作空间迁移)

## 技术架构

```mermaid
flowchart LR
    client["Next.js 管理台 / CLI / MCP"] --> api["NestJS API"]
    api --> db["PostgreSQL"]
    api --> storage["私有产物存储"]
    db -->|事务事件| queue["Redis / BullMQ"]
    queue --> worker["发布 Worker"]
    storage --> worker
    worker -->|发布与核验| provider["托管平台"]
    worker -->|记录状态与日志| db
```

| 模块 | 职责 |
| --- | --- |
| **Web · Next.js** | 提供项目、版本、托管账户和发布记录管理，订阅 SSE 实时日志。 |
| **API · NestJS / PostgreSQL** | 处理认证、工作空间授权、版本元数据、托管凭证和发布调度。发布任务与待入队事件在同一事务内保存。 |
| **发布 Worker · Redis / BullMQ** | 异步执行发布任务，通过各服务商适配器提交产物、核对远程结果并验证 HTTPS。进度和远程部署记录写回 PostgreSQL。 |
| **产物存储 · 本地卷 / S3 兼容存储** | 保存原始上传、发布文件与文件清单，可接入 Cloudflare R2。统一发布地址从存储读取已验证的正式版本。 |

**安全边界。** 项目、账户和任务按工作空间授权。服务商凭证采用 AES-256-GCM 加密，日志脱敏后持久化。上传内容按静态数据处理，VitePress、VuePress 等项目的构建在 GitHub Actions 等受控环境中完成。[总体架构](docs/ARCHITECTURE.md) · [数据库设计](docs/DATABASE_DESIGN.md)

## 开发者接入

管理台、REST API、CLI 和 MCP 复用同一套发布接口。自动化客户端使用通过控制台签发的工作空间令牌，按 Scope 授权。REST 发布请求支持幂等键，重复提交时可沿用原请求的键。

| 接入方式 | 适用场景 |
| --- | --- |
| **REST API / OpenAPI** | 集成内部系统，上传产物、提交发布并查询任务结果。 |
| **CLI / GitHub Actions** | 将本地或 CI 的 `dist` 目录直接提交发布，支持等待结果和 JSON 输出。 |
| **MCP** | 在支持 MCP 的开发工具中查询项目、上传指定目录下的产物、发布或回滚版本。 |
| **Webhook** | 订阅 `deployment.success`，通过带 HMAC 签名的事件联动业务系统。 |

[接口、CLI 与 MCP 配置](docs/DEVELOPERS.md) · [GitHub Actions 发布样例](.github/workflows/publish-example.yml)

## 本地运行

需要 **Node.js 24.14.0**、**pnpm 10.13.1**、**PostgreSQL 17** 和 **Redis 7.2+**。将 [`.env.example`](.env.example) 复制为 `.env`，配置 `DATABASE_URL`、`REDIS_URL`、`BOOTSTRAP_EMAIL` 和 `BOOTSTRAP_PASSWORD`。`APP_KEY` 使用随机生成的 32 字节密钥并以 Base64 保存，`PUBLIC_ORIGIN` 与浏览器访问的地址一致。

```bash
pnpm install --frozen-lockfile
pnpm db:generate
pnpm db:deploy
```

分别在三个终端运行 `pnpm api`、`pnpm worker`、`pnpm web`，然后[打开本地管理台](http://localhost:3000)。第一次发布可使用仓库中的[单文件 HTML 样例](examples/single-html/v1.html)。

提交前可运行 `pnpm lint`、`pnpm typecheck`、`pnpm test` 和 `pnpm build`。需要真实 PostgreSQL、Redis 或第三方凭证的用例按[验收清单](docs/ACCEPTANCE.md)配置独立环境。

## 生产部署

支持 **Docker Compose** 和 **Debian 13 独立服务**两种部署方式。生产环境由 Nginx 提供 HTTPS 入口，Web 和 API 的本地端口保留在内网或回环地址。

Linux 服务器安装 Docker Engine、Docker Compose、curl 和 OpenSSL 后，在解压后的项目目录运行一键脚本。

```bash
sudo bash deploy.sh
```

首次运行时输入控制台 HTTPS 地址和管理员邮箱。脚本在 `/etc/560deploy/compose.env` 保存初始配置，随后构建镜像、执行数据库迁移并检查服务状态。升级时沿用原配置文件及 Compose 项目名。[一键部署和升级参数](docs/OPERATIONS.md#一键部署)

上线验收覆盖服务健康、真实发布和域名访问。

1. 确认数据库迁移完成，`/api/v1/system/health` 返回数据库、Redis 和 Worker 均可用。
2. 通过正式 HTTPS 域名登录控制台，连接托管账户，发布一个测试版本并检查远程部署 ID、日志与 HTTPS 验证结果。
3. 如需自定义域名或统一发布域名，验证 DNS、证书和站点资源加载。上线前确认 PostgreSQL、产物存储和应用密钥都有可恢复的备份。

[生产部署、Nginx 与备份恢复手册](docs/OPERATIONS.md)

## 文档

- [开发计划](docs/DEVELOPMENT_PLAN.md) · [验收记录](docs/ACCEPTANCE.md) · [静态样例](examples/README.md)
- [总体架构](docs/ARCHITECTURE.md) · [托管平台能力矩阵](docs/PROVIDER_CAPABILITIES.md) · [第三方许可](docs/THIRD_PARTY_LICENSES.md)

## 开源许可

项目采用 [MIT License](LICENSE)。第三方依赖及组件适用各自的许可证，参见[第三方许可](docs/THIRD_PARTY_LICENSES.md)。

---

© 五六零人工智能 · 五六零人工智能科技（北海）有限公司
