# 开源源码调研

调研日期 2026-12-02。源码位于工作区相邻目录 `../560-static-deploy-references/`，以下记录实际检出的分支和提交。维护状态根据检出分支最近一次提交判断。

| 项目 | 本地目录 | 分支 | 最新提交时间 | 维护观察 |
| --- | --- | --- | --- | --- |
| [StaticDeploy](https://github.com/staticdeploy/staticdeploy/tree/384edb21c51c81992ef2e6a77109b5465ee1cf05) | staticdeploy | master | 2021-12-14 | 检出分支多年无更新 |
| [Selflify](https://github.com/Selflify/Selflify/tree/0e7bf84192900effae904b9b1fab0c89530be5d6) | Selflify | stable | 2026-11-27 | 近期有变更 |
| [Coolify](https://github.com/coollabsio/coolify/tree/73926f20db14b46b64d8aa08ec26125c71819207) | coolify | main | 2026-12-02（北京时间） | 近期有变更 |
| [Dokploy](https://github.com/Dokploy/dokploy/tree/6e37e1a4d4fb99df7f5d87dc7158f7d4dc54b1b5) | dokploy | canary | 2026-12-02 | 近期有变更 |
| [EdgeOne Makers Tools](https://github.com/TencentEdgeOne/edgeone-makers-tools/tree/1297036981caade77a516aa9004ea43753c9af17) | edgeone-makers-tools | main | 2026-12-01 | 近期有变更 |

## StaticDeploy

- `core/src/usecases/CreateBundle.ts` 将压缩包解析成资源清单，校验回退入口并记录资产。`DeployBundle.ts` 解析包标识、检查站点入口归属，再创建或更新入口指向。采用同样的实体边界，设计独立的项目、不可变版本和可切换的托管目标。
- `pg-s3-storages/src/BundlesStorage.ts` 使用 SQL 查版本元数据、S3 取文件内容。参考数据库与对象存储的分工，使用流式存储接口和 SHA-256 完整性校验。
- `http-adapters/src/managementApiAdapter/routes/CreateBundle.ts` 和 `cli/src/commands/deploy.ts` 展示 CLI 经管理 API 操作发布资源。560 的 CLI 也走统一 API，凭证从安全输入、系统凭证存储或 CI 环境读取。

## Selflify

- `src/app/api/sites/[site]/deploys/route.ts`、`src/lib/deploy/server.ts`、`src/lib/deploy/publication.ts` 展示 Next.js Route Handler、部署协调和发布入口逻辑。管理端参考其清晰的站点详情入口，业务写入由独立 API 服务负责。
- `src/lib/deploy/archive.ts` 将压缩包处理放在独立模块。`src/lib/system/cloudflare.ts` 与 `cloudflare-token.ts` 分开处理 DNS 和凭证。参考这种模块划分，在本项目单独存储托管绑定、DNS 授权与凭证状态。

## Coolify

- `app/Http/Controllers/Api/TeamController.php` 和 `ProjectController.php` 在按 ID 访问资源之前先按 Token 团队过滤，再执行权限检查。采用应用层工作空间授权和数据库复合外键双重校验。
- `DeployController.php`、`app/Models/ApplicationDeploymentQueue.php` 和 `app/Jobs/ApplicationDeploymentJob.php` 展示任务记录、队列执行、状态更新及日志读取权限。借鉴持久化任务记录和独立执行进程的设计。
- `app/Http/Controllers/Api/DnsController.php` 和 `CloudProviderTokensController.php` 展示团队级服务商授权及受管理 DNS 记录。560 以服务端能力判定和操作审计控制 DNS 写入。

## Dokploy

- `packages/server/src/services/project.ts` 和 `environment.ts` 展示项目和环境的关系。560 用同一项目下独立的托管目标并行表达多云部署。
- `apps/dokploy/server/wss/listen-deployment.ts`、`server/api/routers/deployment.ts` 和 `components/dashboard/application/deployments/show-deployment.tsx` 展示历史任务和持续更新的日志体验。560 用数据库日志和 SSE 游标重放，界面采用原创布局。

## EdgeOne Makers Tools 和 SDK

- `scripts/doctor.mjs` 检查工具文档和清单一致性。`scripts/login-workspace-contract.test.mjs` 与 `skills/edgeone-makers-tools/references/makers-deploy/references/command-reference.md` 校验 CLI 登录、工作空间、目标绑定、默认凭证优先级及独立授权。平台实现采用 npm 上的官方 SDK。
- 已在邻接目录解包 `@edgeone/makers-sdk@0.3.1`，核对 `dist/index.d.ts`、`dist/client.d.ts`、`dist/artifact.d.ts`、`dist/errors.d.ts` 和 `dist/client.js`。实际入口为 Node ESM，公开 API 包含 `projects`、`deployments`、`domains`、`tokens`。
- 已核对项目按上传类型过滤、异步部署回传 ID、轮询与日志链接、域名管理和 Token 区域。以锁定的 SDK 类型及实测结果作为接入依据。见 [Provider 能力矩阵](PROVIDER_CAPABILITIES.md)。

五个仓库均为设计参考，实际复制模块为零。授权及 SDK 依赖记录见 [第三方许可证](THIRD_PARTY_LICENSES.md)。
