#!/usr/bin/env bash
# First deployment only. No shell access or host agent is required by the updater.
set -euo pipefail
cd "$(dirname "$0")/.."
die(){ echo "$*" >&2; exit 1; }
[[ $(uname -s) = Linux ]] || die '请使用 Linux Docker Engine。'
docker compose version >/dev/null || die '需要 Docker Compose v2。'
docker info >/dev/null || die '无法连接本机 Docker Engine。'
[[ ! -e .env ]] || die '发现已有 .env，请使用全新目录部署，避免覆盖原服务。'
seed='' host='' mode='' cn=0 status='' backend=nft
while (($#)); do
 case "$1" in
  --domain|--https-ip|--proxy-domain) mode=$1;host=$2;shift 2;;
  --admin-file) seed=$(realpath -e "$2");shift 2;;
  --openvpn-status-dir) status=$(realpath -e "$2");shift 2;;
  --legacy-iptables) backend=legacy;shift;;
  --cn) cn=1;shift;;
  *) die '参数支持 --domain、--https-ip、--proxy-domain、--admin-file、--openvpn-status-dir、--legacy-iptables、--cn。';;
 esac
done
[[ -n $host ]] || die '请使用 --domain 管理域名、--https-ip 公网IP 或 --proxy-domain 现有代理域名。'
if [[ $mode == --https-ip ]];then
 [[ $host =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || die 'IPv4 地址有误。'
 IFS=. read -ra fields <<<"$host"
 for field in "${fields[@]}";do ((10#$field<=255)) || die 'IPv4 地址有误。';done
else
 [[ $host =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]] || die '请输入小写域名，不带路径或协议。'
fi
[[ -z $seed || ( -f $seed && -r $seed && $(stat -c %s "$seed") -le 2048 ) ]] || die '初始化文件无效。'
[[ -z $status || ( -d $status && $status =~ ^/[A-Za-z0-9_./-]+$ ) ]] || die '请指定仅含 OpenVPN 状态文件的目录。'
command -v ss >/dev/null || die '请先安装 iproute2。'
[[ -z $(ss -H -lun '( sport = :500 or sport = :4500 )') ]] || die 'UDP 500 或 4500 已被占用，请使用独立主机。'
[[ -z $(ss -H -ltn 'sport = :18089') ]] || die '本机控制台端口 18089 已占用。'
if [[ $mode != --proxy-domain && -n $(ss -H -ltn '( sport = :80 or sport = :443 )') ]]; then
 die '80/443 已占用，已有代理请改用 --proxy-domain。'
fi
umask 077
{
 echo "RELAY_HOST=$host"
 echo "RELAY_IPTABLES=$backend"
 if [[ $mode != --proxy-domain ]];then echo COMPOSE_PROFILES=proxy;fi
 if [[ $mode == --https-ip ]];then echo CADDY_CONFIG=Caddyfile.ip;fi
 if [[ -n $status ]];then echo "OPENVPN_STATUS_DIR=$status";fi
 if ((cn));then echo APT_MIRROR=mirrors.aliyun.com;echo NPM_REGISTRY=https://registry.npmmirror.com;fi
} >.env
docker compose config --quiet
docker compose build
if [[ -n $seed ]];then
 docker compose run --no-deps -T --rm relay-web node docker/seed.js <"$seed"
fi
docker compose up -d --wait --wait-timeout 210
docker compose exec -T relay-web node -e "
  const {call}=require('./src/gateway/bridge');
  Promise.all([call('/channel/control.sock',{action:'inspect'}),call('/releases/manager.sock',{action:'status'})])
    .then(([gateway,updates])=>{if(!gateway.result?.health||!updates.result?.gateway||!updates.result?.web)process.exitCode=1})
    .catch(()=>{process.exitCode=1})
" || die '容器管理通道自检失败，请检查数据卷与服务状态。'
if [[ $mode == --https-ip ]];then
 docker compose cp relay-proxy:/data/caddy/pki/authorities/local/root.crt ./relay-ca.crt
 echo '请通过可信渠道复制并核验 relay-ca.crt，在管理设备上信任该证书。'
fi
if [[ $mode == --proxy-domain ]];then echo '请配置现有 HTTPS 代理指向 127.0.0.1:18089。';fi
if [[ -z $seed ]];then
 echo '新安装的随机凭据仅在本终端显示一次，请及时修改。'
 docker compose exec -T relay-web sh -c 'if test -f /var/lib/relay-console/initial-password.txt;then cat /var/lib/relay-console/initial-password.txt;fi'
fi
echo "Relay · https://$host/"
