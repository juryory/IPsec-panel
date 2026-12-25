'use strict';
const { parseCidr, isIPv4 } = require('../util');
const { write } = require('./identity');
const { checkConfig } = require('./model');
const fs = require('node:fs');

// OpenVPN reads CCD at client connect. Never modify the global push list,
// profiles or running daemon. A host grant only installs a /32 route.
function syncClients(base, state, data) {
  const c = checkConfig(state.config);
  const { office, pool, studio, grants } = data;
  if (
    pool !== c.pool ||
    studio !== c.studio ||
    office !== c.office ||
    !Array.isArray(grants) ||
    grants.length > 64
  )
    throw Error('演播室网段或授权不匹配。');
  const lan = parseCidr(studio);
  const routes = new Map();
  for (const [ip, target] of grants) {
    const net = parseCidr(target);
    if (
      !state.members.some((m) => m.ip === ip) ||
      !(
        target === studio ||
        (isIPv4(target) && net.network > lan.network && net.network < lan.broadcast)
      )
    )
      throw Error('演播室路由目标或成员无效。');
    if (!routes.has(ip)) routes.set(ip, new Set());
    routes.get(ip).add(target);
  }
  let changed = 0;
  for (const m of state.members) {
    if (m.revoked) continue;
    if (!/^m[0-9a-f]{32}$/.test(m.id) || !isIPv4(m.ip)) throw Error('成员记录异常。');
    const requested = routes.get(m.ip) || new Set();
    let content = 'ifconfig-push ' + m.ip + ' ' + parseCidr(pool).netmask + '\n';
    for (const target of requested.has(studio) ? [studio] : requested) {
      const net = parseCidr(target);
      content += 'push "route ' + net.address + ' ' + net.netmask + '"\n';
    }
    const file = base + '/ccd/' + m.id;
    if (fs.readFileSync(file, 'utf8') !== content) {
      write(file, content);
      changed++;
    }
  }
  return { changed, synced: true };
}
module.exports = { syncClients };
