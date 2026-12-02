# 开发者接入

Web、CLI 和 MCP 共享 REST API。认证使用控制台在指定工作空间签发的 Scope Token。每个客户端使用独立令牌，按有效期和权限发放，可在控制台撤销。

| 动作 | Scope |
| --- | --- |
| 查询项目 | `projects:read` |
| 创建项目 | `projects:write` |
| 查看托管账户和推荐 | `accounts:read` |
| 查询版本 | `artifacts:read` |
| 上传、校验产物和创建版本 | `artifacts:write` |
| 查询托管目标、发布状态和日志 | `deployments:read` |
| 注册目标、发起发布和回滚 | `deployments:write` |

Scope 与签发者当下的工作空间权限取交集。部署应使用已经配置、连接测试通过且获得授权的托管账户和目标。控制台同源的 `/api/docs` 提供交互式 API 文档，`/api/docs-json` 提供 OpenAPI 定义。直接开发时可在 API 端口访问这两个地址。

## CLI

从仓库根目录运行 `pnpm install --frozen-lockfile`，使用 Node.js 24。下例用 `node apps/cli/bin/560deploy.mjs` 直接运行，工作目录可换成本地应用项目，此时使用该入口的绝对路径。也可运行 `pnpm --silent --filter @560/cli start --help`。

有环境机密管理的机器可直接注入 `DEPLOY560_ORIGIN`、`DEPLOY560_WORKSPACE` 和 `DEPLOY560_TOKEN`。开发机可将一条 Token 通过标准输入传给 `login`。令牌先经 API 校验，然后保存到当前用户的凭证目录。Windows 使用当前用户 DPAPI，Unix 使用权限为 `0600` 的凭证文件。

```bash
secret-manager-read deploy-token | node apps/cli/bin/560deploy.mjs login \
  --origin https://deploy.example.com --workspace WORKSPACE_ID --token-stdin

node apps/cli/bin/560deploy.mjs projects list --json
node apps/cli/bin/560deploy.mjs init --project PROJECT_ID --target TARGET_ID --source dist
node apps/cli/bin/560deploy.mjs deploy examples/single-html/v1.html \
  --project PROJECT_ID --target TARGET_ID --wait --json
node apps/cli/bin/560deploy.mjs status DEPLOYMENT_ID --json
node apps/cli/bin/560deploy.mjs logs DEPLOYMENT_ID --after 0 --json
node apps/cli/bin/560deploy.mjs rollback DEPLOYMENT_ID --version PREVIOUS_VERSION_ID --wait --json
```

将例子中的 `secret-manager-read` 换成实际的密钥读取命令。使用 `init --name NAME --slug SLUG` 可新建项目，随后在控制台添加托管目标。 `560deploy.json` 保存项目 ID、目标 ID 和本地输出路径。CI 可以直接指定 `--project`、`--target` 与本地构建输出。提供现有版本 ID 时使用 `deploy --version VERSION_ID`。ZIP 有多个候选入口时加 `--root PATH` 选择包含 `index.html` 的目录，根目录写作 `.`。项目列表中的 `nextCursor` 可传给 `projects list --cursor ID` 读取下一页。

默认提交异步任务并返回各目标部署 ID。 `--wait` 轮询状态，默认等待 600 秒。JSON 输出在标准输出，命令错误在标准错误。退出码 `0` 表示请求成功或等待后全部发布成功，`1` 表示 API 或系统错误，`2` 表示命令用法错误，`3` 表示发布失败、部分成功或结果待对账，`4` 表示客户端等待超时。超时后按部署 ID 查状态。如果需要重发创建请求，用同一个版本 ID、目标、环境和 `--idempotency-key`。服务器已发起但结果未确认时先对账。

## MCP 和 Codex

启动程序使用官方 MCP SDK 的 stdio 传输。先确认 Codex 启动环境已通过机密管理注入 `DEPLOY560_TOKEN`，再在 Codex 配置中加入下列内容。使用本机的 Node 24 可执行文件、仓库入口和产物绝对路径。

```toml
[mcp_servers.static_deploy]
command = "node"
args = ["/opt/560-static-deploy/apps/mcp/src/main.ts"]
env_vars = ["DEPLOY560_TOKEN"]

[mcp_servers.static_deploy.env]
DEPLOY560_ORIGIN = "https://deploy.example.com"
DEPLOY560_WORKSPACE = "WORKSPACE_ID"
DEPLOY560_UPLOAD_ROOT = "/home/runner/static-output"
```

