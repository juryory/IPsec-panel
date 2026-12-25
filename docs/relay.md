# Relay 双协议控制台

[部署独立网关与实机联调](cloud.md)

## 选择入口

- **云端管理模式**　请按 [Web 部署指南](cloud.md) 安装。管理员可使用「接入配置」和「网关管理」操作本机网关。单独启动观察进程不会开启这个权限。
- **交互预览**　直接打开 `public/relay/index.html`。拓扑、权限、延迟、流量和事件均为示例，不访问生产 API。可导出并重新导入无密钥的 JSON 规划。文件包含内网信息，请保存在私有目录。
- **独立观察模式**　使用下方的 `npm run observe`。登录后进入 `/relay/console.html`。可以查看采集结果、核对冲突、保存草案。采集失败时显示缺失状态，不会用演示数据填充。
- **原管理服务**　使用原面板导航中的 Relay 双协议控制台进入同一页面。此时会读取已登记的站点和成员，并在原面板数据库中保存草案。原服务的启动、保存配置和重载仍会操作系统和 VPN。Relay 草案不会自动应用到原服务。

## 独立观察模式

使用 Node.js 22.13+，在单独的工作目录中以普通用户运行。仅查看规划时可省略状态文件变量。

```sh
npm ci --ignore-scripts
OPENVPN_STATUS_FILE=/path/to/server.status npm run observe
```

浏览器打开 `http://127.0.0.1:18089/`。仅监听本机，远程查看可通过 SSH 端口转发。默认管理员为 `juryory`，首次生成的密码保存在 `~/.local/share/relay-observer/initial-password.txt`。观察模式跳过项目的 `.env`，使用进程环境变量。可通过 `RELAY_PORT`、`RELAY_DATA_DIR` 调整端口和独立数据目录。首次启动可指定 `RELAY_ADMIN_USER` 和 `RELAY_ADMIN_PASSWORD`。请勿与管理服务共用数据目录。

观察进程单独保存登录会话、采集记录和草案，不下发 VPN 配置、不配置防火墙、不调用启动同步或定时重载。原 VPN 管理接口在该进程中关闭，仍可修改面板密码和管理只读用户。两种模式的草案可通过 JSON 转移。重新导入或从数据库载入时会清除人工确认项。两个窗口同时保存会触发版本冲突，请先导出本地输入，再刷新核对。

- **IPsec**　通过 `VICI_SOCKET` 读取 strongSwan 的 SA 列表，默认每 30 秒采集一次。站点按 `site-*` 命名识别，成员从 `rw-eap` 和 `rw-cert` 识别。未登记的活动站点只标记为已发现，无法确定其应有保护范围。VICI 是管理套接字，仅在受信环境使用已有权限，不要为面板放宽套接字权限。
- **OpenVPN**　`OPENVPN_STATUS_FILE` 指向本机可读的 v2 或 v3 服务端状态文件绝对路径。仅接受完整的普通文件，最大 2 MiB。超过 180 秒的快照不展示旧会话或路由。当前只核对 IPv4。未出现在快照里的离线站点、静态 CCD、系统路由和 NAT 规则仍需另行核实。
- **接入配置**　检查当前已安装的选择器和 OpenVPN 报告的路由。管理服务还检查原数据库中的地址池和站点。隔离测试和正式切换分别提供三步 ER3208G3-X 指南、strongSwan 草案与路由路径。选择器匹配或没有告警都不能证明业务已通。

## 本地检查与生成

使用 Node.js 22.13+，无需第三方依赖。测试和检查均不会加载服务端或修改系统路由。

```sh
node --test test/relay.test.js
node scripts/relay.js /private/relay-plan.json
```

检查退出码 0 表示字段及人工确认齐全，2 表示仍有待确认项，1 表示输入或运行错误。复查实际网段、设备所有权、测试地址与生产回程后，才在隔离的 Linux 环境按需运行下列离线生成命令。

```sh
node scripts/relay.js /private/relay-plan.json --prepare /private/relay-review
```

目标必须是私有父目录下的全新目录。每次生成独立随机 PSK，避免重复生成导致两端不一致。目录权限 0700，三个文件权限 0600。仅 swanctl.conf 含 PSK，严禁上传到 Git、网站或日志。H3C.txt 和 routes.json 用于核对。程序不自动安装、启动、下发或覆盖。不要同时加载身份相同的测试和正式连接。

## 试点与验收

1. 导出 H3C、爱快与云端原配置。保留旧 OpenVPN 站点、证书和回程。先确认导播机到 LinkPi 的实际出接口和 SRT 指标，测试避开直播窗口。
2. 选隔离的云端实例或网络命名空间。核实 UDP 500/4500 到达测试端，云端测试 /32 已绑定、办公室测试 /32 专用且有回程。单主机选择器仅缩小范围，不能保证同机隔离。strongSwan 默认安装路由，需检查策略路由和表 220。不要修改现有系统默认路由。
3. 比对两侧身份和 PSK。检查 IKEv2、已安装的 CHILD_SA 与实际协商网段、双向流量、一次 CHILD_SA 换钥和掉线重建。UP 不能证明终端可达。多个选择器可能被设备收窄，逐一验收家庭、员工与拒绝路径。
4. 正式切换前分别检查办公网旧 route / iroute、客户端推送、家庭源地址是否被转换、办公网网关回程及云端 IP 转发。配置 VPN 流量 NAT 豁免，按授权的来源、目的与服务放行，其他默认拒绝。核查 OpenVPN client-to-client 和 DCO 的实际转发路径。仅移除旧客户端对办公网的所有权，保留远程客户端需要的办公网路径。演播室独立接入，禁止在办公 IPsec 选择器或办公端下发路由中加入直连演播室网段。
5. 在维护窗口切换并复测。若 SRT 流量偏离本地、远程回程异常、未授权访问成功或换钥失败，停止新连接，恢复快照中的云端和网关路由、旧站点与访问控制，复核收流。稳定前保留旧设备。

## 已知边界

- 规划器检查输入的 IPv4 网段和人工确认，无法发现未提供的路由、ACL 或 DNS 结果。生成物不含 OpenVPN CCD、证书、iptables 或内核路由。现场配置和双 WAN 故障切换尚未验证。
- 原面板在网络配置报错后停止加载新连接并报告失败，已发生的防火墙改动不自动回滚。旧的 IKEv1 兼容设置仍在原部署文件中，独立规划器只生成 IKEv2。

参考 [strongSwan 路由设置](https://docs.strongswan.org/docs/latest/config/strongswanConf.html)、[IKEv2 换钥](https://docs.strongswan.org/docs/latest/config/rekeying.html)、[H3C ER G3 用户手册](https://www.h3c.com/cn/d_202504/2402243_30005_0.htm) 和 [OpenVPN 2.6 手册](https://openvpn.net/community-docs/community-articles/openvpn-2-6-manual/)。
