'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { compile, rules, settings, routeConflicts } = require('../src/gateway/spec');
const { report, readReport } = require('../src/gateway/report');
const { Linux } = require('../src/gateway/linux');
const { diagnose, hints } = require('../src/gateway/health');
const { defaults } = require('../public/relay/hybrid');
const { execute } = require('../scripts/gateway');
const input = { ...defaults, host: 'cloud.lab.test', pilotHost: '10.20.1.9', isolation: true };
const p = compile(input);
const cut = { ...input, mode: 'cutover', owner: 'released', acl: true };
const access = {
  interface: 'tun0',
  statusFile: '/run/openvpn/status',
  rules: [{ from: '10.48.0.9', to: '10.20.1.10', protocol: 'tcp', port: 443 }],
};
const id = 'aabbccddeeff';
const installed = (child) => ({
  'local-id': input.hubId,
  'remote-id': input.siteId,
  'remote-host': '192.0.2.80',
  version: '2',
  uniqueid: '55',
  state: 'ESTABLISHED',
  'child-sas': {
    one: {
      name: child,
      state: 'INSTALLED',
      mode: 'TUNNEL',
      protocol: 'ESP',
      uniqueid: '44',
      'local-ts': [input.probe],
      'remote-ts': [input.pilotHost + '/32'],
      'bytes-in': '16',
      'bytes-out': '42',
    },
  },
});

test('compile requires explicit approval, a complete plan and independent pilot', () => {
  for (const v of [
    { ...input, isolation: false },
    { ...input, secret: 'x' },
    defaults,
    cut,
    { ...input, legacyHost: input.pilotHost },
  ])
    assert.throws(() => compile(v));
  assert.throws(() => compile(input, access));
  const cfg = settings(p, id).connection;
  assert.deepEqual(cfg.local_addrs, ['%any']);
  assert.deepEqual(cfg.proposals, ['aes256-sha256-modp2048']);
  assert.equal(cfg.remote.id, '@' + input.siteId);
  const child = Object.values(cfg.children)[0];
  assert.deepEqual(child.local_ts, [input.probe + '/32']);
  assert.deepEqual(child.remote_ts, [input.pilotHost + '/32']);
  assert.deepEqual(child.esp_proposals, ['aes256-sha256-modp2048']);
  assert.equal(child.start_action, 'none');
});
test('pilot firewall requires IPsec for ICMP, with no forwarding or broad NAT', () => {
  const a = rules(p, id);
  assert.ok(a.every((r) => r.args.includes('relay-' + id)));
  assert.ok(a.filter((r) => r.chain === 'FORWARD').every((r) => r.args.at(-1) === 'DROP'));
  assert.ok(a.filter((r) => r.args.includes('icmp')).every((r) => r.args.includes('ipsec')));
  assert.ok(a.some((r) => r.chain === 'OUTPUT' && r.args.at(-1) === 'DROP'));
  for (const s of [input.office, input.studio, 'MASQUERADE', '0.0.0.0/0'])
    assert.ok(!JSON.stringify(a).includes(s));
});
test('cutover requires explicit service grants and an OpenVPN interface', () => {
  for (const bad of [
    { from: '10.48.0.0' },
    { from: '10.48.0.255' },
    { to: '192.168.30.3' },
    { to: '10.20.1.255' },
    { port: 0 },
    { port: 65536 },
    { port: 80.1 },
    { protocol: 'all' },
    { to: '10.20.0.0/23' },
  ])
    assert.throws(() => compile(cut, { ...access, rules: [{ ...access.rules[0], ...bad }] }));
  for (const v of [{ interface: 'eth0' }, { rules: [] }, { rules: [...access.rules, ...access.rules] }])
    assert.throws(() => compile(cut, { ...access, ...v }));
  const r = rules(compile(cut, access), id).filter((r) => r.chain === 'FORWARD');
  assert.equal(r.length, 4);
  assert.ok(['tun0', 'ipsec', access.rules[0].from, '443'].every((x) => r[0].args.includes(x)));
  assert.ok(r[1].args.includes('ESTABLISHED'));
  assert.ok(r.slice(2).every((r) => r.args.at(-1) === 'DROP'));
});
test('route preflight refuses covering and more specific routes, preserves default and studio', () => {
  assert.equal(routeConflicts(p, [{ dst: 'default' }, { dst: input.studio }]).length, 0);
  assert.equal(routeConflicts(p, [{ dst: input.office }, { dst: '10.90.0.0/24' }]).length, 2);
  assert.equal(routeConflicts(compile(cut, access), [{ dst: input.pilotHost, dev: 'tun0' }]).length, 1);
});
test('partial negotiation and mismatched identities do not count as installed', () => {
  const check = (sa) => diagnose(p, id, [sa]).phase;
  const sa = installed(settings(p, id).child);
  assert.equal(check(sa), 'installed');
  assert.equal(check({ ...sa, 'remote-id': 'unexpected' }), 'identity');
  assert.equal(check({ ...sa, 'child-sas': {} }), 'ike');
  sa['child-sas'].one['local-ts'].push(input.studio);
  assert.equal(check(sa), 'selectors');
  assert.equal(hints('NO_PROPOSAL_CHOSEN TS_UNACCEPTABLE AUTHENTICATION_FAILED').length, 3);
});
test('Linux adapter adds and removes only tagged rules, address and no global state', async () => {
  const db = new Set();
  let addr = false;
  const calls = [];
  const host = new Linux(async (bin, args) => {
    calls.push([bin, ...args]);
    if (bin === 'iptables') {
      const op = args[4];
      const key = args
        .slice(0, 4)
        .concat(args[5], args.slice(op === '-I' ? 7 : 6))
        .join(' ');
      if (op === '-C' && !db.has(key)) throw Object.assign(Error(), { code: 1 });
      if (op === '-I') db.add(key);
      if (op === '-D') assert.ok(db.delete(key));
    }
    if (args[0] === 'addr') addr = args[1] === 'add';
    if (args[2] === 'addr')
      return {
        stdout: JSON.stringify([
          { addr_info: addr ? [{ local: input.probe, label: 'lo:relay', prefixlen: 32 }] : [] },
        ]),
      };
    return { stdout: args[0] === '-j' ? '[]' : '' };
  });
  await host.preflight(p);
  await host.configure(p, id);
  await host.configure(p, id);
  assert.ok(await host.verify(p, id));
  assert.equal(calls.filter((x) => x.includes('-I')).length, rules(p, id).length);
  await host.remove(p, id);
  assert.equal(addr, false);
  assert.equal(db.size, 0);
  assert.ok(!calls.flat().some((t) => ['-F', '-X', 'sysctl', '-P', '--load-all'].includes(t)));
});

