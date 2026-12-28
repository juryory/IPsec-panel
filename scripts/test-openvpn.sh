#!/usr/bin/env bash
# The two network namespaces are disposable. Neither container has host networking.
set -euo pipefail
network=relay-lab-$$
server=relay-server-$$
client=relay-peer-$$
stage=$(mktemp -d)
chmod 755 "$stage"
cleanup() {
  rm -rf "$stage"
  docker rm -f "$client" "$server" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker build -f docker/OpenVPN.Dockerfile -t relay-lab .
docker network create --internal "$network"
flags=(--network "$network" --device /dev/net/tun --cap-drop ALL --cap-add NET_ADMIN --cap-add NET_RAW --security-opt no-new-privileges:true --tmpfs /tmp --tmpfs /run)
# Exercise the same release-volume launcher as the add-on for upgraded 3.1 installations.
node scripts/verify-release-switch.js "$stage" start
docker run -d --name "$server" "${flags[@]}" --network-alias ov.lab --read-only --tmpfs /channel --tmpfs /vpn -v "$stage:/releases:ro" relay-lab
for i in {1..20}; do
  if docker exec "$server" test -S /channel/ov/api.sock; then break; fi
  sleep 1
done
docker run -d --name "$client" "${flags[@]}" relay-lab sleep 360
rpc() {
  docker exec -i "$server" node -e '
    const {call}=require("./src/gateway/bridge");
    const [op,revision,data]=process.argv.slice(1);
    call("/channel/ov/api.sock",{op,revision:+revision,data:JSON.parse(data||"{}")}).then(({result,error})=>{
      if(error)throw Error(error);
      if(op==="profile")process.stdout.write(result.profile);
      else if(op==="add")console.log(result.members[0].id);
      else if(op==="status"){
        const member=result.members[0];
        if(!result.running||!member)console.log("unavailable");
        else if(+revision===4&&(!member.revoked||result.revision!==4))throw Error("Revocation missing");
        else console.log(member.online?"online":"offline");
      }
      else console.log(op+" OK");
    });
  ' "$@"
}
rpc configure 0 '{"endpoint":"ov.lab","port":1194,"office":"10.20.0.0/23","pool":"10.64.0.0/24","oldPool":"10.44.0.0/24","studio":"192.168.30.0/24","dns":""}'
rpc start 1
member=$(rpc add 2 '{"name":"BranchTest","ip":"10.64.0.8"}')
# Real netfilter transaction inside the disposable, isolated server container.
docker exec -i "$server" node - <<'JS'
const assert=require('node:assert/strict');
const {Linux}=require('./src/gateway/linux');
const {rules,compile}=require('./src/gateway/spec');
const {source}=require('./src/ov/model');
const {defaults}=require('./public/relay/hybrid');
(async()=>{
  const host=new Linux();
  host.backend='nft';
  host.cmd=async(bin,args)=>(await host.exec(bin==='iptables'?'iptables-nft':bin,args)).stdout;
  const input={...defaults,host:'vpn.cloud.test',mode:'parallel',homeMode:'nat',
    office:'10.20.0.0/23',pool:'10.64.0.0/24',owner:'released',acl:true,legacyHost:'10.20.0.7'};
  const plan=compile(input,{...source,rules:[
    {from:'10.64.0.8',to:input.office,protocol:'all',port:null},
    {from:'10.64.0.9',to:'10.20.0.11',protocol:'tcp',port:443}
  ]});
  const rows=rules(plan,'deadbeef0123').filter(r=>r.chain==='FORWARD');
  const guards=rows.slice(0,2),grants=rows.slice(2,6);
  await host.filterDelta([],guards);
  await host.filterDelta(guards,[...guards,...grants]);
  for(const r of [...guards,...grants])assert.ok(await host.ipt(r,'-C'));
  const fw=await host.cmd('iptables',['-S','FORWARD']);
  assert.ok(fw.indexOf('10.20.0.7')<fw.indexOf('10.64.0.8'));
  assert.match(fw,/relay-openvpn/);
  await host.filterDelta([...guards,...grants],[]);
  for(const r of [...guards,...grants])assert.equal(await host.ipt(r,'-C'),false);
  const second=compile(input,plan.access,{router:'192.168.30.1',wan2:'192.168.30.50',
    rules:[{from:'10.64.0.8',to:'192.168.30.1',protocol:'tcp',port:80}]});
  const tag='relay-deadbeef0123-ext';
  const ext=rules(second,'deadbeef0123').filter(r=>r.chain==='FORWARD'&&r.args.includes(tag));
  assert.ok(ext.length>=2);
  const legacy=ext.map(r=>({...r,args:r.args.map(t=>t===tag?'relay-deadbeef0123-123':t)}));
  await host.filterDelta([],legacy);
  for(const r of ext)assert.ok(await host.ipt(r,'-C'));
  await host.filterDelta(ext,[]);
  for(const r of legacy)assert.equal(await host.ipt(r,'-C'),false);
})().catch(e=>{console.error(e);process.exitCode=1});
JS
rpc studioRoutes 3 '{"office":"10.20.0.0/23","pool":"10.64.0.0/24","studio":"192.168.30.0/24","grants":[["10.64.0.8","192.168.30.1"]]}'
rpc profile 3 "{\"id\":\"$member\"}" | docker exec -i "$client" sh -c 'umask 077; cat > /tmp/client.conf'
docker exec -d "$client" openvpn --config /tmp/client.conf --writepid /tmp/lab.pid --log /tmp/client.log
for i in {1..22}; do
  if [[ $(rpc status 0) == online ]]; then break; fi
  sleep 1
done
if [[ $(rpc status 0) != online ]]; then
  docker exec "$client" tail -15 /tmp/client.log
  exit 1
fi
docker exec "$client" ip -4 addr show dev tun0 | grep 10.64.0.8
docker exec "$client" ip -4 route get 10.20.0.11 | grep tun0
docker exec "$client" ip -4 route get 192.168.30.1 | grep tun0
if docker exec "$client" ip -4 route get 192.168.30.2 | grep tun0; then exit 1; fi
if [[ -n ${RELAY_TEST_BASE:-} ]]; then
  docker exec "$client" ping -c 2 -W 2 10.64.0.1
  snapshot() {
    docker exec "$server" sha256sum /vpn/service.json "/vpn/identity/ccd/$member" /vpn/identity/ca.crt /vpn/identity/server.crt
    docker exec "$server" iptables-nft -S
  }
  before=$(snapshot)
  next=$(node scripts/verify-release-switch.js "$stage" upgrade)
  # Wait for the new worker first so stale status from the old process cannot pass.
  for i in {1..30}; do
    if docker top "$server" -eo pid,args -ww | grep -F "/releases/$next/src/ov/service.js"; then break; fi
    sleep 1
  done
  docker top "$server" -eo pid,args -ww | grep -F "/releases/$next/src/ov/service.js"
  for i in {1..100}; do
    if [[ $(rpc status 0 2>/dev/null || true) == online ]]; then break; fi
    sleep 1
  done
  test "$(rpc status 0)" = online
  test "$(snapshot)" = "$before"
  docker exec "$client" ip -4 addr show dev tun0 | grep 10.64.0.8
  docker exec "$client" ip -4 route get 10.20.0.11 | grep tun0
  docker exec "$client" ip -4 route get 192.168.30.1 | grep tun0
  if docker exec "$client" ip -4 route get 192.168.30.2 | grep tun0; then exit 1; fi
  docker exec "$client" ping -c 3 -W 2 10.64.0.1
  echo "Existing client reconnected with original identity, routes and firewall"
fi
rpc studioRoutes 3 '{"office":"10.20.0.0/23","pool":"10.64.0.0/24","studio":"192.168.30.0/24","grants":[]}'
if docker exec "$server" grep -q push\ \"route "/vpn/identity/ccd/$member"; then exit 1; fi
docker exec "$client" ping -c 3 -W 2 10.64.0.1
# A connected device cannot access the server's other addresses through the tunnel.
docker exec "$server" ip addr add 10.20.0.11/32 dev lo
if docker exec "$client" ping -c 1 -W 1 10.20.0.11; then exit 1; fi
rpc revoke 3 "{\"id\":\"$member\"}"
# Check the tunnel independently of the periodic status snapshot. A revoked
# client must not pass packets even while the last session sample is visible.
assert_blocked() {
  if docker exec "$client" ping -I tun0 -c 2 -W 1 10.64.0.1; then
    echo "Revoked client can still reach the VPN gateway" >&2
    exit 1
  fi
}
assert_blocked
docker exec "$server" node -e '
  const fs=require("node:fs"),assert=require("node:assert/strict");
  const m=JSON.parse(fs.readFileSync("/vpn/service.json")).members[0];
  assert.ok(m.revoked && fs.existsSync("/vpn/identity/revoked/"+m.serial));
  for(const p of ["ccd/"+m.id,m.id+".crt",m.id+".key"]) assert.ok(!fs.existsSync("/vpn/identity/"+p));
'
for i in {1..15}; do
  state=$(rpc status 4)
  echo "Post-revocation sample $i: $state"
  if [[ $state == offline ]]; then break; fi
  sleep 2
done
test "$state" = offline
# Force a new handshake with the same profile. Do not wait for keepalive expiry.
if ! docker exec "$client" sh -c 'kill -USR1 "$(cat /tmp/lab.pid)"'; then
  docker exec -d "$client" openvpn --config /tmp/client.conf --log /tmp/retry.log
fi
sleep 10
assert_blocked
test "$(rpc status 4)" = offline
echo "Revocation confirmed on the wire and in fresh server status"
rpc stop 4
