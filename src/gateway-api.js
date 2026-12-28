'use strict';
const { randomBytes } = require('node:crypto');
const { HttpError, bad, now } = require('./util');
const { q, logEvent } = require('./db');
const { verifyPassword, currentSession } = require('./auth');
const config = require('./config');
const { actions, sensitive, requireKeys } = require('./gateway/operations');
const bridge = require('./gateway/bridge');
const maintenance = require('./maintenance');
const enrollment = require('./enrollment');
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
const commands = require('./ov/client').commands;
const labels = {
  permissions: '调整设备权限',
  studio: '调整扩展网访问',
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
function maintenanceAction(req, res) {
  if (!config.gatewaySocket || req.account?.role !== 'admin')
    throw new HttpError(403, '无网关管理权限。');
  const { token_hash: sid, username, expires_at } = req.account;
  const unlock = req.body?.op === 'unlock';
  exact(req.body, unlock ? ['op', 'password'] : ['op']);
  if (unlock) {
    confirm(req, req.body.password);
    if (!maintenance.current(sid)) maintenance.open(sid, expires_at);
  } else if (req.body.op === 'lock') maintenance.lock(sid);
  else throw bad('未知操作。');
  logEvent('gateway', username, unlock ? '确认维护授权' : '锁定维护授权');
  res.json(maintenance.view(sid));
}
async function call(msg) {
  let reply;
  try {
    reply = await bridge.call(config.gatewaySocket, msg);
  } catch {
    throw new HttpError(503, '管理通道未响应。请先刷新状态，避免重复操作。');
  }
  if (!reply?.result) throw new HttpError(409, reply?.error || '网关响应异常，请刷新状态。');
  return reply.result;
}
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
    const label = action === 'ovAction' ? commands[body.op] : labels[action];
    if (label) logEvent('gateway', actor, label + ' · ' + result);
  };
  for (const [key, entry] of pending) if (entry.until <= now()) pending.delete(key);
  const extra = sensitive.includes(action) && Object.hasOwn(body, 'password') ? ['password'] : [];
  let msg = { action };
  if (['sources', 'inspect', 'doctor', 'ovStatus'].includes(action)) exact(body, []);
  else if (action === 'permissions') {
    exact(body, ['changes', 'target', ...extra]);
    msg = { action, target: body.target, changes: body.changes };
  } else if (action === 'studio') {
    exact(body, ['studio', 'target', ...extra]);
    msg = { action, target: body.target, studio: body.studio };
  } else if (action === 'ovAction') {
    exact(body, [
      'op',
      'revision',
      'data',
      ...extra,
      ...(body.op === 'add' && Object.hasOwn(body, 'grant') ? ['grant'] : []),
    ]);
    if (typeof body.op !== 'string' || !Object.hasOwn(commands, body.op)) throw bad('无效操作。');
    msg = { action, op: body.op, revision: body.revision, data: body.data };
  } else if (action === 'check') {
    exact(body, ['values', 'access', 'target', 'revision']);
    if (body.revision !== revision()) throw new HttpError(409, '草案版本已更新，请刷新。');
    msg = { action, values: body.values, access: body.access, target: body.target };
  } else if (action === 'up') {
    exact(body, ['ticket', ...extra]);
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
  const auth = sensitive.includes(action) ? maintenance.authorize(req, msg, confirm) : null;
  const ensure = () => {
    if (currentSession(req)?.token_hash !== sid)
      throw new HttpError(401, '会话已失效，请重新登录。');
    if (auth && !auth.valid()) throw new HttpError(428, '维护授权已失效，请重新验证。');
  };
  if (
    [
      'permissions',
      'studio',
      'up',
      'check',
      'down',
      'resume',
      'rotate',
      'forget',
      'repair',
      'restart',
    ].includes(action)
  )
    pending.delete(sid);
  if (exclusive) executing = true;
  try {
    if (exclusive && config.updateSocket) {
      const { phase } = await versionRequest({ action: 'status' });
      if (['downloading', 'verifying', 'recovering'].includes(phase))
        throw new HttpError(409, '正在切换版本，暂时不能操作网关。');
    }
    if (auth) audit(auth.method);
    const add = action === 'ovAction' && msg.op === 'add';
    const before = add ? await enrollment.prepare(call, msg, body.grant) : null;
    if (exclusive) ensure();
    const value = await call(msg);
    if (action === 'ovAction' && msg.op === 'profile') ensure();
    if (action === 'ovStatus') value.nextIP = enrollment.nextIP(value);
    if (add) {
      const created = enrollment.receipt(before, value, msg.data);
      value.created = created;
      if (body.grant) {
        pending.delete(sid);
        try {
          ensure();
          await call({
            action: 'permissions',
            target: body.grant.target,
            changes: body.grant.changes,
          });
          audit('设备权限已保存');
        } catch {
          value.grantError = '设备已签发，权限未确认。请刷新后在设备权限中核对，不要重复添加。';
          audit('已签发，权限未确认');
        }
      }
      if (auth.grant && maintenance.current(sid) === auth.grant && !value.grantError)
        auth.grant.downloads.add(created.id);
    }
    if (currentSession(req)?.token_hash !== sid)
      throw new HttpError(401, '会话已失效，请重新登录。');
    if (auth || action === 'ovStatus') value.maintenance = maintenance.view(sid);
    if (action === 'check') {
      const ticket = randomBytes(24).toString('hex');
      const until = now() + 300;
      if (pending.size >= 100) pending.delete(pending.keys().next().value);
      pending.set(sid, { msg, ticket, until, revision: body.revision });
      return res.json({ ...value, ticket, until });
    }
    if (!value.grantError)
      audit(
        action === 'probe' && !value.verified
          ? '未通过'
          : ['restart', 'rekey'].includes(action)
            ? '请求已提交'
            : '完成',
      );
    res.json(value);
  } catch (e) {
    audit('失败或未确认');
    throw e;
  } finally {
    if (exclusive) executing = false;
  }
}
async function versionRequest(body) {
  let response;
  try {
    response = await bridge.call(config.updateSocket, body);
  } catch {
    throw new HttpError(503, '版本服务未响应，请稍后刷新。');
  }
  if (!response?.result) throw new HttpError(409, response?.error || '无法获取版本状态。');
  return response.result;
}

