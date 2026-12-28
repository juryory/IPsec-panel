# Relay 3.1 · Docker Compose 安装与网页升级

本分支的默认 Compose 文件运行新版 Relay。面板管理员可以在网页检查、安装和回退应用版本。原 IPsec Panel 的单容器部署已单独保留在 `docker-compose.legacy.yml`。

## 1. 准备云服务器

建议使用独立的 Debian 12 或 Ubuntu 24.04 Linux 虚拟机，安装本机 Docker Engine、Compose v2.24+、Git、Bash、iproute2。宿主机需支持内核 XFRM 和 iptables 的 policy 匹配。请使用常规 Linux Docker Engine，勿使用 rootless、用户命名空间重映射、Docker Desktop 或普通共享容器。主机上不得有其他 IPsec 实例。网关使用宿主网络，部署真实隧道会改变这台主机上的路由、防火墙和 XFRM 状态。

- 在云安全组和主机防火墙按需放行分支出口的 UDP 500、4500。使用内置域名 HTTPS 时，解析域名并预留 TCP 80、443。使用 IP 时只需对可信管理端开放 443。请勿对公网开放 18089。
- 保留 SSH 或云厂商救援入口。首次联调继续保留原 OpenVPN、旧旁路由和 WAN2 本地业务路径。
- 通过可信渠道把初始化文件放入 `/root/relay-admin.json`，权限 0600，放在源码目录外。默认用户名为 `juryory`。如果改用随机密码，可省略 `--admin-file` 和路径，脚本会在安装终端显示初始凭据。

## 2. 首次安装

把域名换成管理面板的实际域名。它可以与 VPN 连接地址不同。

```bash
git clone --branch refactor/hybrid-vpn-console --single-branch https://github.com/juryory/IPsec-panel.git
cd IPsec-panel
sudo bash scripts/install-compose.sh --domain vpn.example.com --admin-file /root/relay-admin.json
```

安装器生成私有 `.env`，构建镜像，把初始化文件经标准输入传入一次性容器，启动服务并检查 Web 到网关和升级服务的连接。它不会在 Docker 构建上下文、镜像或环境变量中存储初始密码。已有管理员不会被初始化文件覆盖。

| 选择 | 首次安装参数 | 处理方式 |
| --- | --- | --- |
| 独立管理域名 | `--domain vpn.example.com` | 自动启用 Caddy，申请和续期公开证书 |
| 仅有公网 IPv4 | `--https-ip 203.0.113.8` | 使用内部 CA，安装后取回项目目录中的 `relay-ca.crt`，通过可信渠道核验并在管理设备上信任。不要导出 CA 私钥或忽略浏览器告警 |
| 宝塔或 Nginx | `--proxy-domain vpn.example.com` | 复用已有 HTTPS 代理，不启动 Caddy |
| 同机 OpenVPN | `--openvpn-status-dir /run/openvpn-server` | 额外指定仅含状态快照的目录，按只读方式挂载。不要挂载含密钥和客户端配置的上级目录 |
| 其他选择 | `--legacy-iptables` 或 `--cn` | 前者用于 legacy 后端，默认使用 nft。后者切换 APT 和 npm 镜像，不改变 Docker 镜像和升级来源 |

前三项三选一。使用现有代理时，整站反向代理至 `http://127.0.0.1:18089`，仅允许配置的域名，覆盖转发头，避免信任客户端自行填写的 IP 或协议。Nginx 示例可放在该域名 HTTPS 站点中。

```nginx
location / {
    proxy_pass http://127.0.0.1:18089;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_read_timeout 180s;
}
```

也可以手动在新目录创建 `.env`，写入 `RELAY_HOST=vpn.example.com` 和 `COMPOSE_PROFILES=proxy` 两行，然后运行 `docker compose up -d --build --wait`。该方式不自动导入指定账号文件，首次随机凭据可在安装时用 `docker compose exec relay-web cat /var/lib/relay-console/initial-password.txt` 读取。

## 3. 浏览器验收