const {fixture}=require('../test-support/gateway');
test('gateway loads over VICI, reports redacted status, confirms traffic, rekeys and removes only its own state', async (t) => {
  const { dir, live, g, host, store } = await fixture(t);
  const file = path.join(dir, 'input.json');
  fs.writeFileSync(file, JSON.stringify(input));
  await execute(g, ['check', file]);
  assert.equal(store.read(), null);
  const result = await execute(g, ['up', file]);
  assert.equal(fs.statSync(store.file).mode & 0o777, 0o600);
  assert.match(live.secret, /^[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(result).includes(live.secret));
  assert.equal((await g.status()).phase, 'waiting');
  await assert.rejects(g.test('probe'));
  await assert.rejects(g.up(p));
  const { s } = g.active();
  const sa = installed(s.child);
  live.sas.push({ [s.name]: sa });
  assert.equal((await g.status()).phase, 'installed');
  const snapshot = await report(g);
  for (const sensitive of [live.secret, input.siteId, '192.0.2.80'])
    assert.ok(!JSON.stringify(snapshot).includes(sensitive));
  fs.writeFileSync(file, JSON.stringify(snapshot));
  assert.equal(readReport(file).sas.length, 1);
  fs.writeFileSync(file, JSON.stringify({ ...snapshot, at: snapshot.at - 50 }));
  assert.throws(() => readReport(file));
  assert.equal((await g.test('probe')).verified, false);
  host.probe = async () => {
    sa['child-sas'].one['bytes-in'] = '44';
    sa['child-sas'].one['bytes-out'] = '77';
    return true;
  };
  assert.equal((await g.test('probe')).verified, true);
  assert.deepEqual((await g.test('rekey')).previous, ['44']);
  live.conns.push('other');
  live.keys.push('foreign');
  await g.down();
  assert.deepEqual(live.conns, ['other']);
  assert.deepEqual(live.keys, ['foreign']);
  assert.equal(live.network, false);
  assert.equal(store.read(), null);
  assert.equal((await g.down()).state, 'idle');
});
test('foreign inventory prevents setup before the first mutation', async (t) => {
  const { g, live } = await fixture(t);
  live.conns.push('other');
  await assert.rejects(g.up(p), /拒绝接管/);
  assert.ok(!live.network);
  assert.deepEqual(live.keys, []);
});
test('rejected load rolls back network and PSK', async (t) => {
  const { g, live, store } = await fixture(t);
  live.fail = 'load-conn';
  await assert.rejects(g.up(p), /拒绝 load-conn/);
  assert.equal(store.read(), null);
  assert.deepEqual(live.keys, []);
  assert.ok(!live.network);
});
test('restart retains PSK and recovers interrupted teardown', async (t) => {
  const { g, live, store } = await fixture(t);
  await g.up(p);
  const old = live.secret;
  live.keys = [];
  live.conns = [];
  live.network = false;
  await g.restore();
  assert.equal(live.secret, old);
  assert.equal(live.keys.length, 1);
  live.fail = 'unload-conn';
  await assert.rejects(g.down());
  assert.equal(store.read().phase, 'removing');
  assert.equal(live.network, true);
  live.fail = null;
  await g.restore();
  assert.equal(store.read(), null);
  assert.equal(live.network, false);
});
