#!/usr/bin/env bash
# The two network namespaces are disposable. Neither container has host networking.
set -euo pipefail
network=relay-lab-$$
server=relay-server-$$
client=relay-peer-$$
cleanup() {
  docker rm -f "$client" "$server" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker build -f docker/OpenVPN.Dockerfile -t relay-lab .
docker network create --internal "$network"
flags=(--network "$network" --device /dev/net/tun --cap-drop ALL --cap-add NET_ADMIN --cap-add NET_RAW --security-opt no-new-privileges:true --tmpfs /tmp --tmpfs /run)
docker run -d --name "$server" "${flags[@]}" --network-alias ov.lab --read-only --tmpfs /channel --tmpfs /vpn relay-lab node src/ov/service.js
docker run -d --name "$client" "${flags[@]}" relay-lab sleep 240
rpc() {
  docker exec -i "$server" node -e '
    const {call}=require("./src/gateway/bridge");
    const [op,revision,data]=process.argv.slice(1);
    call("/channel/ov/api.sock",{op,revision:+revision,data:JSON.parse(data||"{}")}).then(({result,error})=>{
      if(error)throw Error(error);
      if(op==="profile")process.stdout.write(result.profile);
      else if(op==="add")console.log(result.members[0].id);
      else if(op==="status")console.log(result.members[0]?.online?"online":"offline");
      else console.log(op+" OK");
    });
  ' "$@"
}
rpc configure 0 '{"endpoint":"ov.lab","port":1194,"office":"10.0.0.0/23","pool":"10.66.0.0/24","oldPool":"10.16.0.0/24","studio":"192.168.9.0/24","dns":""}'
rpc start 1
member=$(rpc add 2 '{"name":"OfficeTest","ip":"10.66.0.8"}')
rpc profile 3 "{\"id\":\"$member\"}" | docker exec -i "$client" sh -c 'umask 077; cat > /tmp/client.conf'
docker exec -d "$client" openvpn --config /tmp/client.conf --log /tmp/client.log
for i in {1..22}; do
  if [[ $(rpc status 0) == online ]]; then break; fi
  sleep 1
done
if [[ $(rpc status 0) != online ]]; then
  docker exec "$client" tail -15 /tmp/client.log
  exit 1
fi
docker exec "$client" ip -4 addr show dev tun0 | grep 10.66.0.8
docker exec "$client" ip -4 route get 10.0.0.11 | grep tun0
docker exec "$client" ping -c 3 -W 2 10.66.0.1
rpc revoke 3 "{\"id\":\"$member\"}"
sleep 9
test "$(rpc status 0)" = offline
rpc stop 4
