'use strict';
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { compile, rules } = require('./spec');
const ov = require('../ov/client');
const { isIPv4 } = require('../util');

// Only generated FORWARD grants may change. Keep all guards installed,
// including the two legacy router exclusions above any new office grants.
function grants(p, id) {
  return rules(p, id).filter((r) => r.chain === 'FORWARD' && r.args.at(-1) === 'ACCEPT');
}
const diff = (a, b) => a.filter((x) => !b.some((y) => isDeepStrictEqual(x, y)));
async function replace(g, id, from, to) {
  const previous = grants(from, id),
    wanted = grants(to, id);
  const removed = diff(previous, wanted),
    added = diff(wanted, previous);
  const del = [],
    insert = [];
  for (const rule of removed) if (await g.host.ipt(rule, '-C')) del.push(rule);
  for (const rule of added) if (!(await g.host.ipt(rule, '-C'))) insert.push(rule);
  if (insert.length && to.input.legacyHost) {
    const guard = rules(to, id).filter(
      (r) =>
        r.chain === 'FORWARD' && r.args.at(-1) === 'DROP' && r.args.includes(to.input.legacyHost),
    );
    if (guard.length !== 2) throw Error('旧旁路由保护规则异常。');
    del.push(...guard);
    insert.unshift(...guard);
  }
  if (del.length || insert.length) await g.host.filterDelta(del, insert);
  for (const rule of removed) if (await g.host.ipt(rule, '-C')) throw Error('旧权限尚未撤销。');
  if (!(await g.host.verify(to, id))) throw Error('授权核对失败。');
}

function proposed(live, changes) {
  const { ip, office, studio } = changes;
  if (
    !isIPv4(ip) ||
    !Array.isArray(office) ||
    !Array.isArray(studio) ||
    (!live.studio && studio.length) ||
    [...office, ...studio].some((r) => r?.from !== ip)
  )
    throw Error('请选择单个成员并核对扩展网开关。');
  const update = (a, entries) => ({
    ...a,
    rules: [...a.rules.filter((r) => r.from !== ip), ...entries],
  });
  return compile(
    live.input,
    update(live.access, office),
    live.studio ? update(live.studio, studio) : null,
  );
}
async function recover(g) {
  const { record, p } = g.active();
  if (!record.permissionsPending) return;
  const { permissionsPending, ...saved } = record;
  const trial = proposed(saved, permissionsPending);
  const { conns, keys } = await g.inventory();
  if (conns.length || keys.length) await replace(g, saved.id, trial, p);
  else {
    // A cold start will restore the committed configuration separately.
    for (const r of diff(grants(trial, saved.id), grants(p, saved.id))) {
      if (await g.host.ipt(r, '-C')) await g.host.ipt(r, '-D');
    }
  }
  if (!isDeepStrictEqual(p.studio, trial.studio)) await ov.syncStudio(g, p);
  g.store.write({ ...saved, generation: randomUUID() });
}
async function change(g, live, changes) {
  if (live?.phase !== 'ready' || live.input.mode !== 'parallel') throw Error('请先完成并行接入。');
  const p = compile(live.input, live.access, live.studio);
  const next = proposed(live, changes);
  const info = await ov.verify(g, next, false);
  if (
    !info.members.some(
      (m) =>
        m.ip === changes.ip && (!m.revoked || !(changes.office.length + changes.studio.length)),
    )
  )
    throw Error('请选有效成员，已撤销的成员只能清空权限。');
  const { id } = live;
  if (!(await g.host.verify(p, id))) throw Error('请先恢复现有防火墙规则。');
  if (changes.office.length + changes.studio.length) {
    const route = await g.host.ip('route', 'get', changes.ip);
    if (route[0]?.dev !== p.access.interface) throw Error('成员回程未经过内置 OpenVPN。');
  }
  g.store.write({ ...live, permissionsPending: changes });
  try {
    if (!isDeepStrictEqual(p.studio, next.studio)) await ov.syncStudio(g, next);
    await replace(g, id, p, next);
    g.store.write({
      ...live,
      access: next.access,
      ...(next.studio ? { studio: next.studio } : {}),
      generation: randomUUID(),
    });
  } catch {
    try {
      await recover(g);
    } catch {
      throw Error('权限变更未完成，请检查网关并点击恢复状态。');
    }
    throw Error('未能应用授权，已恢复原权限。');
  }
  return { ip: changes.ip, office: changes.office.length, studio: changes.studio.length };
}
module.exports = { change, recover };
