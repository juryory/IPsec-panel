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

const config = { office: '10.20.0.0/23', studio: '192.168.30.0/24', pool: '10.64.0.0/24' };
const input = {
  ...defaults,
  ...config,
  host: 'vpn.cloud.test',
  mode: 'parallel',
  homeMode: 'nat',
  owner: 'released',
  acl: true,
  legacyHost: '10.20.0.7',
};
const rule = { from: '10.64.0.2', to: '192.168.30.1', protocol: 'tcp', port: 443 };
const access = { ...source, rules: [{ ...rule, to: input.office, protocol: 'all', port: null }] };
const studio = { wan2: '192.168.30.100', router: rule.to, rules: [rule] };
const p = compile(input, access);
const q = compile(input, access, studio);
const id = 'a12345678900';
const state = {
  config: { ...config, oldPool: '10.48.0.0/24', endpoint: 'vpn.example.com', port: 1194, dns: '' },
  running: true,
  backend: 'nft',
  revision: 8,
  members: ['2', '3'].map((d) => ({ ip: '10.64.0.' + d, id: 'm' + d.repeat(32) })),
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
test('3.2 unchanged without explicit secondary network, separate policy and scoped grants only', () => {
  assert.deepEqual(p.site.local, [input.office]);
  assert.deepEqual(q.site.local, [input.office, input.studio]);
  assert.deepEqual(q.site.remote, [input.pool]);
  assert.deepEqual(settings(q, id).connection.children['Relay-' + id].remote_ts, q.site.local);
  assert.equal(q.steps[0].rows.filter(([k]) => k === '本端 → 对端').length, 2);
  assert.deepEqual(rules(q, id).slice(0, rules(p, id).length), rules(p, id));
  assert.ok(!JSON.stringify(rules(p, id)).includes('192.168.30.'));
  for (const r of studioRules(q, id)) {
    const line = r.args.join(' ');
    assert.match(line, /relay-a12345678900-ext/);
    assert.doesNotMatch(line, /10\.20\.0\.0|10\.48\.0\.0|MASQUERADE|0\.0\.0\.0\/0/);
    if (r.chain === 'FORWARD' && r.args.at(-1) === 'ACCEPT') {
      assert.match(line, /ipsec/);
      assert.match(line, /10\.64\.0\.2/);
      assert.match(line, /192\.168\.30\.1/);
      if (line.includes('-o tun66')) assert.match(line, /ESTABLISHED/);
    }
  }
  for (const bad of [
    { wan2: rule.to },
    { router: '192.168.30.255' },
    { wan2: '10.20.0.1' },
    { rules: null },
    { extra: true },
    ...[
      { to: input.office },
      { to: '0.0.0.0/0' },
      { to: '192.168.30.0' },
      { from: '10.48.0.4' },
      { port: null },
      { protocol: 'all' },
    ].map((b) => ({ rules: [{ ...rule, ...b }] })),
  ])
    assert.throws(() => compile(input, access, { ...studio, ...bad }));
  assert.throws(() => matchPlan(q, { ...state, members: [{ ip: rule.from, revoked: true }] }));
  const l = new Linux();
  l.ip = async () => [{ dst: '192.168.30.0/24', dev: 'docker0' }];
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
    original(0) + 'push "route 192.168.30.1 255.255.255.255"\n',
  );
  assert.equal(sync(rule.to).changed, 0);
  for (const bad of [input.office, '192.168.30.5\nup test', '0.0.0.0/0'])
    assert.throws(() => sync(bad));
  sync(input.studio, rule.to);
  assert.equal(
    fs.readFileSync(file(0), 'utf8'),
    original(0) + 'push "route 192.168.30.0 255.255.255.0"\n',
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
    assert.ok(key.includes('-ext'));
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
test('live update via authenticated HTTP, no primary teardown or key rotation, off removes only overlay', async (t) => {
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
  const request = (data, csrf = true) =>
    w.req('relay/gateway/permissions', data, cookie, 'POST', csrf);
  const edit = {
    target: (await inspect()).target,
    password,
    changes: { ip: rule.from, office: access.rules, studio: [] },
  };
  w.host.ip = async () => [{ dev: 'tun66' }];
  assert.equal((await request(edit, false)).status, 403);
  assert.equal((await request({ ...edit, password: 'bad' })).status, 403);
  assert.equal((await request(edit)).status, 200);
  assert.equal((await request(edit)).status, 409);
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

async function permissionsFixture(t) {
  const w = await fixture(t);
  const { host, store, live, g } = w;
  const { change, inspect } = await setup(w);
  await change(studio);
  const { id } = store.read();
  const fw = rules(q, id);
  const idx = (r) => fw.findIndex((x) => JSON.stringify(x) === JSON.stringify(r));
  host.ipt = async (r, op) => {
    if (op === '-C') return idx(r) >= 0;
    assert.equal(op, '-D');
    assert.ok(idx(r) >= 0);
    fw.splice(idx(r), 1);
  };
  host.ip = async () => [{ dev: 'tun66' }];
  host.verify = async (plan) => rules(plan, id).every((r) => idx(r) >= 0);
  host.filterDelta = async (del, add) => {
    for (const r of del) {
      assert.ok(idx(r) >= 0);
      fw.splice(idx(r), 1);
    }
    fw.unshift(...add);
  };
  live.calls.length = 0;
  const send = async (changes, target) =>
    control(g, { action: 'permissions', target: target ?? (await inspect()).target, changes });
  return { ...w, fw, inspect, send };
}
const sharedIP = '10.64.0.3';
const both = {
  ip: sharedIP,
  office: [{ ...access.rules[0], from: sharedIP }],
  studio: [{ ...rule, from: sharedIP, to: input.studio, protocol: 'all', port: null }],
};
test('member permissions support separate networks, revoke last rule, preserve exclusions and other devices', async (t) => {
  const { store, live, fw, inspect, send } = await permissionsFixture(t);
  const old = store.read();
  const target = (await inspect()).target;
  await send(both);
  await assert.rejects(send(both, target), /刷新/);
  assert.equal(store.read().secret, old.secret);
  assert.equal(store.read().id, old.id);
  assert.deepEqual(live.grants, [
    [rule.from, rule.to],
    [sharedIP, input.studio],
  ]);
  assert.deepEqual(fw.slice(0, 2), rules(q, old.id).slice(0, 2));
  await send({ ...both, office: [] });
  assert.deepEqual(store.read().access, access);
  assert.equal(fw.filter((r) => r.args.includes(sharedIP)).length, 2);
  await send({ ...both, studio: [] });
  assert.deepEqual(store.read().studio, studio);
  assert.deepEqual(live.grants, [[rule.from, rule.to]]);
  for (const ip of [sharedIP, rule.from]) await send({ ip, office: [], studio: [] });
  assert.equal(store.read().access.rules.length, 0);
  assert.equal(store.read().studio.rules.length, 0);
  assert.equal(fw.filter((r) => r.chain === 'FORWARD' && r.args.at(-1) === 'ACCEPT').length, 0);
  assert.equal(
    live.calls.some((x) => ['load-conn', 'terminate', 'load-shared', 'unload-conn'].includes(x)),
    false,
  );
  await send(both);
  assert.deepEqual(store.read().access.rules, both.office);
});
test('invalid identity, stale or cross-device grants and non-tunnel routes are rejected', async (t) => {
  const { store, host, send } = await permissionsFixture(t);
  const original = store.read();
  for (const args of [
    { ...both, ip: rule.from },
    { ip: '10.64.0.90', office: [], studio: [] },
    { ...both, ip: '172.24.40.1' },
    { ...both, extra: true },
    { ...both, office: [{ ...both.office[0], to: input.legacyHost }] },
    { ...both, studio: [{ ...both.studio[0], to: '0.0.0.0/0' }] },
  ])
    await assert.rejects(send(args));
  host.ip = async () => [{ dev: 'eth0' }];
  await assert.rejects(send(both), /回程/);
  assert.deepEqual(store.read(), original);
});
test('permissions interrupted after kernel commit restore both routing and grants', async (t) => {
  const { store, host, send, live, fw, g } = await permissionsFixture(t);
  const original = store.read(),
    apply = host.filterDelta;
  host.filterDelta = async (...args) => {
    await apply(...args);
    host.filterDelta = apply;
    throw Error('lost confirmation');
  };
  await assert.rejects(send(both), /已恢复/);
  assert.deepEqual(live.grants, [[rule.from, rule.to]]);
  assert.equal(
    fw.some((r) => r.args.includes(sharedIP)),
    false,
  );
  await send(both);
  store.write({ ...original, permissionsPending: both });
  await assert.rejects(send(both), /恢复/);
  await g.restore();
  assert.equal(
    fw.some((r) => r.args.includes(sharedIP)),
    false,
  );
  assert.ok(!store.read().permissionsPending);
  assert.deepEqual(live.grants, [[rule.from, rule.to]]);
});
test('apply only validated FORWARD delta in a noflush transaction', async () => {
  const grant = rules(q, id)[2],
    drop = rules(q, id)[0];
  for (const backend of ['legacy', 'nft']) {
    const l = new Linux(async (bin, args, { input }) => {
      assert.equal(bin, '/usr/sbin/iptables-' + backend + '-restore');
      assert.ok(args.includes('--noflush'));
      assert.equal(
        input,
        [
          '*filter',
          '-D FORWARD ' + drop.args.join(' '),
          '-I FORWARD ' + grant.args.join(' '),
          '-I FORWARD ' + drop.args.join(' '),
          'COMMIT',
          '',
        ].join('\n'),
      );
    });
    l.backend = backend;
    await l.filterDelta([drop], [drop, grant]);
    await assert.rejects(l.filterDelta([], [{ ...grant, args: ['-j', 'ACCEPT\nCOMMIT'] }]));
  }
});

test('fresh overlays use generic tags, live upgrades keep the existing instance tag across edits', async () => {
  const [r] = studioRules(q, id);
  const old = 'relay-' + id + '-123';
  const ruleLine = (tag) =>
    '-A FORWARD -s 192.168.30.0/24 -m comment --comment "' + tag + '" -j DROP';
  let payload;
  const host = new Linux(async (bin, args, options) => {
    if (bin === 'iptables')
      return { stdout: [ruleLine('relay-ffffffffffff-987'), ruleLine(old)].join('\n') };
    payload = options.input;
    return { stdout: '' };
  });
  host.backend = 'nft';
  assert.ok(r.args.includes('relay-' + id + '-ext'));
  assert.ok((await host.ruleArgs(r)).includes(old));
  await host.filterDelta([r], [r]);
  assert.equal(payload.split(old).length, 3);
  assert.ok(!payload.includes('-ext'));
  const empty = new Linux(async () => ({ stdout: '' }));
  assert.deepEqual(await empty.ruleArgs(r), r.args);
  const mixed = new Linux(async () => ({
    stdout: ruleLine(old) + '\n' + ruleLine('relay-' + id + '-ext'),
  }));
  await assert.rejects(mixed.ruleArgs(r), /冲突/);
});
