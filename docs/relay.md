# Relay 组网预览

此分支保留原面板。要试用交互稿，直接打开 `public/relay/index.html`，无需安装、管理员权限或服务器。原面板导航也有入口。网页内的站点、权限、延迟、流量、事件均为模拟，改动仅保留到刷新。页面不读取密码，不调用生产 API。

## 两个独立入口

- Relay 规划器是离线工具。选择隔离测试或正式切换，预览三步 ER3208G3-X 指南、strongSwan 连接草案与路由路径。JSON 导出可暂存尚未完成的计划，不含 PSK，但含内部网络信息，请保存在私有目录。
- 旧面板仍按原数据库和全局互通规则配置。新增 ER 默认停用，并建议 WAN1、IKEv2、strong。该组合复用三步指南。旧面板的保存、启动和重载仍会写入系统，请勿用它试填或在现网直接运行安装脚本。其拓扑并不会自动读取 Relay 计划。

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
