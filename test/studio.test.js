'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const { defaults } = require('../public/relay/hybrid');
const { compile, settings, rules, studioRules } = require('../src/gateway/spec');
const { diagnose } = require('../src/gateway/health');
const { control } = require('../src/gateway/operations');
const { fixture } = require('../test-support/gateway');
const { web } = require('../test-support/web');
const { syncClients } = require('../src/ov/studio');
const { source, matchPlan } = require('../src/ov/model');
const { Linux } = require('../src/gateway/linux');

const config = { office: '10.0.0.0/23', studio: '192.168.9.0/24', pool: '10.66.0.0/24' };
const input = {
  ...defaults,
  ...config,
  host: 'vpn.cloud.test',
  mode: 'parallel',
  homeMode: 'nat',
  owner: 'released',
  acl: true,
  legacyHost: '10.0.0.81',
};
const rule = { from: '10.66.0.2', to: '192.168.9.1', protocol: 'tcp', port: 443 };
const access = { ...source, rules: [{ ...rule, to: input.office, protocol: 'all', port: null }] };
const studio = { wan2: '192.168.9.100', router: rule.to, rules: [rule] };
const p = compile(input, access);
const q = compile(input, access, studio);
const id = 'a12345678900';
const state = {
  config: { ...config, oldPool: '10.8.0.0/24', endpoint: 'vpn.example.com', port: 1194, dns: '' },
  running: true,
  backend: 'nft',
  revision: 8,
  members: ['2', '3'].map((d) => ({ ip: '10.66.0.' + d, id: 'm' + d.repeat(32) })),
};
function sa(id, nets) {
  const { owners, child } = settings(p, id);
  return {
    version: '2',
    state: 'ESTABLISHED',
    'local-id': owners[0].slice(1),
    'remote-id': owners[1].slice(1),
    'child-sas': {
      ...nets.map((remote, i) => ({
        name: child,
        uniqueid: String(i + 1),
        state: 'INSTALLED',
        mode: 'TUNNEL',
        protocol: 'ESP',
        'local-ts': [input.pool],
        'remote-ts': remote,
        'bytes-in': i ? 0 : 10,
        'bytes-out': 50,
      })),
    },
  };
}
test('3.2 unchanged without explicit 227, separate policy and scoped grants only', () => {
  assert.deepEqual(p.site.local, [input.office]);
  assert.deepEqual(q.site.local, [input.office, input.studio]);
  assert.deepEqual(q.site.remote, [input.pool]);
  assert.deepEqual(settings(q, id).connection.children['Relay-' + id].remote_ts, q.site.local);
  assert.equal(q.steps[0].rows.filter(([k]) => k === '本端 → 对端').length, 2);
  assert.deepEqual(rules(q, id).slice(0, rules(p, id).length), rules(p, id));
  assert.ok(!JSON.stringify(rules(p, id)).includes('192.168.9.'));
  for (const r of studioRules(q, id)) {
    const line = r.args.join(' ');
    assert.match(line, /relay-a12345678900-227/);
    assert.doesNotMatch(line, /10\.0\.0\.0|10\.8\.0\.0|MASQUERADE|0\.0\.0\.0\/0/);
    if (r.chain === 'FORWARD' && r.args.at(-1) === 'ACCEPT') {
      assert.match(line, /ipsec/);
      assert.match(line, /10\.66\.0\.2/);
      assert.match(line, /192\.168\.9\.1/);
      if (line.includes('-o tun66')) assert.match(line, /ESTABLISHED/);
    }
  }
  for (const bad of [
    { wan2: rule.to },
    { router: '192.168.9.255' },
    { wan2: '10.0.0.1' },
    { rules: [] },
    { extra: true },
    ...[
      { to: input.office },
      { to: '0.0.0.0/0' },
      { to: '192.168.9.0' },
      { from: '10.8.0.4' },
      { port: null },
      { protocol: 'all' },
    ].map((b) => ({ rules: [{ ...rule, ...b }] })),
  ])
    assert.throws(() => compile(input, access, { ...studio, ...bad }));
  assert.throws(() => matchPlan(q, { ...state, members: [{ ip: rule.from, revoked: true }] }));
  const l = new Linux();
  l.ip = async () => [{ dst: '192.168.9.0/24', dev: 'docker0' }];
  return assert.rejects(l.studioCheck(q, false));
});
test('coverage distinguishes partial selectors, separate and shared counters', () => {
  const check = (...nets) => diagnose(q, id, [sa(id, nets)]);
  assert.equal(check([input.office]).phase, 'selectors');
  assert.equal(check([input.studio]).coverage[0].installed, false);
  const both = check([input.office], [input.studio]);
  assert.equal(both.phase, 'installed');
  assert.deepEqual(
    both.coverage.map((r) => r.traffic),
    [true, false],
  );
  const shared = check([input.office, input.studio]);
  assert.equal(shared.phase, 'installed');
  assert.ok(shared.coverage.every((r) => r.shared && !r.traffic));
  assert.equal(check([input.office, input.studio, input.home]).unexpected, true);
});
test('per-member CCD routes are bounded, deduplicated, reversible and leave other clients untouched', (t) => {
  const base = fs.mkdtempSync(os.tmpdir() + '/studio-');
  t.after(() => fs.rmSync(base, { force: true, recursive: true }));
  fs.mkdirSync(base + '/ccd');
  const file = (i) => base + '/ccd/' + state.members[i].id;
  const original = (i) => 'ifconfig-push ' + state.members[i].ip + ' 255.255.255.0\n';
  for (const i of [0, 1]) fs.writeFileSync(file(i), original(i));
  const sync = (...targets) =>
    syncClients(base, state, { ...config, grants: targets.map((ip) => [rule.from, ip]) });
  assert.equal(sync(rule.to, rule.to).changed, 1);
  assert.equal(
    fs.readFileSync(file(0), 'utf8'),
    original(0) + 'push "route 192.168.9.1 255.255.255.255"\n',
  );
  assert.equal(sync(rule.to).changed, 0);
  for (const bad of [input.office, '192.168.9.5\nup test', '0.0.0.0/0'])
    assert.throws(() => sync(bad));
  sync(input.studio, rule.to);
  assert.equal(
    fs.readFileSync(file(0), 'utf8'),
    original(0) + 'push "route 192.168.9.0 255.255.255.0"\n',
  );
  assert.equal(fs.readFileSync(file(1), 'utf8'), original(1));
  sync();
  assert.equal(fs.readFileSync(file(0), 'utf8'), original(0));
});
async function setup(w) {
  const { g, host, live, store } = w;
  const fw = new Set();
  host.backend = 'nft';
  host.studioCheck = async () => {};
  host.ipt = async (r, op) => {
    const key = JSON.stringify(r);
    assert.ok(key.includes('-227'));
    if (op === '-C') return fw.has(key);
    if (op === '-I') fw.add(key);
    if (op === '-D') fw.delete(key);
  };
  g.ov = async (b) => {
    if (b.op === 'status') return state;
    assert.equal(b.op, 'studioRoutes');
    live.grants = b.data.grants;
    return { synced: true };
  };
  await g.up(p);
  const original = store.read();
  live.sas = [{ ['site-Relay-' + original.id]: sa(original.id, [[input.office]]) }];
  live.calls.length = 0;
  const inspect = () => control(g, { action: 'inspect' });
  const change = async (s) =>
    control(g, { action: 'studio', target: (await inspect()).target, studio: s });
  return { fw, inspect, change, original };
}
test('live update via authenticated HTTP, no 211 teardown or key rotation, off removes only overlay', async (t) => {
  const w = await web(t);
  const { fw, inspect, original } = await setup(w);
  const { password, cookie, store, live } = w;
  const call = (body, csrf = true) => w.req('relay/gateway/studio', body, cookie, 'POST', csrf);
  const body = { password, target: (await inspect()).target, studio };
  assert.equal((await call(body, false)).status, 403);
  assert.equal((await call({ ...body, password: 'no' })).status, 403);
  assert.equal((await call(body)).status, 200);
  assert.equal((await call(body)).status, 409);
  const online = await inspect();
  assert.deepEqual(online.active.studio, studio);
  assert.ok(!JSON.stringify(online).includes(original.secret));
  assert.ok(fw.size > 0);
  assert.deepEqual(live.grants, [[rule.from, rule.to]]);
  assert.equal((await call({ ...body, target: online.target, studio: null })).status, 200);
  assert.equal(fw.size, 0);
  assert.deepEqual(live.grants, []);
  const restored = store.read();
  assert.deepEqual({ ...restored, generation: original.generation }, original);
  assert.ok(
    !live.calls.some((cmd) =>
      ['terminate', 'unload-conn', 'load-shared', 'unload-shared'].includes(cmd),
    ),
  );
});
test('failure, interrupted enable and interrupted disable preserve office access', async (t) => {
  const w = await fixture(t),
    { store, g, host, live } = w;
  const { fw, change, original } = await setup(w);
  const ipt = host.ipt;
  let fail = true;
  host.ipt = async (r, op) => {
    if (fail && op === '-I' && fw.size === 3) {
      fail = false;
      throw Error('fault');
    }
    return ipt(r, op);
  };
  await assert.rejects(change(studio), /已恢复/);
  assert.equal(fw.size, 0);
  assert.deepEqual(live.grants, []);
  store.write({ ...original, studioPending: studio });
  await g.restore();
  assert.ok(!store.read().studio);
  await change(studio);
  await change({ ...studio, rules: [{ ...rule, to: input.studio }] });
  assert.deepEqual(live.grants, [[rule.from, input.studio]]);
  store.write({ ...store.read(), studioPending: null });
  await g.restore();
  assert.equal(fw.size, 0);
  assert.deepEqual(live.grants, []);
  assert.equal(store.read().secret, original.secret);
  assert.equal((await g.status()).phase, 'installed');
});
