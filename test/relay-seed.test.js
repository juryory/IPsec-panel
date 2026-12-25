'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const crypto = require('node:crypto');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-seed-'));
const file = path.join(dir, 'seed.json');
process.argv.push('--observe');
delete process.env.RELAY_ADMIN_USER;
process.env.RELAY_DATA_DIR = dir;
process.env.RELAY_ADMIN_FILE = file;
const auth = require('../src/auth');
const { db } = require('../src/db');
after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
const random = () => crypto.randomBytes(24).toString('hex');
test('rejects invalid bootstrap without seeding an account', () => {
  fs.writeFileSync(file, '{}', { mode: 0o600 });
  assert.throws(() => auth.ensureAdmin(), /初始化文件/);
  assert.equal(auth.adminName(), '');
});
test('private salted bootstrap initializes juryory only once and password changes revoke sessions', () => {
  const password = random();
  fs.writeFileSync(file, JSON.stringify({ username: 'juryory', hash: auth.hashPassword(password) }));
  assert.equal(auth.ensureAdmin().username, 'juryory');
  assert.ok(!fs.existsSync(path.join(dir, 'initial-password.txt')));
  const req = { ip: '127.0.0.1', headers: {} };
  const res = {
    setHeader(k, v) {
      req.headers.cookie = v.split(';')[0];
    },
  };
  assert.equal(auth.login(req, res, 'juryory', password).role, 'admin');
  assert.equal(auth.currentSession(req).role, 'admin');
  const replacement = random();
  auth.setAdminPassword('juryory', replacement);
  assert.equal(auth.currentSession(req), null);
  assert.equal(auth.ensureAdmin(), null);
  assert.throws(() => auth.login(req, res, 'juryory', password), /密码错误/);
  assert.equal(auth.login(req, res, 'juryory', replacement).role, 'admin');
  assert.throws(() => auth.login(req, res, 'juryory', random()), /密码错误/);
  for (let i = 0; i < 4; i++) assert.throws(() => auth.login(req, res, 'juryory', random()), /密码错误/);
  assert.throws(() => auth.login(req, res, 'juryory', replacement), /登录失败次数/);
});
