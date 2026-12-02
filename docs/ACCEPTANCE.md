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
- Cloudflare Workers 附带固定版本 Wrangler 的 Windows dry-run。云端验证结果见下文。

## Cloudflare Workers 公网验证（2026 年 12 月 2 日，北京时间）

| 输入 | 验证时间 | HTTP 与内容 | 远程部署编号（脱敏） | 公网地址 |
| --- | --- | --- | --- | --- |
| `examples/single-html/v1.html` | 19:53 | 平台校验 HTTPS 200 和入口 SHA-256 | `83632133…882b3` | [双版本测试站](https://sd560-verify-1b0bceb320.1010030861.workers.dev/) |
| `examples/single-html/v2.html` | 19:53 发布，19:55 复查 | 同一地址切换到 V2。HTTPS 200，入口 SHA-256 与原件一致，浏览器样式和按钮脚本正常 | `720ce038…28c6` | [双版本测试站](https://sd560-verify-1b0bceb320.1010030861.workers.dev/) |
| `五六零AI小镇_离线版.html` 桌面原件 | 20:00 | HTTPS 200，`text/html`，1,345,475 字节，SHA-256 与原件一致 | `a8991f1d…18c7` | [AI 小镇离线版](https://560-ai-town-offline-test-9bb5bfd0e0.1010030861.workers.dev/) |

AI 小镇使用独立的 Workers 测试目标。浏览器验证了进入 3D 场景、从街区菜单前往 AI 学院、打开学院介绍、切换视角和返回全景。移动端和音频未纳入这轮点测。

Workers V1 浏览器交互和回滚待复测。EdgeOne、R2、域名、Docker 和 Debian 13 的专用环境验收仍待执行。

## Cloudflare Pages 公网验证（2026 年 12 月 2 日，北京时间）

| 输入 | 验证时间 | HTTP 与内容 | 远程部署编号（脱敏） | 公网地址 |
| --- | --- | --- | --- | --- |
| `ai-beach.html`，静态 V1 | 21:46 至 21:47 | 首页 HTTPS 200，952,453 字节，SHA-256 与本地原件一致，不存在的路径返回 HTTP 404 | `a577d66c…e958` | [五六零 AI 海滩](https://560-ai-beach-test-4d2eaa0c-8929bc2edc.pages.dev/) |

首轮独立访问返回一次 HTTP 522。随后对同一生产地址的三次 HTTP 请求均返回 200，其中一次带 `Cache-Control: no-cache`。浏览器确认 3D 场景渲染，并点测夜晚模式、高德大桥地标导航和台风模拟。

## 站点设置、Vercel 与托管 DNS 验收

- 平台管理员可在「系统设置」中保存标题、副标题和附加版权信息。重新打开登录页和管理台后核对标题及「五六零人工智能」署名。
- 用同一不可变版本在 `vercel.app` 和 EdgeOne 官方地址验证 HTTPS 200 和入口 SHA-256。Vercel 与 EdgeOne 的测试账户和真实发布记录待配置后验证。
- 使用独立、获授权的测试域名验证 Vercel 或 Pages 的 Cloudflare DNS 与阿里云 DNS 自动添加。先检查绑定、DNS 记录与证书，再通过自定义域名读取发布内容。真实域名写入待测试域名和机密配置后验证。
- 本地隔离环境 81 项自动化测试及 5 项 Edge 浏览器测试通过。生产构建通过，本地管理台能读取站点设置、四个托管适配器及 DNS 区域列表。

## 账户用量、GitHub 同步与品牌图片验收

- 本地管理台通过 Cloudflare API 查到 Workers 账户可见 4 个项目，Pages 账户可见 2 个项目。两类账户在当前工作空间各有 1 个已发布项目。Pages 套餐参考上限 100，参考余量 98。Workers 账户的实际项目配额未返回。
- 隔离环境读取公开 GitHub 仓库 `cdonlan/my-static-website-demo` 的 `main` 提交 `7b97ba40`，校验了 5 个静态文件并排入预览队列。重复手动同步和定时检查均识别为提交未变化，未新增版本或发布批次。原始仓库 ZIP 对版本下载接口不可用。私有仓库实测和真实公网发布待使用获授权的仓库及目标执行。
- 隔离环境确认平台管理员可单独上传和移除站点 Logo、标签页图标。图片路由公开提供识别后的类型，拒绝 SVG 和截断 PNG。浏览器核对了预览、更换、移除、登录页、工作台和标签页图标。

## GitHub 存档与管理功能验收

- GitHub 存档通过本地 Git 仓库和隔离数据库验证。默认私有，公开需确认完整仓库名。首个版本创建静态文件树，后续版本保留 Git 提交历史。模拟推送应答丢失后复用同一操作核对。已有仓库名称冲突和分支变化会中止写入。使用有权限的 GitHub 测试账号创建真实仓库仍待执行。
- 跨平台迁移通过服务商夹具和本地数据库验证。同一不可变版本发布至另一目标，新站通过 HTTPS 校验后允许完成。提供正式域名时核对新目标的 DNS 与 HTTPS，旧站保留。外部域名切换需在获授权的环境实测。
- 测试覆盖项目封面和类型、卡片和列表、版本对比、日志分页导出、Webhook 创建与停用、全局成员权限及配额预检。原生 Workers 预览保持不可用，锁定的 Wrangler 在目标缺失时允许自动创建父 Worker。 [Wrangler 4.170.0 源码](https://github.com/cloudflare/workers-sdk/blob/wrangler%404.170.0/packages/deploy-helpers/src/preview/preview.ts#L1047-L1067)

## 管理台界面改版验收

- 改版前记录 Git 标签 `backup/pre-ios-ui-2026-12-02`。从独立 Git bundle 恢复源码时校验到原提交 `e0a31de`。旧版 Web 构建从备份路径启动，通过健康检查并打开带真实数据的任务监控页面。
- 使用 Edge 检查 320、390、821、1024 和 1440 像素下的概览、项目、发布记录、发布向导、托管账户、成员、开发者、系统设置和平台管理。浏览器还验证了品牌资源、深色主题、移动导航、退出登录错误提示以及键盘焦点。
- 126 项 Vitest 测试和 27 项浏览器测试通过。界面改版范围为 Web 管理台，本轮验收使用本地服务及隔离测试环境。

## 管理台各版块布局验收

- 布局调整前保留 `a97404b` 的 Git bundle 和可运行 Web 构建，标签为 `backup/accepted-ios-ui-2026-12-03`。从备份启动后登录并读取了本地任务监控数据。
- 在 320、390、821、1120 和 1440 像素宽度检查九个主页面，并在 320、390 和 1440 像素逐一打开八个项目详情页签。检查了深色设置页、发布向导的摘要位置、账户表单及平台任务。
- 126 项 Vitest 测试和 34 项浏览器测试通过。检查覆盖保存版本的实际路由、同一服务商的不同发布目标，以及平台用户状态刷新后的重新确认。Web 生产构建、类型检查和 ESLint 通过。

## VitePress 与 VuePress 发布预设验收

- 两份工作流通过 actionlint 及生成器测试。独立本地 Git 仓库验证首次发布、更新与删除旧文件、重复运行、源码已变更和产物分支冲突。验证了 npm 与固定版本 pnpm 的识别。
- 浏览器测试覆盖新建项目、预设、下载工作流、自动同步配置及失败重试。GitHub Actions 云端执行及测试站点公网 HTTPS 待使用实际仓库和托管目标验收。
