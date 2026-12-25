'use strict';
const fs = require('node:fs');
const { randomBytes } = require('node:crypto');
const { run, parseCidr } = require('../util');
const { profile, memberIP } = require('./model');
const serial = () => randomBytes(16).toString('hex');
function write(file, data) {
  const temp = file + '.' + serial();
  fs.writeFileSync(temp, data, { mode: 0o600, flag: 'wx', flush: true });
  fs.renameSync(temp, file);
}
const read = (file) => fs.readFileSync(file, 'utf8');
async function issue(base, name, server = false) {
  const prefix = base + '/' + name;
  const id = serial();
  write(
    prefix + '.ext',
    [
      'basicConstraints=critical,CA:FALSE',
      'keyUsage=critical,digitalSignature',
      'extendedKeyUsage=' + (server ? 'serverAuth' : 'clientAuth'),
      'subjectKeyIdentifier=hash',
      'authorityKeyIdentifier=keyid',
      '',
    ].join('\n'),
  );
  try {
    await run('openssl', [
      'req',
      '-new',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:P-256',
      '-nodes',
      '-subj',
      '/CN=' + (server ? 'relay-server' : name),
      '-keyout',
      prefix + '.key',
      '-out',
      prefix + '.csr',
    ]);
    await run('openssl', [
      'x509',
      '-req',
      '-in',
      prefix + '.csr',
      '-CA',
      base + '/ca.crt',
      '-CAkey',
      base + '/ca.key',
      '-set_serial',
      '0x' + id,
      '-days',
      server ? '1095' : '365',
      '-sha256',
      '-extfile',
      prefix + '.ext',
      '-out',
      prefix + '.crt',
    ]);
    return BigInt('0x' + id).toString();
  } finally {
    for (const suffix of ['.ext', '.csr']) fs.rmSync(prefix + suffix, { force: true });
  }
}
async function initialize(base) {
  if (fs.existsSync(base + '/ca.crt')) return;
  if (fs.existsSync(base)) throw Error('证书目录不完整，拒绝重建。');
  const staging = fs.mkdtempSync(base + '-');
  try {
    for (const dir of ['ccd', 'revoked']) fs.mkdirSync(staging + '/' + dir, { mode: 0o700 });
    await run('openssl', [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:P-256',
      '-nodes',
      '-subj',
      '/CN=Relay OpenVPN CA',
      '-days',
      '3650',
      '-addext',
      'basicConstraints=critical,CA:TRUE',
      '-addext',
      'keyUsage=critical,keyCertSign,cRLSign',
      '-keyout',
      staging + '/ca.key',
      '-out',
      staging + '/ca.crt',
    ]);
    await issue(staging, 'server', true);
    await run('openvpn', ['--genkey', 'secret', staging + '/tc.key']);
    fs.renameSync(staging, base);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
async function add(base, state, { name, ip }) {
  if (
    typeof name !== 'string' ||
    !/^[\p{L}\p{N}_. -]{1,32}$/u.test(name) ||
    !name.trim() ||
    state.members.some((m) => m.name === name && !m.revoked)
  )
    throw Error('成员名称无效或已存在。');
  if (state.members.length >= 256) throw Error('已达到 256 条签发记录上限。');
  const m = {
    name,
    id: 'm' + serial(),
    ip: memberIP(state.config, state.members, ip),
    created: Date.now(),
    revoked: false,
  };
  m.serial = await issue(base, m.id);
  write(
    base + '/ccd/' + m.id,
    'ifconfig-push ' + m.ip + ' ' + parseCidr(state.config.pool).netmask + '\n',
  );
  return m;
}
function revoke(base, m) {
  write(base + '/revoked/' + m.serial, '');
  fs.rmSync(base + '/ccd/' + m.id, { force: true });
  for (const ext of ['.key', '.crt']) fs.rmSync(base + '/' + m.id + ext, { force: true });
  m.revoked = true;
}
function download(base, c, m) {
  if (!m || m.revoked || fs.existsSync(base + '/revoked/' + m.serial)) throw Error('成员已撤销。');
  return profile(
    c,
    ...['ca.crt', m.id + '.crt', m.id + '.key', 'tc.key'].map((f) => read(base + '/' + f)),
  );
}
module.exports = { write, read, initialize, add, revoke, download };
