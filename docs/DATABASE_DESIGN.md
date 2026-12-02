# 数据库设计

2026-12-02 · 阶段 0 模型评审稿

PostgreSQL 是业务状态的权威来源。Prisma 负责日常查询与迁移管理，复合外键、部分唯一索引和 CHECK 通过版本化 SQL 迁移补充。阶段 1 落地首次可执行 Prisma Schema 和迁移，后续阶段按下表补齐模块。

| 表 | 主要字段及约束 | 阶段 |
| --- | --- | --- |
| `users` | UUID、规范化邮箱唯一、密码散列、全局角色、启用状态 | 1 |
| `user_sessions` | 用户 ID、会话散列唯一、过期/撤销时间、最后活动 | 1 |
| `workspaces` | UUID、slug 唯一、状态、创建时间 | 1 |
| `workspace_members` | 工作空间 ID、用户 ID、角色。两列唯一，索引用户 ID | 1 |
| `projects` | 工作空间、创建者、名称、slug、类别、标签、项目类型、路由配置、归档及软删除状态 | 1 起 |
| `project_categories` | 工作空间、名称、排序。工作空间内名称唯一 | 3 |
| `project_favorites` | 工作空间、项目、用户。按项目与用户唯一 | 3 |
| `uploads` | 工作空间、创建者、暂存键、上传类型、声明及实测大小、状态、过期时间 | 1 |
| `artifacts` | 工作空间、上传 ID、私有存储键、Manifest 键、媒体类型、SHA-256、大小和文件数量 | 1 |
| `project_versions` | 工作空间、项目、Artifact、上传者、序号、说明、根目录、路由快照、哈希 | 1 |
| `provider_accounts` | Provider、归属类型、所属工作空间、外部账户/区域身份、连接状态、最后检测时间 | 1 |
| `provider_credentials` | 账户 ID、密文、nonce、认证标签、密钥版本、掩码、轮换时间 | 1 |
| `provider_account_grants` | 账户 ID、工作空间 ID、授权和撤销时间。授权记录唯一 | 3 |
| `provider_quota_snapshots` | 账户 ID、指标、单位、上限、用量、来源、观察时间。未知值为 NULL | 2 起 |
| `deployment_targets` | 工作空间、项目、托管账户、远程目标键、来源类型、当前部署/版本、正式 URL、最后同步时间 | 1 |
| `deployment_batches` | 工作空间、项目、版本、操作者、幂等键、请求指纹、聚合状态 | 1 |
| `deployments` | 工作空间、项目、批次、目标、版本、模式、状态、远程版本 ID 和部署 ID、访问 URL、错误码、探针结果、恢复阶段 | 1 |
| `deployment_attempts` | 部署 ID、尝试序号、fencing 值、租约、远程写入检查点、请求关联与时间 | 1 起 |
| `deployment_logs` | 部署 ID、递增序列、日志级别、阶段、脱敏消息、时间 | 1 |
| `deployment_outbox` | 部署 ID、调度代数、投递状态、下次投递时间。按部署与代数唯一 | 1 |
| `domains` | 工作空间、托管目标、规范化 hostname、环境、远程绑定/DNS ID、验证/审核/TLS 状态 | 3 |
| `api_tokens` | 工作空间、创建者、可显示前缀、Token 散列唯一、Scope、有效期、撤销时间 | 4 |
| `webhook_endpoints` | 工作空间、URL、事件订阅、加密签名密钥、启用状态 | 4 |
| `audit_logs` | 工作空间、操作者类型/ID、动作、目标、请求 ID、脱敏结果、时间 | 1 |
| `system_settings` | 配置键唯一、非敏感配置值、修改者和时间 | 3 |

