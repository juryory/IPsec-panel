'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync, spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { web } = require('../test-support/web');
const {
  source,
  checkConfig,
  memberIP,
  renderServer,
  matchPlan,
  guardRules,
} = require('../src/ov/model');
const identity = require('../src/ov/identity');
const { compile, rules, settings } = require('../src/gateway/spec');
const { defaults } = require('../public/relay/hybrid');
const c = {
  pool: '10.64.0.0/24',
  office: '10.20.0.0/23',
  oldPool: '10.44.0.0/24',
  studio: '192.168.30.0/24',
  dns: '',
  endpoint: 'vpn.cloud.test',
  port: 1194,
};
const v = {
  ...defaults,
  mode: 'parallel',
  host: c.endpoint,
  office: c.office,
  studio: c.studio,
  legacyHost: '10.20.0.7',
  homeMode: 'nat',
  pool: c.pool,
  owner: 'released',
  acl: true,
};
const rule = { from: '10.64.0.6', to: c.office, protocol: 'all', port: null };
const a = { rules: [rule], ...source };
const info = {
  available: true,
  config: c,
  backend: 'nft',
  running: true,
  enabled: true,
  revision: 1,
  members: [{ id: 'm1', name: 'demo', ip: rule.from, revoked: false }],
};
test('parallel pool excludes old server, studio, default routes and both subnets', () => {
  assert.deepEqual(checkConfig(c), c);
  for (const invalid of [
    { pool: c.office },
    { pool: c.oldPool },
    { pool: c.studio },
    { pool: '10.44.0.128/25' },
    { oldPool: '' },
    { oldPool: '10.64.0.0/16' },
    { endpoint: 'vpn.test\nup /tmp/run' },
    { dns: 'bad' },
    { port: 4500 },
    { office: '0.0.0.0/0' },
  ])
    assert.throws(() => checkConfig({ ...c, ...invalid }));
  const config = renderServer(c, '/vpn/identity');
  assert.match(config, /server 10.64.0.0 255.255.255.0 nopool/);
  assert.match(config, /push "route 10.20.0.0 255.255.254.0"/);
  assert.doesNotMatch(config, /client-to-client|redirect-gateway|10\.44\.|192\.168\.30\./);
  assert.match(config, /ccd-exclusive/);
  assert.equal(memberIP(c, []), '10.64.0.2');
  for (const ip of ['10.64.0.0', '10.64.0.1', '10.64.0.255', rule.from, '10.44.0.2'])
    assert.throws(() => memberIP(c, [{ ip: rule.from, revoked: true }], ip));
});
test('only the managed source and assigned members can use parallel selectors', () => {
  const p = compile(v, a);
  assert.deepEqual(p.site.remote, [c.pool]);
  assert.deepEqual(p.site.local, [c.office]);
  assert.deepEqual(settings(p, '0123456789ab').connection.children['Relay-0123456789ab'].local_ts, [
    c.pool,
  ]);
  for (const input of [
    { homeMode: 'routed' },
    { owner: 'legacy' },
    { legacyHost: '' },
    { acl: false },
    { mode: 'cutover' },
  ])
    assert.throws(() => compile({ ...v, ...input }, a));
  for (const patch of [
    { interface: 'tun1' },
    { statusFile: '/etc/passwd' },
    { rules: [{ ...rule, to: v.legacyHost }] },
    { rules: [{ ...rule, to: c.studio }] },
    { rules: [{ ...rule, from: '10.44.0.3' }] },
  ])
    assert.throws(() => compile(v, { ...a, ...patch }));
  matchPlan(p, info);
  for (const change of [
    { running: false },
    { config: { ...c, pool: c.oldPool } },
    { members: [] },
    { members: [{ ip: rule.from, revoked: true }] },
  ])
    assert.throws(() => matchPlan(p, { ...info, ...change }));
  const filter = rules(p, '0123456789ab')
    .filter((r) => r.chain === 'FORWARD')
    .map((r) => r.args.join(' '));
  assert.match(filter[0], /tun66.*10.20.0.7.*DROP/);
  assert.match(filter[2], /10.64.0.6.*10.20.0.0\/23.*ipsec.*ACCEPT/);
  assert.match(filter[3], /ESTABLISHED.*ipsec.*ACCEPT/);
  assert.ok(!filter.join(' ').includes(c.oldPool));
  assert.equal(guardRules(c).filter((x) => x[0] === 'FORWARD' && x.at(-1) === 'DROP').length, 2);
});
test('admin and CSRF checks, profile secrecy, eligibility and gateway stop order', async (t) => {
  const w = await web(t);
  const { password, cookie } = w;
  const call = (action, body = {}, token = cookie, csrf = true) =>
    w.req('relay/gateway/' + action, body, token, 'POST', csrf);
  w.g.host.backend = 'nft';
  w.g.ov = async (body) => (body.op === 'profile' ? { profile: 'sensitive-ovpn' } : info);
  w.auth.createViewer('viewer', password);
  const guest = (await w.login('viewer')).cookie;
  const req = { password, op: 'profile', data: { id: 'm1' }, revision: 1 };
  assert.equal((await call('ovStatus', {}, guest)).status, 403);
  assert.equal((await call('ovAction', req, guest)).status, 403);
  assert.equal((await call('ovAction', req, cookie, false)).status, 403);
  assert.equal((await call('ovAction', { ...req, password: 'incorrect' })).status, 403);
  assert.equal((await call('ovAction', { ...req, op: 'exec' })).status, 400);
  const prof = await call('ovAction', req);
  assert.equal(prof.cache, 'no-store');
  assert.equal(prof.value.profile, 'sensitive-ovpn');
  const check = await call('check', { values: v, access: a, revision: 0, target: 'idle' });
  assert.equal(check.status, 200, JSON.stringify(check.value));
  assert.equal((await call('up', { ticket: check.value.ticket, password })).status, 200);
  assert.equal((await call('ovAction', { ...req, op: 'stop', data: {} })).status, 409);
  assert.ok((await call('ovStatus')).value.bound);
  assert.ok(!JSON.stringify(w.q.all('SELECT * FROM events')).includes('sensitive-ovpn'));
});
const native = spawnSync('openvpn', ['--version']).status === 0;
test(
  'native OpenVPN credentials, TLS pairing and revocation marker',
  { skip: !native },
  async (t) => {
    const dir = fs.mkdtempSync(os.tmpdir() + '/ov-');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const base = dir + '/identity';
    const dgram = require('node:dgram').createSocket('udp4');
    await new Promise((resolve) => dgram.bind(0, '127.0.0.1', resolve));
    const config = { ...c, endpoint: '127.0.0.1', port: dgram.address().port };
    await new Promise((resolve) => dgram.close(resolve));
    await identity.initialize(base);
    const m = await identity.add(base, { config, members: [] }, { name: 'test', ip: rule.from });
    const profile = identity.download(base, config, m);
    assert.ok(profile.includes('<tls-crypt>'));
    assert.ok(!profile.includes(identity.read(base + '/ca.key')));
    assert.match(identity.read(base + '/ccd/' + m.id), /ifconfig-push 10.64.0.6 255.255.255.0/);
    // On unprivileged builders the peer harness verifies TLS, not kernel routing.
    const server =
      renderServer(config, base, dir)
        .replace('dev tun66', 'dev null\nlocal 127.0.0.1')
        .replace(
          /^(?:server |client-config-dir |ccd-exclusive|max-routes-per-client|max-clients|push |topology |keepalive |management ).*\n/gm,
          '',
        ) + 'tls-server\n';
    const peer = profile.replace('dev tun', 'dev null').replace(/^client/, 'tls-client');
    const start = (name, contents) => {
      const f = dir + '/' + name;
      identity.write(f, contents);
      const p = spawn('openvpn', ['--config', f], { stdio: ['ignore', 'pipe', 'pipe'] });
      p.log = '';
      for (const stream of [p.stdout, p.stderr]) stream.on('data', (b) => (p.log += b));
      t.after(() => p.kill());
      return p;
    };
    const serverProcess = start('server.conf', server);
    await delay(350);
    const client = start('client.conf', peer);
    for (let i = 0; i < 60 && !client.log.includes('Initialization Sequence Completed'); i++)
      await delay(100);
    assert.ok(
      client.log.includes('Initialization Sequence Completed'),
      serverProcess.log.slice(-500) + client.log.slice(-500),
    );
    assert.match(serverProcess.log, /VERIFY OK: depth=0/);
    identity.revoke(base, m);
    assert.throws(() => identity.download(base, config, m));
    assert.ok(fs.existsSync(base + '/revoked/' + m.serial));
    assert.ok(!fs.existsSync(base + '/ccd/' + m.id));
  },
);
