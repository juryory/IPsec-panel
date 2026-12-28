'use strict';
const { now, HttpError } = require('./util');
// Volatile by design. A web process replacement clears all grants, never login sessions.
const grants = new Map();
const lock = (sid) => grants.delete(sid);
function open(sid, expires = Infinity) {
  const start = now();
  for (const [key, g] of grants) if (g.until <= start) lock(key);
  const grant = { until: Math.min(start + 900, expires), downloads: new Set() };
  grants.set(sid, grant);
  return grant;
}
function current(sid) {
  const g = grants.get(sid);
  if (g && g.until > now()) return g;
  lock(sid);
}
function view(sid) {
  const g = current(sid);
  return {
    remaining: g ? Math.max(0, g.until - now()) : 0,
    firstDownloads: g ? [...g.downloads] : [],
  };
}
function level(msg, grant, g) {
  const { action, op, data } = msg;
  if (action === 'rekey') return 'routine';
  if (action === 'ovAction') {
    if (op === 'kick') return 'session';
    if (op === 'configure' || (op === 'add' && !grant)) return 'routine';
    if (op === 'profile' && g?.downloads.has(data?.id)) return 'first';
  }
  if (action === 'permissions' || (action === 'ovAction' && op === 'add')) {
    const c = action === 'permissions' ? msg.changes : grant?.changes;
    if (
      ['office', 'studio'].every(
        (k) =>
          Array.isArray(c?.[k]) &&
          c[k].every((r) => typeof r?.to === 'string' && !r.to.includes('/')),
      )
    )
      return 'routine';
  }
  return 'password';
}
function authorize(req, msg, confirm) {
  const { token_hash: sid, expires_at: expires } = req.account;
  let g = current(sid);
  const mode = level(msg, req.body.grant, g);
  const requiresPassword = mode === 'password' || (mode === 'routine' && !g);
  if (req.body.password !== undefined) {
    confirm(req, req.body.password);
    if (!g && mode === 'routine') g = open(sid, expires);
  } else if (requiresPassword)
    throw new HttpError(
      428,
      mode === 'password'
        ? '此操作需要单独验证管理员密码。'
        : '维护授权已到期或已锁定，请输入管理员密码继续。',
    );
  // Reserve before the first await. When delivery is uncertain all retries require a password.
  if (mode === 'first') g.downloads.delete(msg.data.id);
  return {
    grant: g,
    method:
      req.body.password !== undefined
        ? '密码验证'
        : mode === 'first'
          ? '首次下载'
          : mode === 'session'
            ? '登录会话'
            : '维护授权',
    valid: () => !['first', 'routine'].includes(mode) || current(sid) === g,
  };
}
module.exports = { open, lock, current, view, authorize, clear: () => grants.clear() };