~~~mermaid
erDiagram
  USERS ||--o{ USER_SESSIONS : authenticates
  USERS ||--o{ WORKSPACE_MEMBERS : joins
  WORKSPACES ||--o{ WORKSPACE_MEMBERS : contains
  WORKSPACES ||--o{ PROJECTS : owns
  WORKSPACES ||--o{ PROJECT_CATEGORIES : groups
  PROJECT_CATEGORIES o|--o{ PROJECTS : classifies
  PROJECTS ||--o{ PROJECT_FAVORITES : bookmarked
  USERS ||--o{ PROJECT_FAVORITES : bookmarks
  WORKSPACES ||--o{ UPLOADS : scopes
  UPLOADS ||--o| ARTIFACTS : validates
  ARTIFACTS ||--o{ PROJECT_VERSIONS : defines
  PROJECTS ||--o{ PROJECT_VERSIONS : owns
  WORKSPACES o|--o{ PROVIDER_ACCOUNTS : controls
  PROVIDER_ACCOUNTS ||--o{ PROVIDER_ACCOUNT_GRANTS : grants
  WORKSPACES ||--o{ PROVIDER_ACCOUNT_GRANTS : obtains
  PROVIDER_ACCOUNTS ||--o{ PROVIDER_CREDENTIALS : encrypts
  PROVIDER_ACCOUNTS ||--o{ PROVIDER_QUOTA_SNAPSHOTS : observes
  PROJECTS ||--o{ DEPLOYMENT_TARGETS : maps
  PROVIDER_ACCOUNTS ||--o{ DEPLOYMENT_TARGETS : hosts
  PROJECT_VERSIONS ||--o{ DEPLOYMENT_BATCHES : publishes
  DEPLOYMENT_BATCHES ||--o{ DEPLOYMENTS : contains
  DEPLOYMENT_TARGETS ||--o{ DEPLOYMENTS : receives
  DEPLOYMENTS ||--o{ DEPLOYMENT_ATTEMPTS : retries
  DEPLOYMENTS ||--o{ DEPLOYMENT_OUTBOX : schedules
  DEPLOYMENTS ||--o{ DEPLOYMENT_LOGS : records
  DEPLOYMENT_TARGETS ||--o{ DOMAINS : exposes
  WORKSPACES ||--o{ API_TOKENS : authorizes
  WORKSPACES ||--o{ WEBHOOK_ENDPOINTS : subscribes
  WORKSPACES o|--o{ AUDIT_LOGS : audits
~~~

## 数据完整性约束

- 主键使用 UUID，时间使用 `timestamptz`，大小使用 `bigint`。可归属工作空间的业务行增加 `workspace_id`。项目、版本、目标及批次使用复合引用，部署必须同时指向同一工作空间、同一项目和批次指定的版本。
- `UNIQUE(project_id, version_number)` 和 `UNIQUE(project_id, artifact_id)`。创建版本事务中锁定项目后递增版本号。同一 Artifact 在同一项目重复请求时，匹配原请求则返回现有版本，冲突则返回 409。发布版本的内容、入口和路由快照不可变。当前部署引用同时核对目标和工作空间，历史部署及版本默认保留。
- 同一物理远程资源使用 Provider 加规范化外部账户/区域或全局远程作用域以及外部项目 ID 组成唯一键，跨重复配置的账户仍可防止重复关联。Workers 以稳定 Worker 身份为主，Pages 与 EdgeOne 使用 API 返回 ID。创建中先占用按真实账号作用域规范化的候选名，软删除后保留远程绑定，显式解绑后才可重新认领。外部账户身份缺失时只开放能证明唯一性的操作。
- 项目使用活动记录的工作空间 slug 部分唯一索引，归档与软删除各有时间戳。删除项目仅影响本地记录。域名使用活动 hostname 唯一索引，迁移时旧绑定的保留或转移需单独确认。
- `UNIQUE(workspace_id, project_id, idempotency_key)`。发布日志唯一键 `(deployment_id, sequence)`。一个目标同时限制一个未完成的生产部署，恢复中的未知任务保留占位。远程历史按目标和远程部署 ID 去重，同一回退版本可以承载多个远程部署记录。
- 常用列表使用工作空间、状态、创建时间及 ID 组成有序索引。队列恢复索引状态和下次调度时间。配额索引账户、指标、观测时间。删除有关联的历史记录时采用 RESTRICT；只对确定无引用的附件执行异步回收。

迁移验证在干净数据库和有历史数据的数据库分别执行。验收包括跨工作空间引用拒绝、远程映射冲突、并发版本分配、幂等重放和队列重启恢复。
