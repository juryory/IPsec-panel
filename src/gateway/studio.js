'use strict';
const { randomUUID } = require('node:crypto');
const { compile, settings, studioRules } = require('./spec');
const ov = require('../ov/client');

// Reconcile just the secondary network. The primary connection identity, PSK, existing SAs,
// office grants and OpenVPN service lifetime are never torn down here.
async function reconcile(g, record, from, to) {
  const id = record.id;
  for (const rule of studioRules(from, id)) {
    if (await g.host.ipt(rule, '-C')) await g.host.ipt(rule, '-D');
  }
  // Updating grants alone doesn't need a VICI configuration reload.
  if (!!from.studio !== !!to.studio) {
    const s = settings(to, id);
    await g.request('load-conn', { [s.name]: s.connection });
    const { conns, keys } = await g.inventory();
    if (!conns.includes(s.name) || !keys.includes(s.key)) throw Error('未能确认原有网关与密钥。');
  }
  await ov.syncStudio(g, to);
  const next = studioRules(to, id);
  for (const rule of [...next].reverse()) {
    if (!(await g.host.ipt(rule, '-C'))) await g.host.ipt(rule, '-I');
  }
  for (const rule of next) {
    if (!(await g.host.ipt(rule, '-C'))) throw Error('扩展网授权规则校验失败。');
  }
}

// Crash journal: undo incomplete increases in access, finish a requested disable.
// During cold boot, let Gateway.up restore the connection if charon is empty.
async function recover(g) {
  const { record, p } = g.active();
  if (!Object.hasOwn(record, 'studioPending')) return;
  const { studioPending, ...committed } = record;
  const trial = compile(record.input, record.access, studioPending);
  const disabling = studioPending === null;
  const from = disabling ? p : trial,
    to = disabling ? trial : p;
  const { conns, keys } = await g.inventory();
  if (!conns.length && !keys.length) {
    for (const rule of studioRules(from, record.id)) {
      if (await g.host.ipt(rule, '-C')) await g.host.ipt(rule, '-D');
    }
    await ov.syncStudio(g, to);
  } else {
    await reconcile(g, record, from, to);
  }
  if (disabling) delete committed.studio;
  g.store.write({ ...committed, generation: randomUUID() });
}

async function change(g, live, studio) {
  if (live?.phase !== 'ready' || live.input.mode !== 'parallel' || studio === undefined)
    throw Error('请先完成主网并行部署。');
  if (Object.hasOwn(live, 'studioPending')) throw Error('请先点击恢复状态，完成上次变更。');
  if (!studio && !live.studio) throw Error('扩展网已关闭。');
  const before = compile(live.input, live.access, live.studio);
  const next = compile(live.input, live.access, studio);
  if (studio) {
    if (!studio.rules.length) throw Error('开启扩展网时请至少选择一条授权。');
    const status = await g.status();
    if (!status.loaded || !status.network || !status.coverage[0].installed || status.unexpected)
      throw Error('请先确认主网隧道、保护流和防火墙正常。');
    await ov.verify(g, next, true);
    await g.host.studioCheck(next, !!live.studio);
  }
  g.store.write({ ...live, studioPending: studio });
  try {
    await reconcile(g, live, before, next);
    const updated = { ...live, generation: randomUUID() };
    if (studio) updated.studio = studio;
    else delete updated.studio;
    g.store.write(updated);
  } catch (e) {
    try {
      await recover(g);
    } catch {
      throw Error('扩展网变更尚未完成，请检查 OpenVPN 和网关，然后点击恢复状态。');
    }
    if (studio) throw Error('未能应用扩展网，已恢复之前的配置。请核对服务和网络。');
  }
  return { enabled: !!studio };
}
module.exports = { change, recover };
