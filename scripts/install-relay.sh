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
mirror=https://nodejs.org/dist
while [[ $# -gt 0 ]]; do
  case "$1" in
    --admin-file) seed=$(realpath -e "$2"); shift 2 ;;
    --cn) mirror=https://npmmirror.com/mirrors/node; shift ;;
    *) die '支持 --admin-file 私有初始化文件、--cn。' ;;
  esac
done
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
install -m 0644 "$src"/deploy/relay-*.service "$src/deploy/relay-status.timer" /etc/systemd/system/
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
systemctl daemon-reload
systemctl enable --now strongswan.service
swanctl --stats >/dev/null
systemctl enable --now relay-gateway.service relay-status.timer
systemctl start relay-status.service
systemctl enable relay-console.service
systemctl restart relay-console.service
curl --retry 8 --retry-delay 1 --retry-connrefused -fsS http://127.0.0.1:18089/api/session | grep -q '"observe":true' || die '面板启动失败，请检查 journalctl -u relay-console。'
echo 'Relay 已就绪。控制台仅监听 127.0.0.1:18089。运行 sudo relayctl status 查看网关。'
if [[ -f /var/lib/relay-console/initial-password.txt ]]; then echo '随机初始密码保存在 /var/lib/relay-console/initial-password.txt。'; fi
