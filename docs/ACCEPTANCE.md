# 验收清单

测试环境使用独立数据库、Redis、R2 桶和获授权的云账号。Cloudflare Workers 使用新建的 `workers.dev` 目标。测试涉及域名时使用专用域名，真实 Token 通过控制台或 CI 机密注入。每项公网测试保存脱敏的远程部署 ID、测试时间、HTTP 状态和可访问地址。

| 项目 | 通过条件 | 当前验证入口 |
| --- | --- | --- |
| A · 单 HTML | CSS、脚本和页面经 HTTPS 正常。V1、V2 内容不同且同一生产地址切换到 V2 | `examples/single-html/v1.html` 和 `v2.html` |
| B · 完整静态网站 | ZIP 或目录上传成功，相对资源、中文名称和独立 404 返回预期内容及状态 | `examples/multi-page/` |
| C · Three.js | WebGL 渲染、模型请求、纹理、模块资源成功，超出限制的文件被预检拒绝 | `pnpm examples:build` 生成 `examples/three-js/dist/` |
| D · React SPA | 首屏、点击深层路由、刷新和直达链接正常，选择 SPA 路由模式 | `pnpm examples:build` 生成 `examples/react-spa/dist/` |
| E · 多平台 | 同一项目版本发布至 Workers、Pages、EdgeOne，三个实际部署都经 HTTPS 验证 | 向导多选目标或 CLI 多平台发布 |
| F · 版本与迁移 | 先后发布两个版本，校验原件下载哈希并回滚。跨平台发布后分别验证新旧站点 | 版本页、远程历史 API、回滚及多目标发布 |
| G · 账户和权限 | 无效及过期 Token 被拒绝、禁止跨工作空间查询、只读账号无编辑权、已知限额触发预检 | `api.integration`，外部权限和账户配额使用真实账号检查 |
| H · 任务可靠性 | 幂等请求收敛，异常写入先对账，部分成功可单独重试，重启后补投 | `api.integration` 及 Compose 故障恢复演练 |
| I · 安全 | 不安全资源路径被拒绝，日志与接口脱敏，已发布 HTML 与管理台隔离，外部写操作由获授权者执行 | 路径、凭证、角色、浏览器测试及运维审核 |
| J · Codex | 通过 CLI 和 MCP 真实创建、上传、发布、查询并返回服务商地址 | [开发者接入](DEVELOPERS.md) |

## 本地自动化

`pnpm test` 运行模块和协议测试。为启用真实数据库测试，在已迁移的专用测试库配置 `TEST_DATABASE_URL` 和 `TEST_REDIS_URL`。测试会创建专用账号、工作空间和样例行，建议验收后清理整个测试实例。测试中的托管凭证和响应均为本地测试夹具。

~~~bash
pnpm test
pnpm exec playwright install chromium
pnpm test:e2e
~~~

Windows 可使用预装的 Edge，设置 `PLAYWRIGHT_EDGE=1`。Playwright 启动本地测试 API 与管理台并验证真实数据库入队。公网发布、域名状态、迁移后的外部解析、Redis 7.2+ 故障恢复、Docker 与 Debian 13 保留到专用环境验收。

## 云端运行后的记录

使用 [运维手册](OPERATIONS.md) 检查部署、R2 访问、备份还原和容灾。EdgeOne 的临时签名访问地址仅在已授权页面按需获取，验收证据保留无签名地址或脱敏副本。远程删除通过独立接口确认，通过 `confirmName` 对远程项目名称复核。

## 本次本地验证记录

- 空 PostgreSQL 17.10 成功执行全部七份迁移。
- 53 项 Vitest 测试通过，覆盖 HTTP 鉴权、工作空间、账户共享、配额、版本下载、并发上传完成、幂等、真实数据库状态以及服务商应答丢失后的对账。服务商交互使用测试夹具。
- Playwright 在 Edge 中用真实本地 API、PostgreSQL 和 Redis 验证登录、上传和数据库入队，并检查 390 像素下的布局。
- 独立 Worker 启动并完成 Redis 心跳。当前 Windows 环境使用 Redis 5.0.14.1 做兼容冒烟，生产目标 Redis 7.2+ 待部署环境验收。
- React 深层路由刷新、Three.js 模型及 PNG 纹理均在浏览器中检查通过。生产构建、类型检查、ESLint 和生产依赖审计通过。
- Cloudflare Workers 附带固定版本 Wrangler 的 Windows dry-run。三家云账户、R2、外部 HTTPS、域名、正式回滚、Docker 实际运行和 Debian 13 运行待专用环境验收。
