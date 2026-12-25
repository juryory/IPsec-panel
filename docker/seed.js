'use strict';
const fs = require('node:fs');
process.argv.push('--observe');
process.umask(0o077);
const file = require('node:path').join(
  require('node:os').tmpdir(),
  'relay-bootstrap-' + require('node:crypto').randomUUID() + '.json',
);
process.env.RELAY_ADMIN_FILE = file;
process.env.RELAY_ORIGIN = 'https://' + process.env.RELAY_HOST;
const { ensureAdmin, adminName } = require('../src/auth');
if (adminName()) throw Error('已有管理员，禁止用初始化文件覆盖。');
try {
  fs.writeFileSync(file, fs.readFileSync(0), { mode: 0o600, flag: 'wx' });
  ensureAdmin();
} finally {
  fs.rmSync(file, { force: true });
}
