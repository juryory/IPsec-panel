'use strict';
// Only this module runs under the gateway lock. Nothing here loads the web database.
const fs = require('node:fs');
const os = require('node:os');
const { isDeepStrictEqual } = require('node:util');
const path = require('node:path');
const { compile, settings } = require('./spec');
const { State } = require('./control');
const { report } = require('./report');
const { readOpenVPN } = require('../openvpn-status');
const { now } = require('../util');

const ov = require('../ov/client');
const actions = [
  'permissions',
  'studio',
  'ovStatus',
  'ovAction',
  'inspect',
  'sources',
  'check',
  'up',
  'probe',
  'doctor',
  'psk',
  'rekey',
  'rotate',
  'down',
  'resume',
  'forget',
  'repair',
  'restart',
];
const sensitive = [
  'permissions',
  'studio',
  'ovAction',
  'up',
  'psk',
  'rekey',
  'rotate',
  'down',
  'resume',
  'forget',
  'repair',
  'restart',
];
const mutating = sensitive.filter((x) => x !== 'psk');
function requireKeys(obj, keys) {
  if (
    !obj ||
    typeof obj !== 'object' ||
    Array.isArray(obj) ||
    Object.keys(obj).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(obj, k))
  )
    throw Error('操作字段不完整或包含未允许的参数。');
}

