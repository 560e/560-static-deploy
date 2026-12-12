# 生产部署和运维

560 Static Deploy 自托管控制台、REST API 和发布 Worker。业务站点的公网访问由配置的第三方托管平台提供。首次接入或升级前，使用独立测试工作空间、托管账户和域名完成 [验收样例](../examples/README.md)。

## 环境与机密

使用 Node.js 24.14.0、pnpm 10.13.1、PostgreSQL 17 和 Redis 7.2+。PostgreSQL 保存部署、队列调度和远程对账状态。Redis 使用 AOF 和 `noeviction`，仅在应用所在的私有网络可达。

| 配置 | 说明 |
| --- | --- |
| `PUBLIC_ORIGIN` | 控制台对外的 HTTPS Origin，只含协议、主机和可选端口 |
| `DATABASE_URL`、`REDIS_URL` | API 和 Worker 内网连接。Compose 自动构造，非容器服务需要设置 |
| `APP_KEY`、`APP_KEY_VERSION`、`APP_PREVIOUS_KEYS` | 32 字节 base64 密钥、当前版本以及需要保留的旧密钥映射 |
| `BOOTSTRAP_EMAIL`、`BOOTSTRAP_PASSWORD` | 首次启动创建管理员。登录验收后清除引导密码并重建或重启 API |
| `STORAGE_DRIVER`、`STORAGE_ROOT` | 本地文件模式使用 API 与 Worker 共享的专用数据卷或目录 |
| `S3_ENDPOINT`、`S3_REGION`、`S3_BUCKET`、`S3_ACCESS_KEY_ID`、`S3_SECRET_ACCESS_KEY` | 私有 R2 或 S3 兼容存储。R2 区域通常为 `auto` |

用户配置了用户名后，使用用户名登录，邮箱仍用于标识工作空间成员。用户名登录接受大小写输入。未配置用户名的用户通过邮箱登录。

平台管理员可以在「系统设置 → 账号设置」修改自己的登录用户名和密码，也可以从右上角的个人图标进入。修改密码需要验证原密码，新密码为 12 至 128 个字符。密码更新后，原登录会话会失效，请使用新密码重新登录。

已登录用户可以在「账号设置 → 个人头像」上传 PNG、JPEG 或 WebP 图片，文件最大 512 KiB，宽高均不超过 1024 像素。头像保存在 PostgreSQL，仅当前登录账号可读取和管理。

应用密钥和数据库密码通过机密管理注入。用 `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"` 生成独立的应用密钥并保存到机密存储。Compose 的 `POSTGRES_PASSWORD` 用于连接 URL，使用密码管理器生成的 URL 安全随机字符串，例如 64 位十六进制。限制环境文件的读取权限和 Docker 管理权限。Provider 的实际 Token 通过管理界面的托管账户表单配置。

升级应用密钥时，将新密钥设为当前版本，把旧密钥按版本保留在 `APP_PREVIOUS_KEYS`，并重启 API 和 Worker。以相同配置执行 `pnpm keys:rotate`，凭证和签名密钥会逐批重加密。核对备份仍能使用对应旧密钥恢复后，再从运行环境移除旧密钥。

## 五六零 SSO 公众号扫码登录

