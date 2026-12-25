# Relay 云端部署与 H3C ER3208G3-X 联调

目标是先让分支通过 WAN1 主动连接公网 strongSwan，验证两台主机之间的 IKEv2/IPsec。试点不接管办公网，不启用系统转发，不改 WAN2、直播直连、既有 OpenVPN 配置或默认路由。选择器与路由由 Linux 和 H3C 实际协商决定，仍需观察原业务。

## 1. 云服务器

建议新建一台有公网 IPv4、可用 systemd 和内核 XFRM 的 Debian 12 虚拟机。安装脚本也接受 Debian 13、Ubuntu 24.04，支持 amd64 和 arm64。需要 root 及可正常使用的 iptables、iproute2 和软件源。不支持普通无特权容器。脚本会安装软件包、服务和独立的 Node 22 运行时。不要在已有 IPsec 实例或安装了原面板的机器上执行。

- 保留管理 SSH 通道。在云安全组允许来自分支出口的 UDP 500 和 UDP 4500。出口地址可能变化时单独规划来源范围。公网无需开放控制台端口。
- 管理员默认名为 `juryory`。如有私有初始化文件，通过 SSH 文件传输放到服务器的 `/root/relay-admin.json`，权限设为 0600。文件包含加盐 scrypt 哈希，请按凭据保管。首次安装不提供此文件时生成独立随机密码，保存在 `/var/lib/relay-console/initial-password.txt`。不允许通过 Git 分发初始口令。
- 首次联调请保留旧站点和旁路由。若旧云机已有办公网路由，试点会拒绝覆盖，即使只测试其中一个地址。不要为了通过检查临时删除直播或远程管理所需路由。

```bash
git clone --single-branch --branch refactor/hybrid-vpn-console https://github.com/juryory/IPsec-panel.git
cd IPsec-panel
sudo bash scripts/install-relay.sh --admin-file /root/relay-admin.json
sudo relayctl status
```

使用随机初始密码时去掉 `--admin-file` 及其参数。可加 `--cn` 使用国内镜像。启动后预期为 `idle`，此时还没有加载隧道。已有数据库不会被初始化文件重置。首次登录后修改管理员密码，并移除云端临时导入文件。升级前备份两个私有数据目录，确认维护窗口后在新版本目录运行同一安装脚本，不带初始化文件。

在管理电脑打开 SSH 转发，保持窗口运行。将示例中的登录名和域名换成实际值。

```bash
ssh -N -L 127.0.0.1:18089:127.0.0.1:18089 user@cloud.example.com
```