// Never pass a user-supplied path to a privileged file reader. Discover only complete
// OpenVPN reports in standard locations and an optional installer-pinned location.
async function sources() {
  const files = new Set();
  for (const dir of ['/run/openvpn', '/run/openvpn-server', '/var/log/openvpn']) {
    try {
      if (fs.realpathSync(dir) !== dir) continue;
      for (const f of fs.readdirSync(dir).slice(0, 100)) {
        if (/^[A-Za-z0-9_.-]+$/.test(f) && /status/i.test(f)) files.add(path.join(dir, f));
      }
    } catch {}
  }
  try {
    files.add(fs.readFileSync('/etc/relay/openvpn-status', 'utf8').trim());
  } catch {}
  const available = [];
  for (const file of files) {
    try {
      if (!file || fs.realpathSync(file) !== file) continue;
      const { state } = await readOpenVPN(file, now());
      if (state === 'ready') available.push(file);
    } catch {}
  }
  let names = [];
  try {
    names = Object.keys(os.networkInterfaces());
  } catch {
    try {
      names = fs.readdirSync('/sys/class/net');
    } catch {}
  }
  return { files: available, interfaces: names.filter((v) => /^tun[0-9]{1,5}$/.test(v)) };
}
function publicConfig(record) {
  const p = compile(record.input, record.access, record.studio);
  const { child } = settings(p, record.id);
  const steps = p.steps.map(({ title, rows }) => ({
    title,
    rows: rows.map(([k, v]) => [
      k,
      k === '策略名称' ? child : k === '预共享密钥' ? '请单独查看 PSK' : v,
    ]),
  }));
  return {
    created: record.created,
    values: p.input,
    access: p.access,
    ...(p.studio ? { studio: p.studio } : {}),
    ...(record.permissionsPending ? { permissionsPending: true } : {}),
    ...(Object.hasOwn(record, 'studioPending') ? { studioPending: true } : {}),
    steps,
  };
}
function previous(g) {
  const prev = new State(g.store.dir, 'paused.json');
  return prev;
}
async function control(g, request, discover = sources) {
  const { action } = request || {};
  if (!actions.includes(action)) throw Error('未允许的网关操作。');
  if (action === 'ovStatus' || action === 'ovAction') {
    requireKeys(request, action === 'ovStatus' ? ['action'] : ['action', 'op', 'revision', 'data']);
    return ov.operation(g, request);
  }
  if (action === 'sources') {
    requireKeys(request, ['action']);
    return discover();
  }
  const old = previous(g);
  const live = g.store.read();
  const backup = old.read();
  // The target includes the current phase. Reject stale tabs after stop, reapply or rotation.
  const target = live
    ? (live.generation || live.id) + ':' + live.phase
    : backup
      ? (backup.generation || backup.id) + ':paused'
      : 'idle';
  if (action === 'inspect') {
    requireKeys(request, ['action']);
    let health;
    try {
      health = await g.status();
    } catch {
      health = { state: 'unavailable', hint: '实时采集失败，请检查网关服务。' };
    }
    return {
      target,
      health,
      active: live ? publicConfig(live) : null,
      paused: !live && backup ? publicConfig(backup) : null,
    };
  }
  if (action === 'doctor') {
    requireKeys(request, ['action']);
    const last15min = await g.host.logs().catch(() => ['无法读取最近的服务日志。']);
    let health;
    try {
      await g.request('version');
      health = await g.status();
    } catch {
      last15min.push('无法读取网关状态。请检查 strongSwan 和防火墙。');
      health = { state: 'unavailable' };
    }
    return { last15min, health };
  }
  const applying = ['check', 'up'].includes(action);
  requireKeys(
    request,
    action === 'permissions'
      ? ['action', 'target', 'changes']
      : action === 'studio'
        ? ['action', 'target', 'studio']
        : applying
          ? ['action', 'target', 'values', 'access']
          : ['action', 'target'],
  );
  if (request.target !== target) throw Error('网关状态已变化，请刷新后重新确认。');
  if (live?.permissionsPending && !['repair', 'restart', 'psk'].includes(action))
    throw Error('请先恢复设备权限。');
  if (action === 'studio') return require('./studio').change(g, live, request.studio);
  if (
    live &&
    Object.hasOwn(live, 'studioPending') &&
    !['repair', 'restart', 'psk'].includes(action)
  )
    throw Error('请先点击恢复状态，完成扩展网变更。');
  if (action === 'permissions') {
    requireKeys(request.changes, ['ip', 'office', 'studio']);
    return require('./permissions').change(g, live, request.changes);
  }
  if (live?.studio && ['down', 'rotate'].includes(action))
    throw Error('请先独立关闭扩展网并撤下站点网关第二条保护流，再修改主网的网关。');
  if (action === 'restart') {
    await g.host.restart();
    return { state: 'queued' };
  }
  const allowSource = async (p) => {
    if (!p.access) return;
    if (p.input.mode === 'parallel') return ov.verify(g, p, true);
    const data = await discover();
    if (!data.files.includes(p.access.statusFile) || !data.interfaces.includes(p.access.interface))
      throw Error('未发现所选 OpenVPN 状态源或接口，请刷新来源。');
  };
  if (applying) {
    const p = compile(request.values, request.access);
    await allowSource(p);
    // Editing grants for an unchanged formal site must not require a router-side key change.
    // Still run the full new-deployment checks. The previous grants survive a failed install.
    const reuse = !!(
      !live &&
      backup?.access &&
      p.access &&
      isDeepStrictEqual(compile(backup.input, backup.access).site, p.site)
    );
    if (action === 'check') return { ...(await g.check(p)), reuse };
    const result = await g.up(p, null, reuse ? backup : null);
    if (backup) old.clear();
    return { state: result.state, connection: result.connection, reuse };
  }
  if (action === 'resume' || action === 'forget') {
    if (live || !backup) throw Error('没有可恢复的暂停配置。');
    if (action === 'resume') {
      const p = compile(backup.input, backup.access);
      await allowSource(p);
      await g.up(p, backup);
    }
    old.clear();
    return { state: action === 'resume' ? 'loaded' : 'idle' };
  }
  if (!live) throw Error('请先在接入配置中部署网关。');
  if (action === 'repair') return g.restore();
  if (action === 'down') {
    if (live.phase === 'ready') old.write(live);
    return g.down();
  }
  if (live.phase !== 'ready') throw Error('网关操作未完成，请先恢复状态。');
  if (action === 'psk') return { secret: live.secret };
  if (action === 'rotate') {
    const p = compile(live.input, live.access);
    await allowSource(p);
    old.write(live);
    await g.down();
    try {
      const result = await g.up(p);
      old.clear();
      return { state: 'rotated', connection: result.connection };
    } catch {
      if (g.store.read()) throw Error('更新未完成，请先恢复状态，再恢复原配置。');
      try {
        await g.up(p, live);
        old.clear();
      } catch {
        throw Error('更新失败，已保留原配置，请核对状态后恢复。');
      }
      throw Error('新密钥加载失败，已恢复原配置。');
    }
  }
  if (action === 'rekey' || action === 'probe') return g.test(action);
  throw Error('未允许的网关操作。');
}
async function publish(g, file = '/run/relay-status/gateway.json') {
  try {
    const data = await report(g);
    const tmp = file + '.' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
    fs.chmodSync(tmp, 0o640);
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(file, { force: true });
    throw e;
  }
}
module.exports = { control, publish, actions, sensitive, mutating, requireKeys };