在五六零账号中心登记静态发布平台专用的机密 OIDC 应用，启用 Authorization Code 和 S256，并为该应用启用正式微信公众号提供方。在账号中心与正式微信适配器登记同一客户端及精确回调 `${PUBLIC_ORIGIN}/api/v1/auth/sso/callback`。Demo 客户端为 `560-static-deploy`，提供方为 `wechat-identity-production`，正式回调为 `https://demo.560e.com/api/v1/auth/sso/callback`，桌面验收回调为 `http://127.0.0.1:3000/api/v1/auth/sso/callback`。手机在账号中心页面完成微信授权后，发起扫码的浏览器自动接收回调。 [五六零 SSO discovery](https://auth.560e.com/.well-known/openid-configuration)

平台管理员在「系统设置 → 微信登录」可保存客户端 ID、客户端密钥和微信提供方。首次填写密钥，保留原客户端 ID 时可留空沿用。页面显示受信 SSO 地址和当前站点的精确回调地址。配置使用应用密钥加密，保存后即时生效。API 使用 `SSO_ISSUER`、`SSO_CLIENT_ID`、`SSO_CLIENT_SECRET` 和 `SSO_WECHAT_PROVIDER` 作为部署预设。受信 issuer 默认是 `https://auth.560e.com`，由部署环境指定。Compose 从部署环境注入，systemd API 可使用 `/etc/560deploy/sso.env`。回调路由的代理日志应省略查询参数。桌面联调可设置 `SSO_ALLOW_HTTP_LOOPBACK=true`，HTTP 只用于环回地址。

在「系统设置 → 微信登录」开启扫码、绑定管理员微信，再用微信登录一次，即可设置「仅允许微信扫码登录」。设置生效后，工作台打开登录页时直接进入五六零 SSO 二维码页。服务端会拒绝密码登录和扫码后使用密码绑定并登录。既有会话按原有效期处理。已有用户应先完成微信绑定。恢复密码登录后可以关闭扫码或修改 SSO 客户端。

在「系统设置 → 微信登录」开启或关闭扫码登录和微信绑定。关闭后仍可使用工作台账号和密码登录。已注册用户可以在登录页扫码后以工作台账号和密码完成绑定并登录，也可以登录后进入「系统设置 → 微信登录 → 五六零账号」，验证当前密码再扫码绑定。绑定完成后，后续扫码授权直接登录原账号，继续使用该账号的工作空间和权限。首次扫码关注和已关注后扫码均由账号中心处理。扫码后绑定仅限发起扫码的浏览器，凭证在五分钟内单次使用。

需要紧急关闭扫码入口时，在「系统设置 → 微信登录」关闭扫码登录。需要解除个别用户的绑定时，由运维暂停 API，核对本地用户 ID 与 issuer，在同一数据库事务中移除对应的 `sso_identities` 记录、撤销其工作台会话并记录审计，再恢复 API。该用户可以使用工作台密码登录并重新绑定。

## 站点设置与托管 DNS

平台管理员可在「系统设置」的「站点设置」下上传或移除 Logo 和浏览器标签页图标。Logo 允许 PNG、JPEG、WebP，单文件最大 1 MiB。图标另外支持 ICO，单文件最大 256 KiB。图片随站点设置进入 PostgreSQL 备份。

平台管理员可在「系统设置 → 站点设置」修改管理台标题、副标题和附加版权信息。登录页和管理台使用「五六零人工智能」作为固定署名。

在 API 运行环境设置 `DNS_MANAGED_ZONES`，指定每个工作空间可管理的 DNS 区域。工作空间 ID 显示在「系统设置」。下面的示例使用占位值。通过机密管理为 API 进程注入引用的 `DNS_*` 变量。Compose 安装可在 API 服务的覆盖文件中通过 `env_file` 注入引用的变量值。

```dotenv
DNS_MANAGED_ZONES='[{"id":"cf-sites","workspaceId":"00000000-0000-4000-8000-000000000001","provider":"cloudflare","zone":"example.com","zoneId":"00000000000000000000000000000001","tokenEnv":"DNS_CLOUDFLARE_TOKEN"},{"id":"aliyun-sites","workspaceId":"00000000-0000-4000-8000-000000000001","provider":"aliyun","zone":"example.net","accessKeyIdEnv":"DNS_ALIYUN_KEY_ID","accessKeySecretEnv":"DNS_ALIYUN_KEY_SECRET"}]'
```

- Cloudflare DNS 令牌限于指定区域，授予区域读取和 DNS 读写。阿里云 RAM 凭证限于指定区域，授予 `alidns:DescribeDomainRecords` 与 `alidns:AddDomainRecord`。 [Cloudflare DNS API](https://developers.cloudflare.com/api/resources/dns/subresources/records/) · [阿里云添加 DNS 记录](https://www.alibabacloud.com/help/en/dns/api-alidns-2015-01-09-adddomainrecord)
- 先发布站点，再在项目的「域名」中选择目标、输入域名、选择 DNS 区域并确认。Vercel 支持根域名和子域名。Cloudflare Pages 的外部 DNS 自动配置适用于子域名。Cloudflare Workers 自定义域名由同一 Cloudflare 账户的区域负责添加解析。 [Vercel 域名](https://vercel.com/docs/domains/set-up-custom-domain) · [Pages 域名](https://developers.cloudflare.com/pages/configuration/custom-domains/) · [Workers 域名](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)
- 已有一致的记录会复用，冲突会提示手动核对。Vercel 在 Cloudflare 的解析记录使用「仅 DNS」。写入未确认时可以用相同域名重新提交，平台会先读现有记录。最后点「验证域名」查看域名和 HTTPS 状态。默认地址无法验证时，生产发布可用已绑定且内容匹配的自定义域名完成验证。解绑托管域名后，如需移除 DNS 记录，请到权威 DNS 控制台管理。

## GitHub 静态产物同步

在「项目 → 新建项目」选择 VitePress 或 VuePress。预设按仓库根目录的 npm 或 pnpm 锁文件安装依赖，并构建 `docs/` 下的文档。VitePress 默认产物目录为 `docs/.vitepress/dist`，VuePress 为 `docs/.vuepress/dist`。将下载的工作流提交到源码分支的 `.github/workflows/560-docs.yml`。如使用其他源码目录、产物目录或构建命令，先修改生成的工作流。 [VitePress 部署文档](https://vitepress.dev/guide/deploy) · [VuePress 部署文档](https://v2.vuepress.vuejs.org/guide/deployment.html)

工作流在构建成功后把静态文件提交到独立产物分支，默认命名为 `560-docs/<项目标识>`。启用自动同步时选择正式发布的托管账户并输入项目标识。平台读取产物分支的仓库根目录，已有内容会在下一次轮询时同步。首次配置请使用专供此工作流的新分支。工作流成功后可以等待下一轮轮询，也可以在项目的「GitHub」页签点「立即同步」。通过独立域名的根路径提供站点时，将文档站的 `base` 设为 `/`。

在项目详情先添加托管目标，再打开「GitHub」填写仓库所有者、仓库、分支或标签和包含 `index.html` 的静态目录。GitHub Pages 项目可填写 `gh-pages` 分支。需要构建的仓库可用 GitHub Actions 产出静态文件并提交到发布分支，发布平台只读取配置的静态目录。

公开仓库可以留空令牌。私有仓库通过表单配置限定到该仓库的 fine-grained token，仓库权限选择 `Contents: Read-only`。令牌保存在服务端的加密配置中。服务端需要能够访问 `api.github.com` 和 `codeload.github.com`。公开仓库较多时也可配置只读令牌，避免多个轮询任务共用出口 IP 的匿名额度。 [GitHub REST API 速率限制](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)

「立即同步」按当前 Git 引用读取提交和产物，并在项目中生成版本及发布记录。开启自动同步后平台约每 5 分钟检查一次提交，未变化的版本会跳过。正式发布需在保存时输入项目标识确认。托管结果和 HTTPS 检查在发布记录查看。

## 腾讯云 CloudBase 外部后端

在「新建项目」中展开「关联腾讯云 CloudBase」，填写预览或正式环境的公网 HTTPS API 地址。已有项目打开「外部后端」页签可编辑或清空地址。两个环境独立保存各自的测试时间和结果，修改一方地址会清除该环境的旧结果。 [CloudBase HTTP 访问服务](https://docs.cloudbase.net/service/access-cloud-function) · [CloudBase 自定义域名](https://docs.cloudbase.net/service/custom-domain)

保存后按环境测试。平台从服务端发起 HTTPS HEAD 请求，`2xx` 表示已连通，`401` 和 `403` 表示请求已到达且需要认证，其他 HTTP 响应会显示状态码。建议使用支持 HEAD 的健康检查路径。前端构建时按项目环境设置实际请求的 API 地址，前端与 API 跨域时由后端设置允许的站点来源。

## GitHub 仓库存档

工作空间管理员在项目详情的「GitHub → 归档到 GitHub」选定已保存的版本、个人或组织所有者及仓库名称，即可创建仓库并提交静态文件。默认为私有。选择公开时输入完整的 `所有者/仓库` 确认可见性。后续版本可提交到已关联仓库并保留 Git 历史。结果待确认时，使用同一仓库和版本重试，以远程提交核对结果。

使用能够创建目标仓库、写入 `Contents` 的 GitHub 令牌。fine-grained token 的仓库范围需要覆盖新仓库。令牌只用于这次操作。API 服务需要安装 Git 2.47 或更新版本，并可访问 `api.github.com` 和 `github.com`。Compose 的 API 镜像已包含 Git。 [GitHub 仓库 API](https://docs.github.com/en/rest/repos/repos) · [细粒度 Token 权限](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens)

## 跨平台迁移

在项目的「迁移」中选择已验证的旧站和新的托管账户。平台用同一不可变版本创建新目标发布，并显示旧站和新站的地址与记录。等待新站通过 HTTPS 校验后，可确认迁移完成。若使用正式域名，先在「域名」中完成单独授权的绑定与解析操作，重新核验新目标 DNS 和 HTTPS，再填入确认域名。旧站部署保留，后续停用或解绑单独确认。

## Docker Compose

`docker-compose.yml` 提供数据库、Redis、迁移、API、Worker 和 Web。Web 与 API 的宿主机端口仅绑定回环地址。API 与 Worker 共享作业产物存储，Worker 可访问获授权的托管服务。生产由宿主机的 Nginx 提供公网入口。

### 一键部署

部署包包含项目源码、依赖锁文件和 Compose 配置。在可访问镜像仓库、Debian 软件源及 npm 仓库的 Linux 服务器解压。准备 Docker Engine、支持 `up --wait-timeout` 的 Docker Compose、curl 和 OpenSSL。进入解压目录后运行脚本。

```bash
sudo bash deploy.sh
```

首次运行输入控制台 HTTPS Origin（如 `https://deploy.example.com`）和管理员邮箱。脚本生成数据库密码、应用密钥和管理员初始密码，以仅当前用户可读写的权限保存到 `/etc/560deploy/compose.env`。初始密码保存在其中的 `BOOTSTRAP_PASSWORD`，完成首次登录验收后清除该配置并重建 API 容器。

也可以通过 `--origin` 和 `--admin-email` 提供首次配置。使用已有配置时，直接运行脚本或通过 `--env-file /path/to/compose.env` 指定文件，配置文件需放在源码目录之外。脚本使用项目目录下的 `docker-compose.override.yml`（如有），适合注入现有的自定义服务配置。

Compose 项目名默认为 `560deploy`，安装在不同目录时仍会选择同一组数据卷。升级既有实例前做好备份，沿用原配置文件和原 Compose 项目名。已有实例名称不同则通过 `--project-name` 指定。如果项目已有容器或卷而原配置文件缺失，脚本会停止并提示恢复原配置。

脚本先校验 Compose 配置并构建镜像，再启动服务，由迁移容器完成数据库迁移，最后验证本机 Web、API、PostgreSQL、Redis 和发布 Worker。公网入口需要使用已配置的 DNS 和 Nginx 证书。[Nginx 与 HTTPS](#nginx-与-https)

### 手动部署

在机密管理提供的 `/etc/560deploy/compose.env` 中设置 `POSTGRES_PASSWORD`、`PUBLIC_ORIGIN`、`APP_KEY` 和首次登录所需变量。按需选择 `STORAGE_DRIVER=s3` 并配置存储变量。项目目录执行以下命令。

```bash
docker compose --env-file /etc/560deploy/compose.env config --quiet
docker compose --env-file /etc/560deploy/compose.env up --build --detach --wait
docker compose --env-file /etc/560deploy/compose.env ps
curl --fail --silent --show-error http://127.0.0.1:4000/api/v1/system/health
curl --fail --silent --show-error http://127.0.0.1:3000/ --output /dev/null
```

数据库就绪后迁移容器执行一次 `prisma migrate deploy`。API 和 Worker 等待数据库迁移成功和 Redis 可用，Web 等待 API 健康。 `migrate` 正常完成后显示退出码 0。健康检查响应中 `database`、`redis` 和 `worker` 为 `true` 表示数据库、Redis 和 Worker 心跳可用。发布目标的真实可访问性由托管平台和 HTTPS 探针确认。 [Compose 服务依赖](https://docs.docker.com/compose/how-tos/startup-order/)

升级前保留一致性备份，检查迁移和运行镜像，再在维护窗口执行上述构建及启动命令。观察 API 健康和 Worker 心跳，查询升级前的未完成作业，再运行一条授权测试发布。回滚应用版本前确认数据库 schema 与历史应用版本兼容。

## Debian 13 非容器安装

1. 在 Debian 13 配置 PostgreSQL 17、Redis 与 Nginx，并安装 Git 供仓库存档使用。数据库和 Redis 监听回环地址或专用网络。为 PostgreSQL 建立独立角色和数据库，为 Redis 启用 AOF 和 `maxmemory-policy noeviction`。
2. 将经校验的 Node.js 24.14.0 安装到 `/opt/560deploy-node`，将仓库部署到 `/opt/560deploy`。由管理员运行 `/opt/560deploy-node/bin/corepack enable`，设置 `COREPACK_HOME=/opt/560deploy-corepack` 并执行 `corepack install --global pnpm@10.13.1`。保持 Corepack 缓存可由服务账户读取。
3. 建立无登录权限的 `560deploy` 系统用户和同名组。将 `/var/lib/560deploy` 设为该用户拥有的运行目录，权限 `0700`。准备 root 拥有、权限 `0600` 的 `/etc/560deploy/common.env`。设置 `NODE_ENV=production`、数据库/Redis 连接、HTTPS Origin、`API_HOST=127.0.0.1`、`API_PORT=4000`、存储和应用密钥。首次管理员凭证单独置于 `/etc/560deploy/bootstrap.env`。
4. 在应用目录使用构建用户运行 `pnpm install --frozen-lockfile`、`pnpm db:generate` 和 `API_ORIGIN=http://127.0.0.1:4000 pnpm --filter @560/web build`。启用前确保服务用户可读应用文件和依赖。
5. 将 Next 独立产物和静态文件复制到 Web 运行目录，授予服务账户访问和写入缓存的权限。以下命令在仓库根目录运行。

```bash
standalone=apps/web/.next/standalone
web_runtime=/var/lib/560deploy/web
app_path=.
if test -f "$standalone/apps/web/server.js"; then app_path=apps/web; fi
sudo install -d -m 0700 -o 560deploy -g 560deploy "$web_runtime"
sudo cp -a "$standalone/." "$web_runtime/"
sudo install -d "$web_runtime/$app_path/.next"
sudo cp -a apps/web/.next/static "$web_runtime/$app_path/.next/"
if test -d apps/web/public; then sudo cp -a apps/web/public "$web_runtime/$app_path/"; fi
sudo chown -R 560deploy:560deploy "$web_runtime"
```

6. 安装仓库 `docker/systemd/` 的单元文件到 `/etc/systemd/system/`，运行 `systemctl daemon-reload`，启用并启动 `560deploy-api`、`560deploy-worker` 和 `560deploy-web`。 `560deploy-migrate` 由 API 和 Worker 依赖启动。复用上文的回环健康检查。

升级时停止相应服务，安装新构建，显式重启 `560deploy-migrate` 后启动 API、Worker 和 Web。通过 `journalctl -u 560deploy-worker -n 100` 查看日志，按磁盘容量配置 journald 保留时长。

## Nginx 与 HTTPS

用已授权并签发证书的域名填写 [站点配置](../docker/nginx/560deploy.conf)，替换主机名和证书路径，使其与 `PUBLIC_ORIGIN` 一致。启用站点前执行 `nginx -t`，随后重载 Nginx。连接测试用浏览器登录真实 HTTPS Origin，确认 API 与 Web 同源、SSE 持续接收日志和认证 Cookie 带 Secure 属性。代理保留 256 MiB 的上传上限，登录和 API 分别限速。

## 备份、恢复和故障处理

- 写入一致性备份前暂停 API 与 Worker，等待正在执行的任务记录状态。用 PostgreSQL `pg_dump -Fc` 导出数据库，给本地存储卷制作文件备份，或为私有 R2 启用相应的保留与独立备份策略。应用密钥按版本独立加密备份。记录数据库快照时间和产物备份对象清单。
- 恢复演练使用隔离的数据库、存储和凭证。先恢复数据库、对应的对象键和密钥，然后应用迁移。启动控制台并用一条旧版本的原件哈希验证恢复。启动 Worker 前检查遗留队列并确认环境对应的远程账户，避免演练触及正式目标。
- Redis 重启后检查数据库待入队记录和 Worker 心跳。对处于 `UNKNOWN` 的发布以远程项目、版本、部署 ID 或关联标记对账。恢复验证应记录前后状态、实际 HTTP 结果和服务商返回证据。
- 定期检查数据库容量、Redis 延迟、积压任务量、存储空间和 Worker 错误率。Compose 默认保留 5 个最多 10 MiB 的日志分片。运维日志和事故记录仅保存脱敏信息。
- 外接通知可订阅已验证的 `deployment.success` 事件，接收端按投递 ID 去重并验证签名。 [Webhook 接入](DEVELOPERS.md#webhook)
- 内容举报处理先核对项目归属、发布目标和实际 URL，保存相关审计及产物版本。暂停发布权限，按账户授权联系服务商或执行已确认的下架操作，复查原 URL 和关联域名。

Docker 和 Debian 13 运行、证书更新、备份还原与真实第三方写入需在相应的验收环境记录执行结果。

## 工作空间迁移

1. 使用工作空间管理员登录源站，在「托管账户 → 导入导出」下载账户备份。备份包含工作空间自有账户的配置和 API 密钥，使用独立口令加密。
2. 在「项目 → 导入导出」下载工作空间项目备份，也可在项目详情导出单个项目。单文件上限 1 GB，批量文件超限时可逐个导出。反向代理需允许相应的上传大小和超时。
3. 在新服务器的目标工作空间，先导入账户备份，再导入项目备份。两个备份分别使用各自的导出口令。平台按迁移标识和托管平台账户范围匹配账户，并用目标服务器的应用密钥重新加密凭证。导入后可在托管账户页验证连接。
4. 在项目列表检查状态，进入项目核对版本、托管目标和访问地址。导入恢复原托管资源 ID、访问地址、域名和已保存的状态。导入过程只写入目标服务器的数据库和文件存储。

再次导入同一备份会匹配已恢复的实体。共享账户的密钥由所属工作空间的管理员导出。项目备份覆盖静态版本和原文件、发布记录、域名以及外部后端地址。GitHub 连接和工作流密钥、工作空间成员、SSO、DNS 账户配置属于服务器或工作空间设置，需要在目标服务器配置。备份文件和口令应分别保管。

有远程写入凭据的暂时未确认发布会由后台自动核对，常规轮询后以更长间隔继续核对至提交后 24 小时。Vercel 首次发布若由平台分配到正式环境，发布记录保留原请求模式和实际环境。发布成功仍需通过远程 ID、归属、访问地址和 HTTPS 入口内容核验。

## 统一发布地址

控制台域名继续由 PUBLIC_ORIGIN 指定。新部署会在项目首次正式发布时自动分配稳定路径，也可以在发布向导指定路径。已有项目可在「项目 → 域名 → 统一访问地址」分配或修改路径，并选择让旧路径跳转。所选路径在整套平台内唯一。发布后访问地址只显示已经通过托管平台和 HTTPS 核验的最新正式版本。预览发布沿用原有预览机制。项目备份会保留路径和历史跳转。

- 统一发布域名留空时，4–12 位纯小写字母或数字的路径直接使用控制台域名根路径，例如 `https://demo.560e.com/a7k2m/`。其他旧路径仍可通过 `/p/` 访问。控制台域名下的项目文档使用 CSP 沙箱。
- 在「系统设置 → 站点与域名 → 发布短码规则」可设置 4–12 位短码，字符可选小写字母和数字、仅小写字母或仅数字。默认使用 5 位小写字母和数字。勾选「同时更新现有项目地址」后，系统会重新生成不符合规则的统一地址，包括手动配置的路径。旧地址会保留跳转，并传递子路径和查询参数。此操作使用现有产物，无需在托管平台重新发布。
- 可将发布域名和控制台域名解析到同一台服务器。在「系统设置 → 统一发布域名」填写发布域名。用 [发布域名虚拟主机示例](../docker/nginx/public-sites.example.conf) 配好同名 Nginx HTTPS 站点。代理保留原请求 Host，并把所有路径转入公开文件网关。使用 CDN 时，源站 Host 同样设置为发布域名。
- 用户访问统一地址时，平台直接从本地或 S3 兼容的产物存储读取已发布版本。旧版本仍可回滚。VitePress、VuePress 和使用绝对资源路径的项目需要按实际地址的路径，例如 /lighthouse/ 或 /p/lighthouse/，配置构建的 base。
- 生产启用独立域名前，在授权的 DNS 面板配置一次解析并签发证书。先核验域名 HTTPS，再发布包含图片、脚本和深层页面的测试站点，并确认发布域名上的 /api/v1/auth/session 返回 404。
