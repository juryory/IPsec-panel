#!/bin/bash
# Dedicated systemd gateway. Never run the legacy installer or reload unrelated connections.
set -euo pipefail
umask 022
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
die(){ printf '%s\n' "$*" >&2; exit 1; }
[[ $EUID == 0 && -d /run/systemd/system ]] || die '需要使用 systemd 的云服务器和 root 权限。'
source /etc/os-release
case "$ID:$VERSION_ID" in
  debian:12|debian:13|ubuntu:24.04) ;;
  *) die '请使用 Debian 12/13 或 Ubuntu 24.04。' ;;
esac
root=/opt/relay
src=$(cd "$(dirname "$0")/.." && pwd)
seed=''
domain=''
proxy=''
statusFile=''
mirror=https://nodejs.org/dist
while [[ $# -gt 0 ]]; do
  case "$1" in
    --admin-file) seed=$(realpath -e "$2"); shift 2 ;;
    --domain|--https-ip|--proxy-domain) proxy=$1; domain=$2; shift 2 ;;
    --openvpn-status) statusFile=$(realpath -e "$2"); shift 2 ;;
    --cn) mirror=https://npmmirror.com/mirrors/node; shift ;;
    *) die '支持 --admin-file、--domain、--https-ip、--proxy-domain、--openvpn-status、--cn。' ;;
  esac
