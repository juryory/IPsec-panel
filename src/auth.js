'use strict';
// 管理与只读账户：scrypt 哈希、HttpOnly 会话、登录限速（10 分钟内失败 5 次锁定）
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const maintenance = require('./maintenance');
const config = require('./config');
const { q, logEvent } = require('./db');
const { now, randomPassword, HttpError } = require('./util');

const COOKIE = config.observe ? 'relay_observer_sid' : 'ipsp_sid';
const SESSION_TTL = 12 * 3600;
const MAX_FAILS = 5;
const FAIL_WINDOW = 600;

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const N = 16384,
    r = 8,
    p = 5;
  const hash = crypto.scryptSync(pw, salt, 32, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

function verifyPassword(pw, stored) {
  const parts = String(stored).split('$');
  if (parts[0] !== 'scrypt' || parts.length !== 6) return false;
  const [, N, r, p, salt, hash] = parts;
  const expected = Buffer.from(hash, 'base64');
  const got = crypto.scryptSync(pw, Buffer.from(salt, 'base64'), expected.length, {
    N: +N,
    r: +r,
    p: +p,
  });
  return crypto.timingSafeEqual(expected, got);
}

// 首次启动：创建管理员。未指定密码时随机生成，并写到数据目录的 initial-password.txt
function ensureAdmin() {
  const row = q.get('SELECT * FROM admin WHERE id = 1');
  if (row) return null;
  if (config.bootstrap) {
    const stat = fs.lstatSync(config.bootstrap);
    if (!stat.isFile() || stat.size > 2048 || stat.mode & 0o077)
      throw Error('管理员初始化文件须为私有普通文件（0600）。');
    let seed;
    try {
      seed = JSON.parse(fs.readFileSync(config.bootstrap, 'utf8'));
    } catch {
      throw Error('管理员初始化文件格式错误。');
    }
    if (
      !seed ||
      seed.username !== config.adminUser ||
      typeof seed.hash !== 'string' ||
      !/^scrypt\$16384\$8\$5\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=$/.test(seed.hash)
    )
      throw Error('初始化文件的用户名或哈希格式不正确。');
    q.run(
      'INSERT INTO admin (id, username, password_hash, updated_at) VALUES (1, ?, ?, ?)',
      seed.username,
      seed.hash,
      now(),
    );
    return { username: seed.username, password: null };
  }
  const pw = config.adminPassword || randomPassword();
  q.run(
    'INSERT INTO admin (id, username, password_hash, updated_at) VALUES (1, ?, ?, ?)',
    config.adminUser,
    hashPassword(pw),
    now(),
  );
  if (!config.adminPassword) {
    const f = path.join(config.dataDir, 'initial-password.txt');
    fs.writeFileSync(f, `用户名: ${config.adminUser}\n密码: ${pw}\n`, { mode: 0o600 });
    return { username: config.adminUser, password: pw, file: f };
  }
  return { username: config.adminUser, password: null };
}

function setAdminPassword(username, password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128)
    throw new HttpError(400, '密码限 8–128 位');
  if (q.get('SELECT id FROM console_viewers WHERE username=?', username))
    throw new HttpError(409, '用户名已存在');
  q.run(
    'UPDATE admin SET username = ?, password_hash = ?, updated_at = ? WHERE id = 1',
    username,
    hashPassword(password),
    now(),
  );
  q.run('DELETE FROM sessions');
  maintenance.clear();
  const f = path.join(config.dataDir, 'initial-password.txt');
  fs.rmSync(f, { force: true });
}

const tokenHash = (t) => crypto.createHash('sha256').update(t).digest('hex');

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function isSecure(req) {
  return req.secure;
}

function setCookie(req, res, value, maxAge) {
  const attrs = [
    `${COOKIE}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAge}`,
  ];
  if (isSecure(req)) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function login(req, res, username, password) {
  const ip = req.ip;
  const t = now();
  const fails = q.get(
    'SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND ts > ?',
    ip,
    t - FAIL_WINDOW,
  ).n;
  if (fails >= MAX_FAILS) throw new HttpError(429, '登录失败次数过多，请 10 分钟后再试');
  const admin = q.get('SELECT * FROM admin WHERE id = 1');
  const viewer = q.get('SELECT * FROM console_viewers WHERE username=?', username);
  const account = viewer || admin;
  const ok =
    account && verifyPassword(password, account.password_hash) && account.username === username;
  if (!ok) {
    q.run('INSERT INTO login_attempts (ip, ts) VALUES (?, ?)', ip, t);
    logEvent('admin', '', `登录失败：${String(username).slice(0, 64)} 来自 ${ip}`);
    throw new HttpError(401, '用户名或密码错误');
  }
  q.run('DELETE FROM login_attempts WHERE ip = ?', ip);
  const token = crypto.randomBytes(32).toString('base64url');
  q.run(
    'INSERT INTO sessions (token_hash, created_at, expires_at, ip, viewer_id) VALUES (?, ?, ?, ?, ?)',
    tokenHash(token),
    t,
    t + SESSION_TTL,
    ip,
    viewer?.id,
  );
  setCookie(req, res, token, SESSION_TTL);
  if (!viewer && config.gatewaySocket) maintenance.open(tokenHash(token));
  logEvent('admin', '', `${account.username} 登录 来自 ${ip}`);
  return { username: account.username, role: viewer ? 'viewer' : 'admin' };
}

function logout(req, res) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (token) maintenance.lock(tokenHash(token));
  if (token) q.run('DELETE FROM sessions WHERE token_hash = ?', tokenHash(token));
  setCookie(req, res, '', 0);
}

function currentSession(req) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (!token) return null;
  const s = q.get(
    'SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?',
    tokenHash(token),
    now(),
  );
  if (!s) return null;
  if (s.viewer_id === null) return { ...s, role: 'admin', username: adminName() };
  const viewer = q.get('SELECT username FROM console_viewers WHERE id=?', s.viewer_id);
  return viewer ? { ...s, role: 'viewer', username: viewer.username } : null;
}

// API 鉴权 + 简单 CSRF 防护（写操作必须带自定义请求头，跨站表单无法伪造）
function requireAuth(req, res, next) {
  req.account = currentSession(req);
  if (!req.account) return res.status(401).json({ error: '未登录或会话已过期' });
  if (
    !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
    req.headers['x-requested-with'] !== 'ipsec-panel'
  ) {
    return res.status(403).json({ error: '缺少请求头' });
  }
  next();
}

function adminName() {
  const a = q.get('SELECT username FROM admin WHERE id = 1');
  return a ? a.username : '';
}

function createViewer(username, password) {
  if (
    typeof username !== 'string' ||
    !/^[a-zA-Z0-9_.-]{1,32}$/.test(username) ||
    typeof password !== 'string' ||
    password.length < 12 ||
    password.length > 128
  )
    throw new HttpError(400, '用户名限 1–32 位字母、数字、点、下划线和短横线，密码限 12–128 位。');
  if (
    username.toLowerCase() === adminName().toLowerCase() ||
    q.get('SELECT id FROM console_viewers WHERE username=?', username)
  )
    throw new HttpError(409, '用户名已存在');
  q.run(
    'INSERT INTO console_viewers(username,password_hash,created_at) VALUES(?,?,?)',
    username,
    hashPassword(password),
    now(),
  );
  logEvent('admin', username, '添加控制台只读用户');
}
module.exports = {
  createViewer,
  hashPassword,
  ensureAdmin,
  setAdminPassword,
  verifyPassword,
  login,
  logout,
  currentSession,
  requireAuth,
  adminName,
};
