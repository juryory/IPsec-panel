'use strict';
const { test, after, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const express = require('express');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-api-'));
const file = path.join(tmp, 'openvpn.status');
Object.assign(process.env, {
  DATA_DIR: tmp,
  MOCK: '1',
  OPENVPN_STATUS_FILE: file,
  ADMIN_USER: 'localtest',
  ADMIN_PASSWORD: crypto.randomBytes(32).toString('hex'),
});
const { db, q } = require('../src/db');
const { parseStatus, readOpenVPN, inventory, checkConflicts } = require('../src/relay-status');
const { defaults, plan } = require('../public/relay/hybrid');
const auth = require('../src/auth');
const monitor = require('../src/monitor');
const { now } = require('../src/util');
const { randomBytes } = crypto;
const site = {
  name: 'office',
  local_id: 'office.corp.test',
  enabled: 1,
  subnets: ['10.20.0.0/23', '10.50.0.0/24'],
  wan_interface: 'WAN1',
};
const state = {
  tunnel: { cidr: '10.10.0.0/24' },
  settings: { site_mesh: '0' },
  sites: [site],
  users: [],
};
const approved = { ...defaults, mode: 'cutover', owner: 'released', acl: true, host: 'hub.corp.test' };
const status = (stamp, delim = ',') =>
  [
    'TITLE,OpenVPN 2.6',
    'TIME,Local time,' + stamp,
    'HEADER,CLIENT_LIST,Common Name,Real Address,Virtual Address,Bytes Received,Bytes Sent,Username',
    'CLIENT_LIST,studio,192.0.2.80:12345,10.48.0.15,402,952,private-name',
    'HEADER,ROUTING_TABLE,Virtual Address,Common Name,Real Address',
    'ROUTING_TABLE,10.20.0.0/23,studio,192.0.2.80:12345',
    'END',
  ]
    .join('\r\n')
    .replaceAll(',', delim);
let server, origin, cookie;
async function req(p, { method = 'GET', body, session = true, header = true } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (session) headers.cookie = cookie;
  if (header) headers['x-requested-with'] = 'ipsec-panel';
  return fetch(origin + '/api/' + p, { headers, method, body: body ? JSON.stringify(body) : undefined });
}
before(async () => {
  fs.writeFileSync(file, status(now()));
  auth.ensureAdmin();
  q.run(
    'INSERT INTO sites(name,local_id,psk,subnets,ssh_password) VALUES(?,?,?,?,?)',
    site.name,
    site.local_id,
    'test-private-psk',
    JSON.stringify(site.subnets),
    'ssh-secret-test',
  );
  q.run('INSERT INTO users(username,nt_hash) VALUES(?,?)', 'editor', 'nt-private');
  await monitor.poll();
  const app = express();
  app.use('/api', express.json(), require('../src/api'));
  app.use((err, req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
  server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  origin = 'http://127.0.0.1:' + server.address().port;
  const login = await req('login', {
    session: false,
    method: 'POST',
    body: { username: 'localtest', password: process.env.ADMIN_PASSWORD },
  });
  assert.equal(login.status, 200);
  cookie = login.headers.get('set-cookie').split(';')[0];
});
after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
for (const [name, delim] of [
  ['v2', ','],
  ['v3', '\t'],
])
  test('OpenVPN ' + name + ' only returns display fields', () => {
    const o = parseStatus(status(300, delim), 310, 180);
    assert.deepEqual(o.sessions, [{ name: 'studio', ip: '10.48.0.15', rx: 402, tx: 952 }]);
    assert.deepEqual(o.routes, [{ name: 'studio', cidr: site.subnets[0] }]);
    assert.doesNotMatch(JSON.stringify(o), /private-name|192\.0\.2\.80/);
  });
test('invalid and truncated status never reports a healthy server', () => {
  for (const s of [
    'fake',
    'END',
    status(300).slice(0, -4),
    status(300).replace('402', 'NaN'),
    status(500),
  ])
    assert.throws(() => parseStatus(s, 300, 180));
});
test('stale snapshots discard client activity and routes', () => {
  assert.deepEqual(parseStatus(status(300), 600, 180), {
    ts: 300,
    state: 'stale',
    sessions: [],
    routes: [],
  });
});
test('unconfigured and missing sources are distinct', async () => {
  assert.equal((await readOpenVPN('', now())).state, 'disabled');
  assert.equal((await readOpenVPN('relative.txt', now())).state, 'unavailable');
  assert.equal((await readOpenVPN(tmp, now())).state, 'unavailable');
  assert.equal((await readOpenVPN(path.join(tmp, 'not-there'), now())).state, 'unavailable');
});
test('live view handles IKE only, one child, complete coverage, residual and stale status', () => {
  const session = { entity: 'site:office', state: 'ESTABLISHED', children: [] };
  const sample = { ts: 1000, conns: [session] };
  const current = () => inventory(state, sample, 1000, 30).sites[0];
  assert.equal(current().status, 'ike');
  session.children.push({
    state: 'INSTALLED',
    localTs: [state.tunnel.cidr],
    remoteTs: [site.subnets[0]],
  });
  assert.equal(current().status, 'partial');
  assert.equal(current().missing[0].remote, site.subnets[1]);
  session.children.push({ state: 'INSTALLED', localTs: ['10.77.0.0/24'], remoteTs: [site.subnets[1]] });
  assert.equal(current().status, 'partial');
  session.children[1].localTs = [state.tunnel.cidr];
  assert.equal(current().status, 'installed');
  const off = { ...state, sites: [{ ...site, enabled: 0 }] };
  assert.equal(inventory(off, sample, 1000, 30).sites[0].status, 'residual');
  assert.equal(inventory(state, sample, 1300, 30).sites[0].status, 'unknown');
  sample.error = 'bad';
  assert.equal(current().status, 'unknown');
});
test('old routes and studio overlap detected even with confirmations', () => {
  const ovpn = parseStatus(status(300), 310, 180);
  const st = { ...state, sites: [{ ...site, subnets: [defaults.studio] }] };
  assert.match(checkConflicts(plan(approved), st, ovpn).join(' '), /扩展网.*OpenVPN/);
});
test('authentication and CSRF checks cover status, review and draft', async () => {
  for (const [p, method] of [
    ['status', 'GET'],
    ['plan', 'GET'],
    ['plan', 'PUT'],
    ['check', 'POST'],
  ]) {
    assert.equal((await req('relay/' + p, { session: false, method })).status, 401);
    if (method !== 'GET') assert.equal((await req('relay/' + p, { header: false, method })).status, 403);
  }
});
test('API returns real data shapes without secrets and prevents caching', async () => {
  const res = await req('relay/status');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const data = await res.json();
  assert.equal(data.mock, true);
  assert.equal(data.ipsec.sites[0].status, 'installed');
  assert.equal(data.openvpn.sessions[0].name, 'studio');
  assert.doesNotMatch(
    JSON.stringify(data),
    /test-private-psk|ssh-secret-test|nt-private|private-name|192\.0\.2\.80/,
  );
});
test('review works without changing database or releasing old routes', async () => {
  const r = await req('relay/check', { method: 'POST', body: approved });
  assert.equal(r.status, 200);
  assert.match((await r.json()).warnings.join(' '), /OpenVPN.*10\.20\.0\.0/);
  assert.equal((await (await req('relay/plan')).json()).revision, 0);
});
test('invalid plan, secret input and overlapping networks are rejected', async () => {
  for (const values of [
    {},
    { ...approved, psk: randomBytes(8).toString('hex') },
    { ...approved, studio: approved.office },
  ]) {
    const r = await req('relay/plan', { method: 'PUT', body: { revision: 0, values } });
    assert.equal(r.status, 400);
  }
});
test('only one concurrent writer wins, restored drafts cannot assert clearance', async () => {
  const put = () => req('relay/plan', { method: 'PUT', body: { revision: 0, values: approved } });
  const result = await Promise.all([put(), put()]);
  assert.deepEqual(result.map((r) => r.status).sort(), [200, 409]);
  const p = await (await req('relay/plan')).json();
  assert.equal(p.revision, 1);
  assert.equal(p.values.owner, 'legacy');
  assert.equal(p.values.acl, false);
  assert.equal(q.get('SELECT COUNT(*) n FROM sites').n, 1);
  assert.equal(q.get("SELECT COUNT(*) n FROM events WHERE type='plan'").n, 1);
  assert.equal(fs.existsSync(path.join(tmp, 'swanctl')), false);
});

test('independent inventory flags an active unregistered office selector', () => {
  const stateOnly = { ...state, sites: [] };
  const p = plan(approved);
  const snapshot = {
    ts: 1000,
    conns: [
      {
        entity: 'site:Branch-Test',
        kind: 'site',
        label: 'Branch-Test',
        up: true,
        state: 'ESTABLISHED',
        children: [{ state: 'INSTALLED', remoteTs: [p.input.office], localTs: ['10.90.0.1/32'] }],
      },
    ],
  };
  const s = inventory(stateOnly, snapshot, 1000, 30).sites[0];
  assert.equal(s.status, 'observed');
  assert.deepEqual(s.nets, [p.input.office]);
  assert.ok(
    checkConflicts(p, stateOnly, { state: 'ready', routes: [] }, snapshot, 1000, 30).some((x) =>
      x.includes('覆盖主网'),
    ),
  );
  assert.deepEqual(inventory(stateOnly, snapshot, 1200, 30).sites, []);
});

test('observer lists IKE users once without assuming they have a local account', () => {
  const user = { kind: 'user', label: 'guest', entity: 'user:guest', up: true };
  const snapshot = { ts: 500, conns: [user, { ...user, up: false }] };
  assert.deepEqual(inventory(state, snapshot, 501, 30).members, [
    { name: 'guest', enabled: null, online: true },
  ]);
  assert.deepEqual(inventory(state, snapshot, 700, 30).members, []);
});

test('viewer sessions only read status and are revoked immediately on removal', async () => {
  const password = crypto.randomBytes(16).toString('hex');
  const username = 'viewer';
  const accounts = 'relay/accounts';
  const create = (body) => req(accounts, { method: 'POST', body });
  assert.equal((await create({ username: 'LOCALTEST', password })).status, 409);
  assert.equal((await create({ username, password })).status, 201);
  assert.equal((await create({ username, password })).status, 409);
  const list = await (await req(accounts)).json();
  assert.equal(list[0].username, username);
  assert.ok(!JSON.stringify(list).includes('password'));
  const login = await req('login', { method: 'POST', session: false, body: { username, password } });
  assert.equal((await login.json()).role, 'viewer');
  const headers = {
    'x-requested-with': 'ipsec-panel',
    cookie: login.headers.get('set-cookie').split(';')[0],
  };
  const get = (p, method = 'GET') => fetch(origin + '/api/' + p, { headers, method });
  assert.equal((await (await get('session')).json()).username, username);
  assert.equal((await (await get('relay/status')).json()).role, 'viewer');
  for (const url of ['overview', 'settings', 'relay/plan', accounts, 'users', 'sites'])
    assert.equal((await get(url)).status, 403);
  for (const [url, verb] of [
    ['service/reload', 'POST'],
    ['admin', 'PUT'],
    [accounts, 'POST'],
    ['relay/plan', 'PUT'],
  ])
    assert.equal((await get(url, verb)).status, 403);
  assert.equal((await req(accounts + '/' + list[0].id, { method: 'DELETE' })).status, 200);
  assert.equal((await get('relay/status')).status, 401);
  assert.equal((await req('relay/status')).status, 200);
});
