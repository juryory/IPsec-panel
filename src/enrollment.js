'use strict';
const { memberIP } = require('./ov/model');
const { compile } = require('./gateway/spec');
const { requireKeys } = require('./gateway/operations');
const { bad, HttpError } = require('./util');
function nextIP(v) {
  try {
    return memberIP(v.config, v.members);
  } catch {
    return null;
  }
}
// Validate the complete plan before issuing a certificate. The gateway repeats its
// own target, route, member and firewall checks immediately before applying it.
async function prepare(call, msg, grant) {
  const before = await call({ action: 'ovStatus' });
  if (!before.running || before.revision !== msg.revision)
    throw new HttpError(409, '设备列表或服务状态已变更，请刷新后重试。');
  const live = before.bound || grant ? await call({ action: 'inspect' }) : null;
  const c = live?.active;
  try {
    requireKeys(msg.data, ['name', 'ip']);
    const ip = memberIP(before.config, before.members, msg.data.ip);
    msg.data = { ...msg.data, ip };
    if (before.bound && (!c?.access || c.permissionsPending || c.studioPending))
      throw Error('请先在网关管理中核对当前配置并完成未结束的变更。');
    if (c?.access && [c.access, c.studio].some((a) => a?.rules.some((r) => r.from === ip)))
      throw Error('此 IP 有旧授权，请先清理权限或选择其他地址。');
    if (grant !== undefined) {
      requireKeys(grant, ['changes', 'target']);
      const { changes, target } = grant;
      requireKeys(changes, ['ip', 'office', 'studio']);
      if (
        !before.bound ||
        !c?.access ||
        live.target !== target ||
        !target.endsWith(':ready') ||
        c.values.mode !== 'parallel' ||
        c.permissionsPending ||
        c.studioPending ||
        ['pool', 'office', 'studio'].some((k) => c.values[k] !== before.config[k])
      )
        throw Error('网关已变更或未就绪，请刷新后核对接入配置。');
      const { office, studio } = changes;
      if (
        ip !== changes.ip ||
        !Array.isArray(office) ||
        !Array.isArray(studio) ||
        (!c.studio && studio.length) ||
        [...office, ...studio].some((r) => r?.from !== ip)
      )
        throw Error('仅可给新设备分配已启用区域的权限。');
      const append = (a, r) => ({ ...a, rules: [...a.rules, ...r] });
      compile(c.values, append(c.access, office), c.studio ? append(c.studio, studio) : null);
    }
  } catch (e) {
    throw bad(e.message);
  }
  return before;
}
function receipt(before, after, data) {
  const added = after.members?.filter((m) => !before.members.some((old) => old.id === m.id));
  const m = added?.[0];
  if (
    after.revision !== before.revision + 1 ||
    added?.length !== 1 ||
    !m?.id ||
    m.revoked ||
    m.ip !== data.ip ||
    m.name !== data.name
  )
    throw new HttpError(409, '无法核实签发结果。请刷新设备列表，避免重复添加。');
  return { id: m.id, name: m.name, ip: m.ip };
}
module.exports = { prepare, receipt, nextIP };
