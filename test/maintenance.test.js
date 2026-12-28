'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { web } = require('../test-support/web');
const { compile } = require('../src/gateway/spec');
const { defaults } = require('../public/relay/hybrid');
const { source } = require('../src/ov/model');
const maintenance = require('../src/maintenance');
async function setup(t) {
  const w = await web(t);
  const { host, g, store, live } = w;
  const config = {
    office: '10.20.0.0/23',
    studio: '192.168.30.0/24',
    pool: '10.64.0.0/24',
    oldPool: '10.48.0.0/24',
    endpoint: 'vpn.cloud.test',
    port: 1194,
    dns: '',
  };
  const input = {
    ...defaults,
    office: config.office,
    studio: config.studio,
    pool: config.pool,
    host: config.endpoint,
    mode: 'parallel',
    homeMode: 'nat',
    owner: 'released',
    acl: true,
    legacyHost: '10.20.0.7',
  };
  const original = {
    name: 'first',
    ip: '10.64.0.2',
    id: 'm' + 'a'.repeat(32),
    created: Date.now(),
    online: true,
  };
  const access = {
    ...source,
    rules: [{ from: original.ip, to: input.office, protocol: 'all', port: null }],
  };
  const state = {
    available: true,
    running: true,
    enabled: true,
    backend: 'nft',
    config,
    revision: 1,
    members: [original],
  };
  const ops = [];
  g.ov = async ({ op, data, revision }) => {
    if (op === 'status') return state;
    ops.push(op);
    if (op === 'studioRoutes') return { synced: true };
    assert.equal(revision, state.revision);
    if (op === 'add') {
      state.members.push({
        ...data,
        id: 'm' + String(state.revision++).repeat(32),
        created: Date.now(),
      });
    } else if (op === 'profile') return { profile: 'private-test-profile', id: data.id };
    else assert.equal(op, 'kick');
    return state;
  };
  host.backend = 'nft';
  await g.up(compile(input, access));
  store.write({
    ...store.read(),
    studio: { router: '192.168.30.1', wan2: '192.168.30.100', rules: [] },
  });
  host.ip = async () => [{ dev: 'tun66' }];
  host.ipt = async () => false;
  host.filterDelta = async () => {};
  live.calls.length = 0;
  return { ...w, state, ops };
}
test('session grants, enrollment and one-time downloads over the authenticated web and gateway bridge', async (t) => {
  const { cookie, password, login, req, auth, live, store, host, state, ops, q } = await setup(t);
  const api = (action, body = {}, sid = cookie) => req('relay/gateway/' + action, body, sid);
  const ov = (op, data, extra = {}, sid = cookie) =>
    api('ovAction', { op, data, revision: state.revision, ...extra }, sid);
  const status = async (sid = cookie) =>
    (await req('relay/status', null, sid, 'GET')).value.maintenance;
  const manage = (body, sid = cookie, csrf = true) =>
    req('relay/maintenance', body, sid, 'POST', csrf);
  const sid = q.get('SELECT token_hash FROM sessions').token_hash;
  const initial = maintenance.current(sid);
  assert.ok((await status()).remaining > 880);
  assert.ok((await status()).remaining <= 900);
  auth.createViewer('viewer', password);
  const viewer = (await login('viewer')).cookie;
  assert.equal(await status(viewer), undefined);
  assert.equal((await manage({ op: 'unlock', password }, viewer)).status, 403);
  assert.equal((await manage({ op: 'lock' }, cookie, false)).status, 403);
  const second = (await login()).cookie;
  const { target } = (await api('inspect')).value;
  for (const action of ['psk', 'rotate', 'restart', 'down', 'forget', 'repair', 'resume'])
    assert.equal((await api(action, { target })).status, 428);
  assert.equal((await api('studio', { target, studio: null })).status, 428);
  for (const op of ['revoke', 'profile', 'stop', 'start'])
    assert.equal((await ov(op, { id: state.members[0].id })).status, 428);
  const ip = (await api('ovStatus')).value.nextIP;
  assert.equal(ip, '10.64.0.3');
  const data = { name: 'desk', ip };
  const rule = { from: ip, to: '10.20.0.19', protocol: 'tcp', port: 443 };
  const changes = {
    ip,
    office: [rule],
    studio: [{ ...rule, to: '192.168.30.17', protocol: 'udp', port: 5000 }],
  };
  const grant = { changes, target };
  const whole = { target, changes: { ...changes, office: [{ ...rule, to: state.config.office }] } };
  assert.equal((await api('permissions', whole)).status, 428);
  assert.equal((await ov('add', data, { grant: whole })).status, 428);
  assert.equal((await ov('add', data, { grant: { ...grant, target: 'stale' } })).status, 400);
  assert.equal(
    (await ov('add', data, { grant: { target, changes: { ...changes, ip: state.members[0].ip } } }))
      .status,
    400,
  );
  assert.equal(
    (
      await ov('add', data, {
        grant: { target, changes: { ...changes, office: [{ ...rule, to: '10.20.0.7' }] } },
      })
    ).status,
    400,
  );
  assert.equal(state.members.length, 1);
  const r = await ov('add', data, { grant });
  assert.equal(r.status, 200, JSON.stringify(r.value));
  assert.equal(r.value.grantError, undefined);
  const { id } = r.value.created;
  assert.deepEqual(store.read().studio.rules, changes.studio);
  assert.deepEqual(store.read().access.rules.slice(1), changes.office);
  assert.deepEqual((await status()).firstDownloads, [id]);
  assert.equal((await ov('profile', { id }, {}, second)).status, 428);
  assert.equal((await ov('profile', { id }, {}, viewer)).status, 403);
  const files = await Promise.all([ov('profile', { id }), ov('profile', { id })]);
  assert.equal(files.filter((f) => f.value.profile === 'private-test-profile').length, 1);
  assert.equal((await ov('profile', { id })).status, 428);
  assert.equal((await ov('profile', { id }, { password })).status, 200);
  assert.equal(maintenance.current(sid).until, initial.until);
  assert.equal(
    (
      await api('permissions', {
        changes: { ...changes, office: [] },
        target: (await api('inspect')).value.target,
      })
    ).status,
    200,
  );
  host.ip = async () => [{ dev: 'wrong' }];
  const next = '10.64.0.4';
  const partial = await ov(
    'add',
    { ip: next, name: 'new' },
    {
      grant: {
        target: (await api('inspect')).value.target,
        changes: { ip: next, office: [{ ...rule, from: next }], studio: [] },
      },
    },
  );
  assert.equal(partial.status, 200);
  assert.match(partial.value.grantError, /不要重复/);
  assert.equal((await ov('profile', { id: partial.value.created.id })).status, 428);
  assert.ok(!store.read().access.rules.some((r) => r.from === next));
  assert.equal(ops.filter((o) => o === 'add').length, 2);
  assert.ok(
    !live.calls.some((o) =>
      ['terminate', 'unload-conn', 'load-shared', 'unload-shared'].includes(o),
    ),
  );
  const last = (await ov('add', { ip: '', name: 'router' })).value.created;
  assert.ok((await status()).firstDownloads.includes(last.id));
  initial.until = 0;
  assert.equal((await ov('profile', { id: last.id })).status, 428);
  assert.equal((await ov('add', { ip: '', name: 'expired' })).status, 428);
  assert.equal((await manage({ op: 'unlock', password: 'invalid' })).status, 403);
  assert.equal((await status()).remaining, 0);
  assert.equal((await manage({ op: 'unlock', password })).status, 200);
  assert.equal((await ov('profile', { id: last.id })).status, 428);
  assert.equal((await manage({ op: 'lock' })).status, 200);
  assert.ok((await status(second)).remaining > 0);
  assert.equal((await ov('kick', { id })).status, 200);
  assert.equal((await api('rekey', { target })).status, 428);
  assert.equal((await ov('add', { ip: '', name: 'locked' })).status, 428);
  assert.equal((await ov('add', { ip: '', name: 'renewed' }, { password })).status, 200);
  assert.ok((await status()).remaining > 0);
  const log = JSON.stringify(q.all('SELECT * FROM events'));
  assert.ok(!log.includes(password) && !log.includes('private-test-profile'));
  assert.match(log, /首次下载/);
  await req('logout', {}, cookie);
  assert.equal(maintenance.current(sid), undefined);
  assert.equal((await manage({ op: 'unlock', password })).status, 401);
  auth.setAdminPassword('operator', password + '1');
  assert.equal((await manage({ op: 'lock' }, second)).status, 401);
});
