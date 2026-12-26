'use strict';
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { web } = require('../test-support/web');
const { control } = require('../src/gateway/operations');
const { call } = require('../src/gateway/bridge');
const { defaults } = require('../public/relay/hybrid');
const values = { ...defaults, host: 'cloud.lab.test', pilotHost: '10.20.1.9', isolation: true };
const input = { target: 'idle', values, access: null, revision: 0 };
let w, api;
before(async (t) => {
  w = await web(t);
  api = (action, body = {}, cookie = w.cookie) => w.req('relay/gateway/' + action, body, cookie);
});
test('socket activation framing also works on inherited stdin and stdout', async (t) => {
  const server = net.createServer((sock) => {
    const p = spawn(process.execPath, [require.resolve('../scripts/gateway'), 'rpc'], {
      stdio: [sock, sock, 'ignore'],
    });
    sock.destroy();
    p.on('error', () => {});
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const res = await call({ host: '127.0.0.1', port: server.address().port }, { action: 'sources' });
  assert.ok(Array.isArray(res.result.interfaces));
});
test('no controller, anonymous, CSRF and viewer requests cannot touch privileged actions', async () => {
  const { config, req, cookie, auth, password } = w;
  const socket = config.gatewaySocket;
  config.gatewaySocket = null;
  assert.equal((await api('inspect')).status, 403);
  config.gatewaySocket = socket;
  assert.equal((await api('inspect', {}, null)).status, 401);
  assert.equal((await req('relay/gateway/check', input, cookie, 'POST', false)).status, 403);
  auth.createViewer('guest', password);
  const viewer = await w.login('guest');
  assert.equal((await api('inspect', {}, viewer.cookie)).status, 403);
  assert.equal((await api('psk', { password, target: 'idle' }, viewer.cookie)).status, 403);
  assert.equal((await req('relay/status', null, viewer.cookie, 'GET')).value.managed, false);
  assert.equal((await api('shell')).status, 400);
  assert.equal((await api('inspect', { path: '/tmp' })).status, 400);
});
test('root broker rejects arbitrary actions, untrusted paths and hidden arguments', async () => {
  await assert.rejects(control(w.g, { action: 'exec' }), /未允许/);
  await assert.rejects(control(w.g, { action: 'sources', file: 'test' }), /字段/);
  const access = {
    interface: 'tun0',
    statusFile: '/tmp/not-a-status',
    rules: [{ from: '10.48.0.8', to: '10.20.1.6', protocol: 'tcp', port: 443 }],
  };
  const prod = { ...values, mode: 'cutover', owner: 'released', acl: true };
  const r = await api('check', { ...input, values: prod, access });
  assert.equal(r.status, 409);
  assert.match(r.value.error, /OpenVPN/);
  assert.equal(w.store.read(), null);
});
test('preflight bound to exact payload, session and draft version, only usable once', async () => {
  const { password, login } = w;
  const pre = await api('check', input);
  assert.equal(pre.status, 200);
  assert.equal(w.store.read(), null);
  const ticket = pre.value.ticket;
  assert.equal((await api('up', { ticket, password }, (await login()).cookie)).status, 409);
  assert.equal((await api('up', { ticket, password, values })).status, 400);
  assert.equal((await api('up', { ticket, password: 'wrong' })).status, 403);
  assert.equal(w.store.read(), null);
  const up = await api('up', { ticket, password });
  assert.equal(up.status, 200);
  assert.equal((await api('up', { ticket, password })).status, 409);
  const details = (await api('inspect')).value;
  assert.equal(details.active.values.pilotHost, values.pilotHost);
  assert.equal(details.active.steps.length, 3);
  assert.ok(!JSON.stringify(details).includes(w.live.secret));
  assert.ok(!JSON.stringify(up).includes(w.live.secret));
});
test('PSK disclosure requires password and a matching instance; audit is secret-free', async () => {
  const { target } = (await api('inspect')).value;
  const { password } = w;
  assert.equal((await api('psk', { target, password: 'bad' })).status, 403);
  const read = await api('psk', { target, password });
  assert.equal(read.cache, 'no-store');
  assert.equal(read.value.secret, w.live.secret);
  assert.equal((await api('rotate', { target, password })).status, 200);
  assert.notEqual(w.live.secret, read.value.secret);
  assert.equal((await api('down', { target, password })).status, 409);
  const audit = JSON.stringify(w.q.all('SELECT * FROM events'));
  for (const value of [password, w.live.secret, read.value.secret]) assert.ok(!audit.includes(value));
});
test('pause, resume with original PSK, forget and log without exposing state files', async () => {
  const { password, live } = w;
  const act = async (name) => api(name, { target: (await api('inspect')).value.target, password });
  const key = live.secret;
  const original = (await api('inspect')).value.target;
  assert.equal((await act('down')).status, 200);
  assert.ok(!live.network);
  const paused = (await api('inspect')).value;
  assert.ok(paused.paused);
  assert.ok(!JSON.stringify(paused).includes(key));
  assert.equal((await act('resume')).status, 200);
  assert.equal(live.secret, key);
  assert.equal((await api('down', { target: original, password })).status, 409);
  assert.equal((await act('down')).status, 200);
  assert.equal((await act('forget')).status, 200);
  assert.equal((await api('inspect')).value.target, 'idle');
});
test('an intervening draft save invalidates deployment and preserves grants without approval', async () => {
  const ticket = (await api('check', input)).value.ticket;
  const access = {
    interface: 'tun0',
    statusFile: '/run/openvpn/server.status',
    rules: [{ from: '10.48.0.9', to: '10.20.0.19', protocol: 'icmp', port: null }],
  };
  const prod = { ...values, mode: 'cutover', owner: 'released', acl: true };
  const save = await w.req('relay/plan', { revision: 0, values: prod, access }, w.cookie, 'PUT');
  assert.equal(save.status, 200);
  assert.equal(save.value.values.acl, false);
  assert.deepEqual(save.value.access, access);
  assert.equal((await api('up', { ticket, password: w.password })).status, 409);
  assert.equal(w.store.read(), null);
});
test('formal grant changes keep the 站点网关 identity and secret only for an unchanged site', async (t) => {
  const { g, store, live } = await require('../test-support/gateway').fixture(t);
  const values2 = { ...values, mode: 'cutover', owner: 'released', acl: true };
  const access = {
    interface: 'tun0',
    statusFile: '/run/openvpn/server.status',
    rules: [{ from: '10.48.0.9', to: '10.20.0.19', protocol: 'tcp', port: 443 }],
  };
  const discover = async () => ({ interfaces: [access.interface], files: [access.statusFile] });
  const apply = async (action) =>
    control(
      g,
      {
        action,
        target: (await control(g, { action: 'inspect' })).target,
        ...(['up', 'check'].includes(action) ? { values: values2, access } : {}),
      },
      discover,
    );
  await apply('up');
  const key = live.secret,
    id = store.read().id;
  await apply('down');
  access.rules[0].port = 8080;
  assert.equal((await apply('check')).reuse, true);
  live.fail = 'load-conn';
  await assert.rejects(apply('up'));
  assert.equal(store.read(), null);
  assert.equal((await control(g, { action: 'inspect' })).paused.access.rules[0].port, 443);
  live.fail = null;
  assert.equal((await apply('up')).reuse, true);
  assert.equal(store.read().access.rules[0].port, 8080);
  assert.equal(store.read().id, id);
  assert.equal(live.secret, key);
  await apply('down');
  values2.siteId = 'newsite.lab.test';
  assert.equal((await apply('check')).reuse, false);
  await apply('up');
  assert.notEqual(live.secret, key);
});
test('restart needs reauthentication and accepts no service names', async () => {
  const { host, password } = w;
  let queued = 0;
  host.restart = async (...args) => {
    assert.deepEqual(args, []);
    queued++;
  };
  assert.equal((await api('restart', { target: 'idle', password: 'wrong' })).status, 403);
  assert.equal((await api('restart', { target: 'idle', password, unit: 'arbitrary' })).status, 400);
  assert.equal(queued, 0);
  assert.equal((await api('restart', { target: 'idle', password })).value.state, 'queued');
  assert.equal(queued, 1);
  const { Linux } = require('../src/gateway/linux');
  const calls = [];
  await new Linux(async (cmd, args) => {
    calls.push([cmd, ...args]);
    return { stdout: '' };
  }).restart();
  assert.deepEqual(calls, [
    [
      'systemctl',
      '--no-block',
      'restart',
      'strongswan.service',
      'relay-gateway.service',
      'relay-status.timer',
    ],
  ]);
});
test('resetting a viewer password invalidates its sessions only', async () => {
  const { req, cookie, login, password, auth } = w;
  auth.createViewer('visitor', password);
  const signed = await login('visitor');
  const id = w.q.get("SELECT id FROM console_viewers WHERE username='visitor'").id;
  const update = 'relay/accounts/' + id;
  const next = { username: 'visitor', password: password + '2' };
  assert.equal((await req(update, next, signed.cookie, 'PUT')).status, 403);
  assert.equal((await req(update, { password: 'short' }, cookie, 'PUT')).status, 400);
  assert.equal((await req(update, next, cookie, 'PUT')).status, 200);
  assert.equal((await req('relay/status', null, signed.cookie, 'GET')).status, 401);
  assert.equal((await login('visitor')).status, 401);
  assert.equal((await req('login', next)).status, 200);
  assert.equal((await api('inspect')).status, 200);
});
test('password retry limit is enforced before the control channel', async () => {
  for (let i = 0; i < 5; i++)
    assert.equal((await api('psk', { target: 'idle', password: 'bad' })).status, 403);
  assert.equal((await api('psk', { target: 'idle', password: w.password })).status, 429);
});
