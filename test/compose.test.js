'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { gzipSync, gunzipSync } = require('node:zlib');
const { setTimeout: delay } = require('node:timers/promises');
const { Manager, serve } = require('../docker/updater');
const { pack, unpack, sha, compare } = require('../docker/release');
const { latest } = require('../docker/catalog');
const { selected } = require('../docker/launcher');
const { fixture } = require('../test-support/gateway');
const { web } = require('../test-support/web');
const { call } = require('../src/gateway/bridge');
const gateway = require('../src/gateway/container');
const { defaults } = require('../public/relay/hybrid');
const bytes = pack('9.1.0');
const id = sha(bytes);
const next = { version: '9.1.0', id };
const remote = { check: async () => next, download: async () => bytes };
const local = () => ({ host: '127.0.0.1', port: 0 });
function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-app-'));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  return dir;
}
async function controller(t) {
  const dir = tmp(t),
    endpoint = local();
  const { server, manager } = serve(dir, endpoint);
  await once(server, 'listening');
  t.after(() => server.close());
  endpoint.port = server.address().port;
  manager.remote = remote;
  return { dir, endpoint, manager };
}
const ready = (m, role) => m.handle({ action: 'ready', role, epoch: m.state.epoch });
async function apply(m) {
  await ready(m, 'web');
  await ready(m, 'gateway');
  await m.handle({ action: 'check' });
  await m.handle({ action: 'install', id, epoch: m.state.epoch });
  await m.task;
}
test('catalog selects only newer stable tagged releases with a GitHub digest', () => {
  const row = {
    draft: false,
    prerelease: false,
    tag_name: 'relay-v9.1.0',
    assets: [
      { name: 'relay-app.json.gz', state: 'uploaded', size: bytes.length, digest: 'sha256:' + id },
    ],
  };
  assert.ok(compare('3.10.0', '3.9.9') > 0);
  assert.deepEqual(
    latest([row, { ...row, tag_name: 'relay-v12.0.0', prerelease: true }], '3.1.0'),
    next,
  );
  assert.equal(latest([row, { ...row, draft: true }], next.version), null);
  assert.throws(() => latest([{ ...row, assets: [] }], '3.0.0'));
  assert.equal(latest([{ ...row, tag_name: 'relay-v../test' }], '3.0.0'), null);
});
test('release integrity, immutable runtime, allowlist and bounded paths', () => {
  const files = unpack(bytes, next);
  assert.ok(files['public/relay/updates.js']);
  assert.ok(!files['docker/launcher.js']);
  assert.throws(() => unpack(Buffer.concat([bytes, Buffer.from('!')]), next), /digest/);
  for (const mutate of [
    (data) => (data.files['src/../../outside'] = 'x'),
    (data) => (data.files['docker/seed.js'] = 'x'),
    (data) => (data.runtime = 'bad'),
  ]) {
    const body = JSON.parse(gunzipSync(bytes));
    mutate(body);
    const b = gzipSync(JSON.stringify(body));
    assert.throws(() => unpack(b, { ...next, id: sha(b) }));
  }
});
test('verified activation, health of both roles, manual rollback, stale target denial', async (t) => {
  const dir = tmp(t),
    m = new Manager(dir, remote);
  const before = m.state.epoch;
  await apply(m);
  assert.equal(m.state.phase, 'verifying');
  assert.equal(selected(dir).root, path.join(dir, id));
  await ready(m, 'web');
  m.tick();
  assert.equal(m.state.phase, 'verifying');
  await ready(m, 'gateway');
  m.tick();
  assert.equal(m.state.phase, 'complete');
  await assert.rejects(m.handle({ action: 'rollback', epoch: before, id: 'base' }));
  await m.handle({ action: 'rollback', epoch: m.state.epoch, id: 'base' });
  await ready(m, 'web');
  await ready(m, 'gateway');
  m.tick();
  assert.equal(m.state.active.id, 'base');
  assert.equal(m.state.previous.id, id);
  assert.equal(new Manager(dir).state.active.id, 'base');
});
test('new worker not ready rolls back automatically even after controller restart', async (t) => {
  let now = 1000;
  const dir = tmp(t),
    m = new Manager(dir, remote, () => now);
  await apply(m);
  const restarted = new Manager(dir, remote, () => now);
  now += 121000;
  await ready(restarted, 'web');
  restarted.tick();
  assert.equal(restarted.state.active.id, 'base');
  assert.equal(restarted.state.phase, 'recovering');
  await ready(restarted, 'web');
  await ready(restarted, 'gateway');
  restarted.tick();
  assert.equal(restarted.state.phase, 'reverted');
  assert.equal(fs.existsSync(path.join(dir, id)), false);
});
test('digest mismatch, download interruption and concurrent update do not replace live app', async (t) => {
  const dir = tmp(t);
  let finish;
  const m = new Manager(dir, {
    ...remote,
    download: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  const task = apply(m);
  await delay(10);
  assert.equal(m.status().phase, 'downloading');
  await assert.rejects(m.handle({ action: 'check' }));
  assert.equal(new Manager(dir).state.phase, 'failed');
  finish(Buffer.from('damaged'));
  await task;
  assert.equal(m.state.phase, 'failed');
  assert.equal(m.state.active.id, 'base');
});
test('container gateway serializes commands and hot restart preserves the active tunnel', async (t) => {
  const { dir, g, live } = await fixture(t);
  const endpoint = local();
  let ok;
  const ready = new Promise((r) => {
    ok = r;
  });
  let stop = await gateway.serve(g, dir, ok, endpoint);
  await ready;
  const input = {
    action: 'up',
    target: 'idle',
    values: { ...defaults, host: 'vpn.intranet.test', pilotHost: '10.20.1.8', isolation: true },
    access: null,
  };
  const responses = await Promise.all([call(endpoint, input), call(endpoint, input)]);
  assert.equal(responses.filter((r) => r.result).length, 1);
  const key = live.secret;
  await stop('switch');
  assert.ok(live.network);
  const other = local();
  stop = await gateway.serve(g, dir, () => {}, other);
  const status = (await call(other, { action: 'inspect' })).result;
  assert.ok(status.health.loaded);
  assert.ok(!JSON.stringify(status).includes(key));
  assert.equal(live.calls.filter((s) => s === 'load-shared').length, 1);
  await stop('shutdown');
  assert.ok(!live.network);
  assert.equal(g.store.read().secret, key);
});
test('only a reauthenticated admin can request a pinned update through HTTP', async (t) => {
  const w = await web(t);
  const api = (name, body = {}, cookie = w.cookie) => w.req('relay/updates/' + name, body, cookie);
  assert.equal((await api('status')).status, 403);
  const { manager, endpoint } = await controller(t);
  w.config.updateSocket = endpoint;
  assert.equal((await api('status', {}, null)).status, 401);
  w.auth.createViewer('viewer', w.password);
  assert.equal((await api('check', {}, (await w.login('viewer')).cookie)).status, 403);
  assert.equal((await w.req('relay/updates/check', {}, w.cookie, 'POST', false)).status, 403);
  await ready(manager, 'web');
  await ready(manager, 'gateway');
  const status = await api('check');
  assert.equal(status.value.available.id, id);
  assert.equal(status.value.busy, false);
  const data = { epoch: status.value.epoch, id, password: w.password };
  assert.equal((await api('install', { ...data, url: 'arbitrary' })).status, 400);
  assert.equal((await api('install', { ...data, password: 'bad' })).status, 403);
  assert.equal((await api('install', { ...data, id: 'a'.repeat(64) })).status, 409);
  assert.equal((await api('install', data)).status, 200);
  assert.equal((await api('install', data)).status, 409);
  assert.equal((await w.req('relay/gateway/probe', { target: 'idle' }, w.cookie)).status, 409);
  assert.ok(!JSON.stringify(w.q.all('SELECT * FROM events')).includes(w.password));
});
test(
  'actual launcher starts Web, upgrades a running worker and falls back when replacement crashes',
  { timeout: 40000 },
  async (t) => {
    const { manager: m, dir, endpoint } = await controller(t);
    let clock = Date.now();
    m.clock = () => clock;
    const env = {
      ...process.env,
      RELAY_DATA_DIR: path.join(dir, 'private'),
      RELAY_ADMIN_PASSWORD: '',
      RELAY_ADMIN_FILE: '',
      RELAY_ROLE: 'web',
      RELAY_HOST: 'console.lab.test',
      RELAY_PORT: '0',
      NODE_PATH: path.resolve(__dirname, '../node_modules'),
      MOCK: '0',
    };
    const worker = spawn(
      process.execPath,
      [
        '-e',
        "require('./docker/launcher').supervise('web',process.argv[1],JSON.parse(process.argv[2]))",
        dir,
        JSON.stringify(endpoint),
      ],
      { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: path.resolve(__dirname, '..') },
    );
    let log = '';
    worker.stdout.on('data', (b) => (log += b));
    worker.stderr.on('data', (b) => (log += b));
    t.after(async () => {
      if (worker.exitCode === null && worker.signalCode === null) {
        const done = once(worker, 'exit');
        worker.kill();
        await done;
      }
    });
    async function until(fn) {
      for (let i = 0; i < 120; i++) {
        if (fn()) return;
        await delay(80);
      }
      assert.fail('worker not ready ' + log.slice(-550));
    }
    await until(() => m.online('web'));
    const seed = fs.readFileSync(path.join(env.RELAY_DATA_DIR, 'initial-password.txt'), 'utf8');
    await apply(m);
    await ready(m, 'gateway');
    await until(() => m.online('web'));
    m.tick();
    assert.equal(m.state.phase, 'complete');
    const bad = JSON.parse(gunzipSync(bytes));
    bad.version = '9.2.0';
    bad.files['src/server.js'] = 'process.exit(3)';
    const broken = gzipSync(JSON.stringify(bad));
    const target = { version: bad.version, id: sha(broken) };
    m.remote = { check: async () => target, download: async () => broken };
    await m.handle({ action: 'check' });
    await m.handle({ action: 'install', id: target.id, epoch: m.state.epoch });
    await m.task;
    await delay(3100);
    assert.ok(!m.online('web'));
    clock += 121000;
    m.tick();
    await ready(m, 'gateway');
    await until(() => m.online('web'));
    m.tick();
    assert.equal(m.state.phase, 'reverted');
    assert.equal(m.state.active.id, id);
    assert.equal(fs.readFileSync(path.join(env.RELAY_DATA_DIR, 'initial-password.txt'), 'utf8'), seed);
  },
);

test('first install reads the private seed on stdin and never replaces existing credentials', (t) => {
  const dir = tmp(t);
  const env = {
    ...process.env,
    RELAY_ROLE: 'web',
    RELAY_HOST: 'panel.test',
    RELAY_ADMIN_USER: 'operator',
    RELAY_DATA_DIR: dir,
  };
  const hash = require('node:crypto').randomBytes(32).toString('base64');
  const seed = {
    username: 'operator',
    hash: 'scrypt$16384$8$5$' + require('node:crypto').randomBytes(16).toString('base64') + '$' + hash,
  };
  const init = () =>
    require('node:child_process').spawnSync(process.execPath, [require.resolve('../docker/seed')], {
      input: JSON.stringify(seed),
      encoding: 'utf8',
      env,
    });
  const created = init();
  assert.equal(created.status, 0);
  assert.ok(!created.stdout.includes(hash));
  assert.ok(!fs.existsSync(path.join(dir, 'initial-password.txt')));
  assert.notEqual(init().status, 0);
  const db = new (require('node:sqlite').DatabaseSync)(path.join(dir, 'panel.db'));
  assert.equal(db.prepare('SELECT password_hash FROM admin').get().password_hash, seed.hash);
  db.close();
});
