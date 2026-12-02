# 第三方许可证

以下结论针对 [调研提交](OPEN_SOURCE_RESEARCH.md) 中的源码树。阶段 0 项目仓库仅包含自主编写的评审材料。表中的源码实际复用量均为零。

| 第三方项目 | 核对的许可证 | 使用方式 |
| --- | --- | --- |
| StaticDeploy | [MIT](https://github.com/staticdeploy/staticdeploy/blob/384edb21c51c81992ef2e6a77109b5465ee1cf05/LICENSE) | 参考不可变资源包、托管入口和存储分工 |
| Selflify | [MIT](https://github.com/Selflify/Selflify/blob/0e7bf84192900effae904b9b1fab0c89530be5d6/LICENSE)，[CLI 子包 MIT](https://github.com/Selflify/Selflify/blob/0e7bf84192900effae904b9b1fab0c89530be5d6/packages/selflify-cli/LICENSE) | 参考管理界面分工、发布与 DNS 管理 |
| Coolify | [Apache-2.0](https://github.com/coollabsio/coolify/blob/73926f20db14b46b64d8aa08ec26125c71819207/LICENSE) | 参考团队权限、任务记录、日志与云账户管理 |
| Dokploy | [根许可](https://github.com/Dokploy/dokploy/blob/6e37e1a4d4fb99df7f5d87dc7158f7d4dc54b1b5/LICENSE.MD) 对一般目录采用 Apache-2.0。任意层级 proprietary 目录适用 [DSAL](https://github.com/Dokploy/dokploy/blob/6e37e1a4d4fb99df7f5d87dc7158f7d4dc54b1b5/LICENSE_PROPRIETARY.md)，监控模块另有 [MIT](https://github.com/Dokploy/dokploy/blob/6e37e1a4d4fb99df7f5d87dc7158f7d4dc54b1b5/apps/monitoring/LICENSE.md) | 仅参考非 proprietary 项目导航及部署日志交互。DSAL 受限代码排除在生产和交付之外 |
| EdgeOne Makers Tools | [MIT](https://github.com/TencentEdgeOne/edgeone-makers-tools/blob/1297036981caade77a516aa9004ea43753c9af17/LICENSE) | 参考官方 CLI 和账户语义 |

## 计划使用的第三方依赖

| 依赖 | 授权证据 | 用途 |
| --- | --- | --- |
| `@edgeone/makers-sdk@0.3.1` | npm 包元数据 MIT，参考 [官方 SDK 仓库](https://github.com/TencentEdgeOne/makers-sdk) | Node ESM 运行时依赖，阶段 2 接入 |
| `wrangler@4.170.0` | npm 包元数据 `MIT OR Apache-2.0`，参考 [Cloudflare Workers SDK](https://github.com/cloudflare/workers-sdk) | 固定版本的官方 CLI，阶段 1/2 接入 |

首次形成产品锁文件时生成直接与传递依赖清单。商业交付与镜像分发前按锁文件和镜像实际内容核对许可证，将适用的许可证正文、版权声明与 NOTICE 一并纳入分发物。参考源码后续若需复制，先记录逐文件来源、提交、许可和改动，再按其许可处理。服务商 SaaS 条款、配额与共享账户授权单独核对。

## 实现后的依赖核对

当前源码通过工作区锁文件引入第三方包，示例的 React 和 Three.js 构建产物按需在本机生成。运行 `pnpm licenses list --prod` 检查实际解析的生产依赖，并在制作分发镜像时保留对应版权、许可证和 NOTICE。MCP SDK、React、Three.js 的 npm 包声明为 MIT。Windows 测试使用的参考仓库及临时技术验证目录不属于产品代码。
