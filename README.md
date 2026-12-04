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

[支持的托管平台](#支持的托管平台) · [功能](#功能) · [技术架构](#技术架构) · [本地运行](#本地运行) · [生产部署](docs/OPERATIONS.md)

</div>

![管理台概览，包含发布统计、近期发布和托管账户用量](docs/screenshots/overview.png)

<details>
<summary>查看项目卡片、站点预览和发布链接</summary>

![项目管理台的四列卡片，包含封面、发布状态和直达链接](docs/screenshots/projects.png)

</details>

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

## 功能

| 能力 | 说明 |
| --- | --- |
| **版本与验证** | 接收 HTML、ZIP 和 SPA 构建产物。保留不可变版本，支持历史版本恢复、远程状态自动核对、HTTPS 验证和实时日志。 |
| **域名与运维** | 提供「统一域名 + 项目路径」、账户用量与配额，以及工作空间项目和托管账户的导入导出。 |
| **文档站发布** | 提供 VitePress、VuePress 预设，支持 GitHub Actions 构建成功后自动同步并发布。 |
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