done
if [[ -n $proxy ]]; then
  if [[ $proxy == --https-ip ]]; then
    [[ $domain =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || die '请输入 IPv4 地址。'
    IFS=. read -ra octets <<<"$domain"
    for octet in "${octets[@]}"; do ((10#$octet <= 255)) || die 'IP 地址无效。'; done
  else
    [[ $domain =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]] || die '请输入小写域名，不要包含协议、路径或端口。'
  fi
  if [[ $proxy != --proxy-domain && ! -f $root/.relay-caddy ]]; then
    [[ ! -e /etc/caddy/Caddyfile ]] || die '已存在 Caddy，请使用 --proxy-domain 并配置现有代理。'
    if command -v ss >/dev/null && [[ -n $(ss -H -ltn '( sport = :80 or sport = :443 )') ]]; then
      die '80 或 443 端口占用，请使用 --proxy-domain。'
    fi
  fi
fi
if [[ -n $seed ]]; then
  [[ -f $seed && $(stat -c %s "$seed") -le 2048 ]] || die '初始化文件无效。'
  [[ ! -e /var/lib/relay-console/panel.db ]] || die '已有控制台数据，升级时请去掉 --admin-file。'
fi
[[ -z "$seed" || "$seed" != "$src/public/"* ]] || die '初始化文件不能放进 public 目录。'
for svc in ipsec-panel strongswan-starter ipsec; do
  if systemctl is-active --quiet "$svc.service"; then die "发现现有 $svc 服务，请使用独立实例。"; fi
done
if [[ ! -f $root/.relay-install ]]; then
  if command -v ss >/dev/null && [[ -n $(ss -H -lun '( sport = :500 or sport = :4500 )') ]]; then
    die 'UDP 500/4500 已占用，请使用独立实例。'
  fi
  for pkg in strongswan-starter libreswan charon-systemd; do
    if dpkg-query -W -f='${Status}' "$pkg" 2>/dev/null | grep -q 'install ok installed'; then
      die "检测到已有 $pkg，请使用尚未安装 IPsec 服务的云主机。"
    fi
  done
  [[ ! -d /etc/swanctl && ! -e $root && ! -e /usr/local/sbin/relayctl ]] || die '检测到既有网关文件，停止安装。'
  if id relay-console >/dev/null 2>&1; then die '已存在同名系统用户。'; fi
  install -d -m 0755 "$root"
  touch "$root/.relay-install"
fi
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-remove --no-install-recommends ca-certificates curl xz-utils tar \
  charon-systemd strongswan-swanctl libstrongswan-standard-plugins iptables iproute2 iputils-ping util-linux
case "$(dpkg --print-architecture)" in
  amd64) arch=x64 ;; arm64) arch=arm64 ;; *) die '仅支持 amd64 和 arm64。' ;;
esac
tmp=$(mktemp -d "$root/build.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
if [[ ! -x $root/runtime/bin/node ]]; then
  url="$mirror/latest-v22.x"
  curl -fsSL --retry 3 "$url/SHASUMS256.txt" -o "$tmp/sums"
  file=$(awk -v a="$arch" '$2 ~ ("^node-v22[.][0-9]+[.][0-9]+-linux-" a "[.]tar[.]xz$"){print $2;exit}' "$tmp/sums")
  [[ -n $file ]] || die '无法获取 Node 官方包名。'
  curl -fsSL --retry 3 "$url/$file" -o "$tmp/$file"
  (cd "$tmp"; awk -v f="$file" '$2==f' sums | sha256sum -c -)
  mkdir -m 755 "$tmp/runtime"
  tar --no-same-owner -xJf "$tmp/$file" -C "$tmp/runtime" --strip-components=1
  mv "$tmp/runtime" "$root/runtime"
fi
export PATH="$root/runtime/bin:$PATH"
node -e "require('node:sqlite')"
mkdir -p "$tmp/app/scripts"
cp -R "$src"/{package.json,package-lock.json,public,src} "$tmp/app/"
cp "$src/scripts/gateway.js" "$tmp/app/scripts/"
if find "$tmp/app" -type l -print -quit | grep -q .; then die '源码目录不能包含符号链接。'; fi
chmod -R a+rX,go-w "$tmp/app"
if [[ $mirror == https://nodejs.org/dist ]]; then
  sed -i 's#https://registry.npmmirror.com/#https://registry.npmjs.org/#g' "$tmp/app/package-lock.json"
fi
(cd "$tmp/app" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
if ! id relay-console >/dev/null 2>&1; then
  useradd --system --user-group --home-dir /var/lib/relay-console --shell /usr/sbin/nologin relay-console
fi
install -d -m 0700 /var/lib/relay-gateway
install -d -m 0700 -o relay-console -g relay-console /var/lib/relay-console
if [[ -d $root/app ]]; then mv "$root/app" "$tmp/old"; fi
mv "$tmp/app" "$root/app"
install -m 0755 "$src/scripts/relayctl" /usr/local/sbin/relayctl
install -m 0644 "$src"/deploy/relay-*.service "$src/deploy/relay-control.socket" "$src/deploy/relay-status.timer" /etc/systemd/system/
if [[ -n $seed ]]; then
  # Test the seed in a temporary database, then bootstrap the real console.
  install -m 0600 -o relay-console -g relay-console "$seed" "$tmp/seed"
  chmod 0711 "$tmp"
  install -d -m 0700 -o relay-console -g relay-console "$tmp/check"
  (cd "$root/app"; runuser -u relay-console -- env -i RELAY_DATA_DIR="$tmp/check" RELAY_ADMIN_FILE="$tmp/seed" \
    "$root/runtime/bin/node" -e "process.argv.push('--observe');require('./src/auth').ensureAdmin()")
  (cd "$root/app"; runuser -u relay-console -- env -i RELAY_DATA_DIR=/var/lib/relay-console RELAY_ADMIN_FILE="$tmp/seed" \
    "$root/runtime/bin/node" -e "process.argv.push('--observe');require('./src/auth').ensureAdmin()")
  rm -f "$tmp/seed"
fi
install -d -m 0755 /etc/relay
if [[ -n $statusFile ]]; then
  [[ -f $statusFile && $statusFile =~ ^/[a-zA-Z0-9_./-]+$ ]] || die '状态文件路径无效。'
  printf '%s\n' "$statusFile" >/etc/relay/openvpn-status
fi
if [[ -n $proxy ]]; then
  printf 'RELAY_ORIGIN=https://%s\n' "$domain" >/etc/relay/console.env
fi
install -m 0644 "$src/deploy/relay-tmpfiles.conf" /etc/tmpfiles.d/relay.conf
systemd-tmpfiles --create /etc/tmpfiles.d/relay.conf
systemctl daemon-reload
systemctl enable --now strongswan.service
swanctl --stats >/dev/null
systemctl enable --now relay-control.socket relay-gateway.service relay-status.timer
systemctl start relay-status.service
(cd "$root/app"; runuser -u relay-console -- env -i "$root/runtime/bin/node" -e "
  require('./src/gateway/bridge').call('/run/relay-control.sock',{action:'inspect'})
    .then(r=>{if(!r.result)process.exitCode=1}).catch(()=>{process.exitCode=1})
") || die 'Web 网关管理通道自检未通过，请检查 relay-control.socket 和 relay-control@ 服务。'
systemctl enable relay-console.service
systemctl restart relay-console.service
headers=()
if [[ -f /etc/relay/console.env ]]; then
  host=$(sed -n 's#^RELAY_ORIGIN=https://##p' /etc/relay/console.env)
  headers=(-H "Host: $host" -H 'X-Forwarded-Proto: https')
fi
curl --retry 8 --retry-delay 1 --retry-connrefused -fsS "${headers[@]}" http://127.0.0.1:18089/api/session | grep -q '"observe":true' || die '控制台未能启动。'
if [[ $proxy == --domain || $proxy == --https-ip ]]; then
  touch "$root/.relay-caddy"
  apt-get install -y --no-remove --no-install-recommends caddy
  {
    echo "https://$domain {"
    if [[ $proxy == --https-ip ]]; then echo '  tls internal'; fi
    echo '  reverse_proxy 127.0.0.1:18089'
    echo '}'
  } >"$tmp/Caddyfile"
  caddy validate --config "$tmp/Caddyfile" --adapter caddyfile
  install -m 0644 "$tmp/Caddyfile" /etc/caddy/Caddyfile
  systemctl enable --now caddy
  systemctl reload caddy
  if [[ $proxy == --https-ip ]]; then
    echo '首次部署请将服务器 /var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt 安全复制到管理电脑并验证后信任，仅复制证书。'
  fi
fi
if [[ -n ${host:-} ]]; then echo "Relay 控制台 https://$host/"; else echo '控制台仅监听 127.0.0.1:18089。'; fi
if [[ -f /var/lib/relay-console/initial-password.txt ]]; then echo '随机初始密码保存在 /var/lib/relay-console/initial-password.txt。'; fi