1. 打开安装输出的 HTTPS 地址，检查证书和域名，登录后到「账号管理」修改初始密码。移除服务器上临时上传的初始化文件。
2. 在「版本管理」核对 Web 与网关均已就绪。在「网关管理」确认尚未加载配置。初次安装不会直接接管主网。
3. 依照 [站点网关联调步骤](cloud.md#2-通过网页部署隔离测试) 选择隔离测试，确认 WAN1、两端身份和两个单主机 /32。站点网关参数仍通过路由器自己的 Web 页面填写。分别验证回包、换钥、主动重连和本地业务。
4. 正式切换仍要求原 OpenVPN 服务与网关共用宿主机的网络空间、tun 接口可见、IPv4 转发及回程已准备好。面板内选择的状态路径位于 `/run/openvpn-server/`，文件名需包含 status，内容为有效的 OpenVPN v2/v3 快照。不要选择容器网桥中隔离的 tun 接口。保留扩展网直连，网关不替代外部 OpenVPN 管理系统。

## 4. 一键升级与回退

1. 管理员进入「版本管理」，点击「检查更新」。只会检查本仓库最近 50 条 GitHub Releases 中更高版本的正式 `relay-vX.Y.Z` 应用包。开发分支提交、草稿、预发布和旧项目版本不会自动安装。无更新时无需操作。
2. 保存编辑中的草案，避开业务高峰期或正在修改隧道的时段。点击「一键升级」并验证管理员密码。服务只接受本次检查确定的版本和摘要，检查结果 10 分钟内有效。下载、校验和切换由独立服务执行，关掉页面后仍会继续。
3. 切换期间网页会短暂重连。应用升级会重载 Web 与网关控制进程，设计上保持 charon 独立运行。两分钟内没有同时收到 Web 接口和网关 VICI 的就绪信号会自动恢复原版本。健康检查不能证明分支回包正常，仍需在「网关管理」验收。
4. 成功后保留上一个版本。内置 OpenVPN 已启用或有并行网关配置时，面板会阻止手动回退，健康检查失败后的自动恢复仍然有效。其他情况下可在同一页选择「回退」并验证管理员密码。回退切换代码，保留现有数据库、网关配置和密钥，不会撤销用户操作。下载、摘要或运行环境检查失败不会替换活动版本。

安装主机需要能访问 GitHub API、GitHub 及其发布资源下载域名。校验使用 GitHub 返回的 SHA-256，信任边界是该仓库的发布权限。更新服务不接受任意 URL、脚本和镜像名。三个常驻服务均未挂载 Docker 管理接口。网页更新仅覆盖兼容当前依赖、持久化格式和容器启动器的应用版本。Docker Engine、Node.js、strongSwan、代理镜像、依赖树、容器权限和启动器的变更属于基础环境升级，需单独维护。

## 5. 组件与数据

| 服务 | 权限及职责 | 持久化内容 |
| --- | --- | --- |
| relay-web | 普通用户，宿主机仅发布到 127.0.0.1 | web-data 保存账号、会话、草案和统计 |
| relay-gateway | 宿主网络、必要的网络能力，运行 charon 及固定操作接口 | gateway-data 保存当前或暂停的配置与 PSK。control 仅提供内部通信及脱敏状态 |
| relay-updater | 普通用户，无宿主机管理权限，独占应用版本目录的写入权 | releases 保存版本状态、当前应用和回退包 |
| relay-proxy | 可选的 Caddy 入口 | caddy-data、caddy-config 保存证书和代理数据 |

数据卷默认使用 `relay_` 前缀。不要使用会移除卷的清理命令。网页导出的规划不包含凭据，不能替代完整的私有卷备份。维护前应对上述持久卷做一致性备份，并保护其中的密码哈希、预共享密钥和 CA 私钥。控制台失联、宿主机重装、磁盘损坏时需要服务器救援通道。

## 6. 已有部署

- 原版单容器用户继续使用 `docker compose -f docker-compose.legacy.yml` 或 `bash scripts/docker-install.sh --legacy`。保留原项目名、原目录和 `./data`。新版不会自动迁移旧数据库。
- systemd 版 Relay 可通过网页导出规划，在独立 Docker 实例导入。管理员单独初始化，重新部署会生成新 PSK。确认网关连通后再安排旧服务下线。不要在同一台主机同时启动两个 IPsec 实例。
- 宿主镜像更新前请完整备份。使用版本高于现有应用的兼容基础镜像重建整组服务，更新器会选择新的内置版本。请避免手动混搭不同版本的启动器、网关和面板。

## 7. 给版本维护者

本段只用于制作后续版本。使用干净的发布工作树，更新 `package.json` 和锁文件根版本。确保数据库和网关记录可以由前一个版本继续读取。在 Node 22 上运行 `npm ci --ignore-scripts`、`npm test` 和 `npm run release:pack`。最后一条会生成 `relay-app.json.gz` 和摘要。核对包内仅包含预期的 src、public 文件，再将它作为同名附件上传至对应标签的 GitHub 正式 Release，例如版本 3.1.1 对应 `relay-v3.1.1`。必须确保附件提供 GitHub 计算的 SHA-256。无需把发布包或任何私有配置提交到 Git。

镜像中的固定启动器和依赖锁参与兼容性校验。基础环境更新请单独发布和测试。实际发布前还应在独立 Linux 虚拟机上完成镜像构建、容器启动、HTTPS 登录、网关恢复、升级与回退的验收。