async function updateAction(req, res) {
  if (!config.gatewaySocket || !config.updateSocket || req.account?.role !== 'admin')
    throw new HttpError(403, '仅 Docker 管理员可使用版本管理。');
  const { action } = req.params;
  const body = req.body || {};
  if (['status', 'check'].includes(action)) {
    exact(body, []);
    return res.json(await versionRequest({ action }));
  }
  if (!['install', 'rollback'].includes(action)) throw bad('未知版本操作。');
  exact(body, ['id', 'epoch', 'password']);
  if (
    typeof body.id !== 'string' ||
    !/^(?:[a-f0-9]{64}|base)$/.test(body.id) ||
    typeof body.epoch !== 'string' ||
    !/^[0-9a-f-]{36}$/.test(body.epoch)
  )
    throw bad('无效版本。');
  if (executing) throw new HttpError(409, '请等待当前网关操作结束。');
  confirm(req, body.password);
  executing = true;
  const note = action === 'install' ? '应用升级' : '版本回退';
  try {
    pending.clear();
    if (action === 'rollback') {
      const probe = await bridge.call(config.gatewaySocket, { action: 'inspect' });
      const ov = await bridge.call(config.gatewaySocket, { action: 'ovStatus' });
      if (
        !probe.result ||
        !ov.result ||
        ov.result.enabled ||
        [probe.result.active, probe.result.paused].some((c) => c?.values?.mode === 'parallel')
      )
        throw new HttpError(
          409,
          '旧版不识别并行配置。请先备份、停用并移除并行网关配置，停用新 OpenVPN。',
        );
    }
    const result = await versionRequest({ action, id: body.id, epoch: body.epoch });
    logEvent('gateway', req.account.username, note + ' · 已提交 ' + body.id.slice(0, 12));
    res.json(result);
  } catch (e) {
    logEvent('gateway', req.account.username, note + ' · 失败或未确认');
    throw e;
  } finally {
    executing = false;
  }
}
module.exports = { maintenanceAction, gatewayAction, updateAction };
