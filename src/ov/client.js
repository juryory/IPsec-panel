'use strict';
const fs = require('node:fs');
const { channel, source, managed, matchPlan, checkConfig } = require('./model');
const { yaml } = require('./compose.json');
const commands = {
  configure: '配置新 OpenVPN',
  start: '启动新 OpenVPN',
  stop: '停用新 OpenVPN',
  add: '签发成员证书',
  revoke: '撤销成员证书',
  kick: '断开成员',
  profile: '下载成员配置',
};
async function rpc(body) {
  const { call } = require('../gateway/bridge');
  let msg;
  try {
    msg = await call(channel + '/api.sock', body);
  } catch {
    if (body.op === 'status') return { available: false };
    throw Error('请先接入 OpenVPN 容器，或刷新后检查运行状态。');
  }
  if (!msg?.result) throw Error(msg?.error || 'OpenVPN 暂时不可用。');
  return msg.result;
}
async function verify(g, p, deploy) {
  const info = await (g.ov || rpc)({ op: 'status' });
  matchPlan(p, info, deploy);
  if (g.host.backend !== info.backend) throw Error('网关与 OpenVPN 防火墙后端不一致。');
  return info;
}
async function operation(g, body) {
  const backend = g.host.backend || 'nft';
  const call = g.ov || rpc;
  const live = g.store.read();
  const bound = managed(live?.access);
  if (body.action === 'ovStatus') {
    const data = await call({ op: 'status' });
    return {
      ...data,
      bound,
      source,
      compose: yaml.replace('RELAY_IPTABLES: nft', 'RELAY_IPTABLES: ' + backend),
      forwarding: fs.readFileSync('/proc/sys/net/ipv4/ip_forward', 'utf8').trim() === '1',
      esp4: fs.existsSync('/sys/module/esp4'),
      backendMatch: !data.available || data.backend === backend,
    };
  }
  const { op, revision, data } = body;
  if (!Object.hasOwn(commands, op) || !Number.isInteger(revision))
    throw Error('无效的 OpenVPN 操作。');
  if (bound && ['configure', 'stop'].includes(op))
    throw Error('IPsec 正在使用内置 OpenVPN，请先停用对应网关。');
  if (op === 'configure') {
    const c = checkConfig(data);
    if (live?.input) {
      const { cidrOverlap } = require('../util');
      if (
        [live.input.office, live.input.studio, live.input.home, live.input.probe + '/32'].some(
          (n) => cidrOverlap(n, c.pool),
        )
      )
        throw Error('新地址池与当前网关主网、扩展网、远端局域网或测试地址重叠。');
    }
  }
  if (op === 'start') {
    const info = await call({ op: 'status' });
    if (!info.available || info.backend !== backend)
      throw Error('请检查 OpenVPN 服务和防火墙后端。');
  }
  return call({ op, revision, data });
}
async function syncStudio(g, p) {
  const call = g.ov || rpc;
  const info = await call({ op: 'status' });
  const { pool, office, studio } = p.input;
  const grants = (p.studio?.rules || []).map((r) => [r.from, r.to]);
  const result = await call({
    op: 'studioRoutes',
    revision: info.revision,
    data: { pool, office, studio, grants },
  });
  if (!result?.synced) throw Error('OpenVPN 未确认成员路由，请检查独立容器版本。');
}
module.exports = { commands, operation, verify, syncStudio };
