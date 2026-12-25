'use strict';
const fs = require('node:fs');
const { now } = require('../util');
const { readOpenVPN } = require('../openvpn-status');
const { diagnose } = require('./health');

// Publisher runs locally with VICI access. Send only fields required to count traffic and coverage.
function pick(src, keys) {
  return Object.fromEntries(keys.filter((k) => Object.hasOwn(src, k)).map((k) => [k, src[k]]));
}
async function report(gateway) {
  const at = now();
  const report = { at, health: { state: 'idle' }, sas: [], openvpn: null };
  if (gateway.store.read()) {
    const { record, p, s } = gateway.active();
    const sas = await gateway.sas(s);
    const live = await gateway.inventory();
    const counts = diagnose(p, record.id, sas);
    report.health = {
      state: record.phase,
      site: { name: s.child, count: p.site.remote.length * p.site.local.length },
      mode: p.input.mode,
      loaded: live.conns.includes(s.name) && live.keys.includes(s.key),
      network: await gateway.host.verify(p, record.id),
      ...counts,
    };
    report.sas = sas.map((sa) => ({
      name: s.name,
      ...pick(sa, ['uniqueid', 'state', 'version', 'established']),
      'child-sas': Object.values(sa['child-sas'] || {}).map((c) =>
        pick(c, ['name', 'uniqueid', 'state', 'bytes-in', 'bytes-out', 'local-ts', 'remote-ts']),
      ),
    }));
    if (p.access) report.openvpn = await readOpenVPN(p.access.statusFile, at);
  }
  if (!report.openvpn && fs.existsSync(require('../ov/model').source.statusFile))
    report.openvpn = await readOpenVPN(require('../ov/model').source.statusFile, at, 15);
  return report;
}
function readReport(file) {
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.size > 2097152) throw Error('网关快照无效');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const age = now() - data.at;
  if (!Number.isInteger(data.at) || age > 45 || age < 0 || !Array.isArray(data.sas) || !data.health)
    throw Error('网关快照过期或格式错误');
  if (data.openvpn && now() - data.openvpn.ts > 180 && data.openvpn.state === 'ready')
    data.openvpn = { state: 'stale', ts: data.openvpn.ts, sessions: [], routes: [] };
  return data;
}
module.exports = { report, readReport };