浏览器打开 [本机控制台](http://127.0.0.1:18089/)。右上角「账号管理」可修改管理员密码、创建或移除只读用户。只读用户可查看运行状态，包括内网地址及会话，不能查看草案和管理设置。移除用户立即注销对应会话。面板账号与 VPN 使用者的认证分开，修改管理员密码会注销所有面板会话。

## 2. 生成试点计划

登录后选择「接入配置 → 隔离测试」。实际云端地址、办公网、演播室网、OpenVPN 地址池、家庭网段均要核对。选一台不用来直播且默认网关为 H3C 的电脑。为它固定测试 IP，在主机防火墙单独允许来自云端测试 IP 的 ICMP 回显。选一个与现网、云 VPC、VPN、容器均不冲突的私网 IP 作为云端探测地址。网关自动在 lo 上绑定这一地址，掩码为 /32。

本端与对端身份选两个不同的 FQDN，身份和对端公网地址是不同字段。填入旧旁路由 IP 以免误选。核实隔离后勾选确认并**导出规划**。保存草案和重新导入会清除人工确认，需要重新核对再导出。将最新 JSON 通过 SSH 文件传输放到云端私有路径。也可在云端运行 `sudo relayctl template` 查看所有字段，但不能直接套用示例地址。

```bash
sudo relayctl check /root/relay-plan.json
sudo relayctl up /root/relay-plan.json
sudo relayctl guide
sudo relayctl psk
```

`check` 只读核对参数、VICI 清单、路由、策略和基础防火墙能力，无法外部探测云安全组。确认返回的 office 和 cloud 各只有一个 /32 地址后再运行 `up`。它再次预检、生成单独 PSK、安装有唯一标记的规则，并通过 VICI 加载这一条连接。密钥只在管理员交互终端展示，勿将输出贴到工单、日志或聊天。不要同时使用离线生成器，它生成的 PSK 与此次部署不同。

## 3. H3C 侧

以 `relayctl guide` 的本次输出为准。修改前导出原配置，保留原有双 WAN 主备顺序。

| 页面 | 需核对的字段 |
| --- | --- |
| 基础信息 | IPv4、WAN1、分支节点，公网对端地址，独立 PSK，保护协议 IP。本端为办公测试电脑 /32，对端为云端探测地址 /32。若分开填掩码，使用 255.255.255.255。|
| IKE | V2、双方 FQDN，按指南填写身份，不填 strongSwan 的前缀 @。DPD 开启，SHA256、AES-CBC-256、DH group 14，86400 秒。|
| IPsec | ESP、SHA256、AES-CBC-256、隧道模式、PFS Group_14，3600 秒，自协商。|

若固件不支持单主机掩码，请停止并核对版本，不要直接扩大到办公网。核对 H3C 出站 NAT 豁免仅覆盖这对地址。保护流内不加入直连演播室网段。WAN1 断线时不会自动创建第二条 WAN2 IPsec 配置。

## 4. 验收与诊断

```bash
sudo relayctl status
sudo relayctl doctor
sudo relayctl probe
sudo relayctl rekey
sudo relayctl status
sudo relayctl probe
```

- `loaded` 表示配置和密钥已加载。`network` 检查本工具管理的规则及探测地址是否存在。两者都不证明协商成功。
- `phase` 依次区分 waiting、identity、ike、selectors 和 installed。只有双方身份正确、子隧道为 ESP 隧道且覆盖所需网段时才判为 installed。检查实际算法、封装和两端计数。
- 从测试电脑 ping 云端探测地址。云端的 `probe` 仅允许试点固定地址探测。只有收到回应且同一子隧道两个方向的计数均增加才返回 `verified: true`。若碰到换钥，待稳定后重试。
- `rekey` 只是请求换钥。等到新的子隧道编号出现，旧的消失，再复测。关闭并重新开启 H3C 测试策略，确认能主动重连。另行核对直播本地收流、原 VPN 和管理路径。
- `doctor` 对最近 15 分钟的服务日志进行分类，详细日志可在云端查看 `sudo journalctl -u strongswan.service -n 100`。没有协商记录时先查公网地址、云安全组和 WAN1。只有 IKE 时查 ESP、PFS 和掩码。计数单向时查主机防火墙、NAT、测试机网关和回程。
- 面板状态由 `relay-status.timer` 每 15 秒采集。过期或失败会标明不可用。后台查看 `systemctl status relay-gateway relay-status.timer relay-console`。面板停止不卸载已建立的 VPN。

## 5. 回退

先停用 H3C 新建的测试策略，然后执行 `sudo relayctl down`。该命令卸载本实例的配置和密钥，终止匹配的 SA，移除探测地址及已标记规则，删除当前状态。再次执行 up 会产生新的 PSK，务必同步 H3C。清理未完成会保留记录，恢复 strongSwan 后重试 down。down 不卸载系统软件包或更改云安全组。不要手动删除 `/var/lib/relay-gateway/current.json`，不要混用全量 swanctl 重载或旧面板安装脚本。

## 6. 后续正式切换

**试点通过前请停在上一步。** 正式模式依赖同机已有的受管 OpenVPN 服务、固定地址分配和可核实的回程。本安装程序不创建 OpenVPN 服务，不修改现有 CCD、route、iroute、客户端推送或演播室设备。独立试点云机与原 OpenVPN 云机不会自动相连。

1. 在维护窗口备份配置并保留其他管理通道。解除旧办公站点路由所有权，核对 OpenVPN 转发、客户端隔离、地址防冒用、H3C NAT 豁免、内核 IPv4 转发及回程。演播室继续走独立入口。对使用动态地址或不能保证来源绑定的客户端，不应使用按 IP 授权的规则。
2. 先停止试点，导出正式模式规划，并另备私有授权清单。网关要求 tun 数字接口及 OpenVPN v2/v3 完整状态文件。只允许按来源单 IP、目的单 IP、端口逐条授权。ICMP 仅回显，port 为 null。示例地址均需替换。

```json
{
  "interface": "tun0",
  "statusFile": "/run/openvpn/server.status",
  "rules": [
    {"from":"10.8.0.9","to":"10.20.1.10","protocol":"tcp","port":443}
  ]
}
```

3. 运行 `sudo relayctl check /root/relay-plan.json /root/relay-access.json`，复核后使用相同参数执行 up。正式模式会拦截未授权的办公网转发和云主机直发办公网的流量。不要用于共享其他办公网络业务的主机。必须独立检查其他防火墙、转发链和规则优先级。
4. 在家庭和成员设备分别测试允许及拒绝的目标。确认两端协商范围没有被收窄。回退时先停新策略并 down，再按备份恢复原路由、旧站点和权限。确认稳定前保留旧设备。

参考 [strongSwan 安装](https://docs.strongswan.org/docs/latest/install/install.html)、[配置字段](https://docs.strongswan.org/docs/latest/swanctl/swanctlConf.html)、[VICI 接口](https://github.com/strongswan/strongswan/blob/5.9.8/src/libcharon/plugins/vici/README.md) 和 [转发与 NAT](https://docs.strongswan.org/docs/latest/howtos/forwarding.html)。
