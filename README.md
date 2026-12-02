# 五六零静态项目发布平台

560 Static Deploy 由五六零人工智能科技（北海）有限公司开发。通过管理台、API、CLI 或 MCP 上传一次静态产物，再将同一个不可变版本发布到一个或多个托管平台。发布网站从服务商直接提供访问。

## 本地运行

需要 Node.js 24.14.0、pnpm 10.13.1、PostgreSQL 17 和 Redis 7.2+。准备独立数据库与 Redis，复制 `.env.example` 为 `.env`，填入连接信息、首次管理员账号和随机应用密钥。`PUBLIC_ORIGIN` 应与浏览器打开的地址一致，本地默认 `http://localhost:3000`。

~~~bash
pnpm install --frozen-lockfile
pnpm db:generate
pnpm db:deploy
~~~

分别在三个终端执行 `pnpm api`、`pnpm worker`、`pnpm web`。[打开管理台](http://localhost:3000)后，从托管账户页面安全录入测试账户凭证并点击连接测试。新建项目、上传 HTML 或 ZIP，选择账户后提交发布。记录页面会显示实际远程部署 ID 和 HTTPS 验证结果。

本地代码检查使用 `pnpm lint`、`pnpm typecheck`、`pnpm test` 和 `pnpm build`。有专用 PostgreSQL、Redis 后，可按验收说明运行 HTTP 与浏览器集成测试。

## 使用和验收

- [开发者接入与 Swagger、CLI、MCP](docs/DEVELOPERS.md)
- [Docker Compose、Debian 13 和运维](docs/OPERATIONS.md)
- [完整验收表](docs/ACCEPTANCE.md) · [静态样例](examples/README.md)
- [开发计划](docs/DEVELOPMENT_PLAN.md) · [总体架构](docs/ARCHITECTURE.md) · [数据库设计](docs/DATABASE_DESIGN.md)
- [Provider 能力矩阵](docs/PROVIDER_CAPABILITIES.md) · [源码调研](docs/OPEN_SOURCE_RESEARCH.md) · [第三方许可](docs/THIRD_PARTY_LICENSES.md)
