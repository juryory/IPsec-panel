'use strict';
const router = require('express').Router();
const { q, logEvent } = require('./db');
const config = require('./config');
const { bad, now, HttpError } = require('./util');
const { loadState } = require('./model');
const monitor = require('./monitor');
const { plan, defaults } = require('../public/relay/hybrid');
const { inventory, readOpenVPN, checkConflicts } = require('./relay-status');

// Mounted after session & CSRF middleware. This module has no apply/restart endpoints.
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
function current() {
  if (!config.gatewayFile) return null;
  try {
    return require('./gateway/report').readReport(config.gatewayFile);
  } catch {
    return { health: { state: 'unavailable' } };
  }
}
const sample = () => current()?.openvpn || readOpenVPN(config.openvpnStatus, now());
function validated(input) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(defaults).some((k) => !Object.hasOwn(input, k)) ||
    Object.values(input).some((v) => typeof v === 'string' && v.length > 253)
  )
    throw bad('请输入完整的 Relay 规划。');
  try {
    return plan(input);
  } catch (e) {
    throw bad(e.message);
  }
}
function saved() {
  const row = q.get('SELECT revision,updated_at,payload FROM relay_draft WHERE id=1');
  return row
    ? { revision: row.revision, saved: row.updated_at, values: JSON.parse(row.payload) }
    : { revision: 0, saved: null, values: null };
}
router.get('/status', async (req, res) => {
  const openvpn = await sample();
  const state = loadState();
  const ipsec = inventory(state, monitor.snapshot(), now(), config.pollInterval);
  const day = q.get('SELECT SUM(rx) rx,SUM(tx) tx FROM traffic WHERE bucket>=?', now() - 86400);
  const events = q.all('SELECT ts,type,entity FROM events ORDER BY id DESC LIMIT 25');
  res.json({
    gateway: current()?.health,
    role: req.account.role,
    username: req.account.username,
    mock: config.mock,
    observe: config.observe,
    ipsec,
    openvpn,
    day,
    events,
  });
});
router.get('/accounts', (_req, res) =>
  res.json(q.all('SELECT id,username,created_at FROM console_viewers ORDER BY id')),
);
router.post('/accounts', (req, res) => {
  require('./auth').createViewer(req.body?.username, req.body?.password);
  res.status(201).json({ ok: true });
});
router.delete('/accounts/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) throw bad('无效的账号编号');
  if (!q.run('DELETE FROM console_viewers WHERE id=?', id).changes)
    throw new HttpError(404, '用户不存在');
  logEvent('admin', 'viewer:' + id, '移除只读用户并注销其会话');
  res.json({ ok: true });
});
router.get('/plan', (_req, res) => res.json(saved()));
router.post('/check', async (req, res) => {
  const p = validated(req.body);
  const ovpn = await sample();
  res.json({
    warnings: checkConflicts(p, loadState(), ovpn, monitor.snapshot(), now(), config.pollInterval),
    openvpn: ovpn.state,
  });
});
router.put('/plan', (req, res) => {
  const { revision, values } = req.body || {};
  if (!Number.isSafeInteger(revision) || revision < 0) throw bad('需要草案版本号。');
  const p = validated(values);
  // Confirmation flags are specific to the maintenance window. Do not restore on load.
  const payload = JSON.stringify({ ...p.input, owner: 'legacy', acl: false, isolation: false });
  const result = q.tx(() => {
    if (saved().revision !== revision)
      throw new HttpError(409, '其他窗口已保存更新，请先导出当前规划，再刷新页面。');
    q.run(
      'INSERT INTO relay_draft(id,revision,updated_at,payload) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,updated_at=excluded.updated_at,payload=excluded.payload',
      revision + 1,
      now(),
      payload,
    );
    logEvent('plan', 'relay', '保存接入草案 v' + (revision + 1));
    return saved();
  });
  res.json(result);
});
module.exports = router;