Windows TOML 路径可使用正斜线，例如 `F:/AIwork/codex/560-Static-Deploy/apps/mcp/src/main.ts`。配置 `DEPLOY560_UPLOAD_ROOT` 时，上传工具只读取该目录内的真实路径。只查询或发布已有版本时可省略该目录。Codex 会通过 `env_vars` 从启动环境传入机密，配置文件只保存变量名。 [Codex MCP 配置](https://developers.openai.com/codex/mcp/)

| 工具 | 常用输入 |
| --- | --- |
| `list_projects`、`get_project`、`create_project` | 项目 ID 或项目名称和 slug |
| `list_providers`、`list_provider_accounts`、`recommend_provider` | ZIP 展开大小、文件数、可选区域用于推荐 |
| `upload_static_site` | 批准目录内的相对路径，ZIP 可选发布根目录 |
| `list_versions`、`create_version` | 项目 ID，创建版本另传产物 ID |
| `list_targets`、`create_target` | 项目 ID，创建目标另传托管账户 ID |
| `deploy_version` | 项目 ID、版本 ID、目标 ID 列表，可选环境和幂等键 |
| `get_deployment`、`get_deployment_logs` | 任务 ID，日志可带游标 |
| `rollback_deployment` | 任务 ID，可选回滚版本 ID 和幂等键 |

请求发布时，先确定项目、目标和产物，上传取得产物 ID，再创建不可变版本、提交发布。最后用返回的各部署 ID 查询，等状态为 `SUCCESS` 后使用 HTTPS URL。对接验收顺序见 [四类样例](../examples/README.md)。

## REST 和 CI

REST 请求携带 `Authorization: Bearer` 和 `X-Workspace-Id`。JSON 读写接口用 `Content-Type: application/json`，上传内容端点使用原始字节。发布 `POST /api/v1/projects/{id}/deployments` 另附 `Idempotency-Key`。

下例由 Node 从环境变量读取令牌并查询指定部署。

```bash
node --input-type=module <<'JS'
import { DeployClient } from './packages/api-client/src/client.ts';
const { DEPLOY560_ORIGIN, DEPLOY560_TOKEN, DEPLOY560_WORKSPACE, DEPLOYMENT_ID } = process.env;
const api = new DeployClient({ origin: DEPLOY560_ORIGIN, token: DEPLOY560_TOKEN, workspaceId: DEPLOY560_WORKSPACE });
const { id, status, url } = await api.getDeployment(DEPLOYMENT_ID);
console.log(JSON.stringify({ id, status, url }));
JS
```

[GitHub Actions 发布样例](../.github/workflows/publish-example.yml) 在默认分支手动启动。为 `sample-deploy` 配置受保护环境，注入机密 `DEPLOY560_TOKEN` 及变量 `DEPLOY560_ORIGIN`、`DEPLOY560_WORKSPACE`、`DEPLOY560_PROJECT`、`DEPLOY560_TARGET`。可指定已创建的版本 ID。首次运行也可直接上传例站。遇到连接中断时，先在平台内检查同一目标部署状态。对现有版本的同次工作流重跑使用原幂等键。

## Webhook

成功发布后，Worker 可向工作空间配置的公网 HTTPS 接收端发送 `deployment.success`。管理员通过控制台或 `POST /api/v1/webhooks` 创建订阅，首次响应包含签名密钥。将它保存到接收服务的机密管理中。Webhook 的 JSON 包含事件 ID、事件类型和已验证的发布摘要。

接收端从 `X-560-Timestamp` 取 Unix 秒数，与英文句点和原始请求体字节拼接，再用签名密钥计算 HMAC-SHA256。对比 `X-560-Signature` 内 `sha256=` 后的十六进制摘要，使用常量时间比较。限制可接受的时间偏差，并用 `X-560-Delivery` 去重。签名通过且事件完成接收后返回 2xx。传输失败会退避重试，最多发送六次。

## 管理接口

账号共享通过 `POST /provider-accounts/:id/share`，由平台管理员提交 `workspaceId` 和 `confirmTerms: true`。共享账户只显示接收空间自己的远程目标，可使用 `DELETE /provider-accounts/:id/share/:workspaceId` 撤销。

`POST /projects/:id/copy` 接受新项目 `name`、`slug` 和 `includeVersions`。`POST /deployments/:id/cancel` 仅取消尚未执行的排队任务。已授权读取版本的调用方可通过 `POST /versions/:id/download-link` 获取有效期为两分钟的原件下载地址。

项目成员通过 `POST /projects/:id/reports` 提交举报。工作空间管理员在系统设置中处理记录。远程目标删除需单独调用 `POST /targets/:id/delete-remote` 并准确提交 `confirmName`。租户内的本地删除只处理本地记录。
