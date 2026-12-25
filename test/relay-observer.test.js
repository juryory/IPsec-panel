'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomBytes } = require('node:crypto');

async function observer(t, publicOrigin = '') {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-observe-'));
  const password = randomBytes(24).toString('hex');
  const child = spawn(process.execPath, [path.join(__dirname, '../src/server.js'), '--observe'], {
    env: {
      ...process.env,
      MOCK: '0',
      RELAY_PORT: '0',
      RELAY_ORIGIN: publicOrigin,
      RELAY_CONTROL: '0',
      PANEL_HOST: '0.0.0.0',
      RELAY_ADMIN_USER: 'observer',
      RELAY_DATA_DIR: path.join(tmp, 'observer'),
      DATA_DIR: path.join(tmp, 'production'),
      RELAY_ADMIN_PASSWORD: password,
      SWANCTL_DIR: path.join(tmp, 'swanctl'),
      VICI_SOCKET: path.join(tmp, 'missing'),
      OPENVPN_STATUS_FILE: path.join(tmp, 'missing-status'),
    },
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  let log = '';
  child.stderr.on('data', (data) => (log += data));
  const origin = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Observer timeout')), 6000);
    child.on('error', reject);
    child.once('exit', () => {
      clearTimeout(timer);
      reject(Error('Observer stopped before listening'));
    });
    child.stdout.on('data', (data) => {
      log += data;
      const url = log.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (url) {
        clearTimeout(timer);
        resolve(url[0]);
      }
    });
  });
  return { password, origin, tmp, logText: () => log };
}
test('managed console pins the HTTPS origin and sets secure cookies', async (t) => {
  const { origin, password } = await observer(t, 'https://vpn.example.com');
  async function post(extra = {}) {
    const headers = {
      'content-type': 'application/json',
      'x-requested-with': 'ipsec-panel',
      host: 'vpn.example.com',
      origin: 'https://vpn.example.com',
      'x-forwarded-proto': 'https',
      ...extra,
    };
    return new Promise((resolve, reject) => {
      const req = require('node:http').request(
        origin + '/api/login',
        { method: 'POST', headers },
        (res) => {
          res.resume();
          resolve(res);
        },
      );
      req.on('error', reject);
      req.end(JSON.stringify({ username: 'observer', password }));
    });
  }
  for (const override of [
    { host: 'bad.test' },
    { origin: 'https://bad.test' },
    { 'x-forwarded-proto': 'http' },
  ])
    assert.equal((await post(override)).statusCode, 403);
  const accepted = await post();
  assert.equal(accepted.statusCode, 200);
  assert.match(accepted.headers['set-cookie'][0], /; Secure/i);
  assert.match(accepted.headers['strict-transport-security'], /max-age=/);
});
test('observer is loopback-only, has its own session and cannot load the legacy API', async (t) => {
  const { password, origin, tmp, logText } = await observer(t);
  const headers = { 'content-type': 'application/json', 'x-requested-with': 'ipsec-panel' };
  assert.equal((await fetch(origin + '/relay/console.html', { redirect: 'manual' })).status, 302);
  const login = await fetch(origin + '/api/login', {
    method: 'POST',
    headers,
    body: JSON.stringify({ username: 'observer', password }),
  });
  assert.equal(login.status, 200);
  assert.equal((await login.json()).observe, true);
  headers.cookie = login.headers.get('set-cookie').split(';')[0];
  assert.match(headers.cookie, /^relay_observer_sid=/);
  const api = (endpoint, method = 'GET') => fetch(origin + '/api/' + endpoint, { headers, method });
  const snapshot = await (await api('relay/status')).json();
  assert.equal(snapshot.observe, true);
  assert.equal(snapshot.mock, false);
  assert.equal(snapshot.ipsec.fresh, false);
  assert.equal(snapshot.openvpn.state, 'unavailable');
  assert.equal((await api('overview')).status, 403);
  assert.equal((await api('service/reload', 'POST')).status, 403);
  const page = await (await fetch(origin + '/relay/console.html', { headers })).text();
  assert.match(page, /src="console.js"/);
  assert.doesNotMatch(page, /src="(demo|relay).js"/);
  assert.equal((await api('logout', 'POST')).status, 200);
  assert.equal((await api('relay/status')).status, 401);
  assert.ok(!logText().includes(password));
  assert.ok(fs.existsSync(path.join(tmp, 'observer', 'panel.db')));
  for (const folder of ['swanctl', 'production']) assert.ok(!fs.existsSync(path.join(tmp, folder)));
});
