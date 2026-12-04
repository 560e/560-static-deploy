<div align="center">

**五六零人工智能 · 560 AI**

# 五六零静态项目发布平台

**560 Static Deploy**

上传一次静态产物，将同一个不可变版本发布到多个托管平台。<br>
在一个管理台查看版本、域名和实际 HTTPS 验证结果。

[![Next.js 管理台](https://img.shields.io/badge/Web-Next.js-4338ca?style=flat-square&logo=nextdotjs&logoColor=white)](docs/ARCHITECTURE.md)
[![NestJS API](https://img.shields.io/badge/API-NestJS-4338ca?style=flat-square&logo=nestjs&logoColor=white)](docs/DEVELOPERS.md)
[![PostgreSQL 数据库](https://img.shields.io/badge/Data-PostgreSQL-4338ca?style=flat-square&logo=postgresql&logoColor=white)](docs/DATABASE_DESIGN.md)
[![Docker Compose 部署](https://img.shields.io/badge/Deploy-Docker%20Compose-4338ca?style=flat-square&logo=docker&logoColor=white)](docs/OPERATIONS.md#docker-compose)

[功能](#功能) · [技术架构](#技术架构) · [本地运行](#本地运行) · [生产部署](docs/OPERATIONS.md)

</div>

![管理台概览，包含发布统计、近期发布和托管账户用量](docs/screenshots/overview.png)

<details>
<summary>查看项目卡片、站点预览和发布链接</summary>

![项目管理台的四列卡片，包含封面、发布状态和直达链接](docs/screenshots/projects.png)

</details>

## 功能

| 能力 | 说明 |
| --- | --- |
| **多平台发布** | 支持 Cloudflare Workers、Cloudflare Pages、Vercel 和腾讯云 EdgeOne。提供托管账户检查、预览与正式发布，具体能力取决于服务商与账户权限。 |
| **版本与验证** | 接收 HTML、ZIP 和 SPA 构建产物。保留不可变版本，支持历史版本恢复、远程状态自动核对、HTTPS 验证和实时日志。 |
| **域名与运维** | 支持自定义域名、Cloudflare 与阿里云 DNS 接入，以及「统一域名 + 项目路径」。可查看账户用量与配额，导入或导出工作空间项目及托管账户。 |
| **GitHub 与外部后端** | 提供 VitePress、VuePress 发布预设，接收 GitHub Actions 构建产物，支持同步及私有仓库存档。可为预览和正式环境分别关联腾讯云 CloudBase API。 |
| **团队与自动化** | 工作空间权限、凭证加密、操作审计与五六零 SSO 微信扫码登录。管理台、REST API、CLI 和 MCP 共用发布能力。 |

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

PostgreSQL 持久化版本元数据、任务状态和远程部署记录。静态产物放在本地卷或 S3 兼容存储（含 R2）。独立 Worker 通过 Provider 适配器发布并核验 HTTPS，统一访问地址从产物存储提供已发布版本。[总体架构](docs/ARCHITECTURE.md) · [Provider 能力矩阵](docs/PROVIDER_CAPABILITIES.md)

## 本地运行

需要 **Node.js 24.14.0**、**pnpm 10.13.1**、**PostgreSQL 17** 和 **Redis 7.2+**。将 [`.env.example`](.env.example) 复制为 `.env`，填写数据库、Redis、首次管理员和应用密钥。`PUBLIC_ORIGIN` 与实际访问地址一致。

```bash
pnpm install --frozen-lockfile
pnpm db:generate
pnpm db:deploy
```

分别运行 `pnpm api`、`pnpm worker`、`pnpm web`，然后[打开本地管理台](http://localhost:3000)。连接托管账户、上传静态产物，即可发起发布。

## 文档

- [生产部署与运维](docs/OPERATIONS.md) · [开发者接入](docs/DEVELOPERS.md)
- [验收记录](docs/ACCEPTANCE.md) · [静态样例](examples/README.md) · [第三方许可](docs/THIRD_PARTY_LICENSES.md)

---

© 五六零人工智能 · 五六零人工智能科技（北海）有限公司
