'use strict';
const { randomBytes } = require('node:crypto');
const { HttpError, bad, now } = require('./util');
const { q, logEvent } = require('./db');
const { verifyPassword, currentSession } = require('./auth');
const config = require('./config');
const { actions, sensitive, requireKeys } = require('./gateway/operations');
const bridge = require('./gateway/bridge');
const pending = new Map();
let executing = false;

function confirm(req, password) {
  const key = 'confirm:' + req.ip;
  if (q.get('SELECT COUNT(*) n FROM login_attempts WHERE ip=? AND ts>?', key, now() - 600).n >= 5)
    throw new HttpError(429, '密码验证失败次数过多，请 10 分钟后再试。');
  const hash = q.get('SELECT password_hash FROM admin WHERE id=1').password_hash;
  if (typeof password !== 'string' || password.length > 1024 || !verifyPassword(password, hash)) {
    q.run('INSERT INTO login_attempts(ip,ts) VALUES(?,?)', key, now());
    logEvent('gateway', req.account.username, '管理员身份复核失败');
    throw new HttpError(403, '管理员密码不正确。');
  }
  q.run('DELETE FROM login_attempts WHERE ip=?', key);
}
const revision = () => q.get('SELECT revision FROM relay_draft WHERE id=1')?.revision || 0;
const exact = (obj, keys) => {
  try {
    requireKeys(obj, keys);
  } catch (e) {
    throw bad(e.message);
  }
};
const labels = {
  restart: '请求重启网关服务',
  check: '预检',
  up: '部署',
  doctor: '诊断',
  probe: '探测',
  rekey: '更新会话密钥',
  rotate: '更换 PSK',
  psk: '查看 PSK',
  repair: '恢复服务状态',
  down: '停用',
  resume: '重新启用',
  forget: '删除暂停配置',
};
async function gatewayAction(req, res) {
  if (!config.gatewaySocket || req.account?.role !== 'admin')
    throw new HttpError(403, '未启用管理通道或无操作权限。');
  const { action } = req.params;
  if (!actions.includes(action)) throw bad('未知操作。');
  const body = req.body || {};
  if (Buffer.byteLength(JSON.stringify(body)) > 30000) throw bad('请求过大。');
  const actor = req.account.username;
  const sid = req.account.token_hash;
  const audit = (result) => {
    if (labels[action]) logEvent('gateway', actor, labels[action] + ' · ' + result);
  };
  for (const [key, entry] of pending) if (entry.until <= now()) pending.delete(key);
  const extra = sensitive.includes(action) ? ['password'] : [];
  let msg = { action };
  if (['sources', 'inspect', 'doctor'].includes(action)) exact(body, []);
  else if (action === 'check') {
    exact(body, ['values', 'access', 'target', 'revision']);
    if (body.revision !== revision()) throw new HttpError(409, '草案版本已更新，请刷新。');
    msg = { action, values: body.values, access: body.access, target: body.target };
  } else if (action === 'up') {
    exact(body, ['ticket', 'password']);
    const item = pending.get(sid);
    if (!item || item.ticket !== body.ticket || item.revision !== revision())
      throw new HttpError(409, '请用当前配置重新预检。');
    msg = { ...item.msg, action };
  } else {
    exact(body, ['target', ...extra]);
    msg.target = body.target;
  }
  const exclusive = sensitive.includes(action) || action === 'probe' || action === 'check';
  if (exclusive && executing) throw new HttpError(409, '网关正在处理请求，请稍后刷新。');
  if (sensitive.includes(action)) confirm(req, body.password);
  if (['up', 'check', 'down', 'resume', 'rotate', 'forget', 'repair', 'restart'].includes(action))
    pending.delete(sid);
  if (exclusive) executing = true;
  try {
    if (sensitive.includes(action)) audit('已确认');
    let result;
    try {
      result = await bridge.call(config.gatewaySocket, msg);
    } catch {
      throw new HttpError(503, '管理通道未响应。请先刷新状态，避免重复操作。');
    }
    if (!result?.result) throw new HttpError(409, result?.error || '网关响应异常，请刷新状态。');
    if (currentSession(req)?.token_hash !== sid) throw new HttpError(401, '会话已失效，请重新登录。');
    if (action === 'check') {
      const ticket = randomBytes(24).toString('hex');
      const until = now() + 300;
      if (pending.size >= 100) pending.delete(pending.keys().next().value);
      pending.set(sid, { msg, ticket, until, revision: body.revision });
      return res.json({ ...result.result, ticket, until });
    }
    audit(
      action === 'probe' && !result.result.verified
        ? '未通过'
        : ['restart', 'rekey'].includes(action)
          ? '请求已提交'
          : '完成',
    );
    res.json(result.result);
  } catch (e) {
    audit('失败或未确认');
    throw e;
  } finally {
    if (exclusive) executing = false;
  }
}
module.exports = { gatewayAction };
