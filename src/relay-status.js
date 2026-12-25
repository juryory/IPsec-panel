'use strict';
const config = require('./config');
const { parseCidr, cidrOverlap } = require('./util');
const { hubNetsForSite } = require('./model');
const { parseStatus, readOpenVPN } = require('./openvpn-status');

// Count an expected network pair only if both selectors occur on the same installed child.
// Exact comparisons intentionally classify ranges/protocol-specific selectors as needing review.
function siteStatus(state, site, connections, fresh) {
  const expected = hubNetsForSite(state, site).flatMap((local) =>
    site.subnets.map((remote) => ({ local, remote })),
  );
  const out = {
    id: site.id,
    name: site.name,
    wan: site.wan_interface,
    nets: site.subnets,
    expected: expected.length,
  };
  if (!fresh) return { ...out, status: 'unknown', covered: null };
  const sas = connections.filter((c) => c.entity === 'site:' + site.name && c.state === 'ESTABLISHED');
  const children = sas.flatMap((c) => c.children).filter((c) => c.state === 'INSTALLED');
  const matches = (list, cidr) => [list].flat().some((value) => parseCidr(value)?.cidr === cidr);
  const missing = expected.filter(
    (p) => !children.some((c) => matches(c.localTs, p.local) && matches(c.remoteTs, p.remote)),
  );
  let status;
  if (!site.enabled) status = children.length ? 'residual' : 'disabled';
  else if (!sas.length) status = 'offline';
  else if (!children.length) status = 'ike';
  else status = missing.length ? 'partial' : 'installed';
  return { ...out, status, covered: expected.length - missing.length, missing };
}

function inventory(state, snapshot, now, interval) {
  const fresh = !!snapshot.ts && !snapshot.error && now - snapshot.ts <= Math.max(90, 3 * interval);
  const known = new Set(state.sites.map((s) => 'site:' + s.name));
  const discovered = fresh
    ? snapshot.conns
        .filter((c) => c.kind === 'site' && !known.has(c.entity))
        .map((c) => {
          const active = c.children.filter((x) => x.state === 'INSTALLED');
          const nets = [...new Set(active.flatMap((x) => x.remoteTs || []))];
          return {
            name: c.label,
            wan: '未登记',
            nets,
            covered: null,
            expected: null,
            status: c.up ? 'observed' : 'ike',
          };
        })
    : [];
  const members = new Map(
    state.users.map((u) => [
      u.username,
      {
        name: u.username,
        enabled: !!u.enabled,
        online: fresh ? false : null,
      },
    ]),
  );
  if (fresh) {
    for (const c of snapshot.conns) {
      if (c.kind !== 'user' || !c.label) continue;
      const member = members.get(c.label) || { name: c.label, enabled: null, online: false };
      member.online ||= c.up;
      members.set(c.label, member);
    }
  }
  return {
    sampled: snapshot.ts || null,
    fresh,
    sites: state.sites.map((s) => siteStatus(state, s, snapshot.conns, fresh)).concat(discovered),
    members: [...members.values()],
  };
}

function checkConflicts(p, state, ovpn, snapshot, time, interval) {
  const warnings = new Set(p.blocks);
  const { office, studio, pool, home, mode } = p.input;
  if (snapshot) {
    if (!inventory(state, snapshot, time, interval).fresh)
      warnings.add('IPsec 快照不可用，无法确认当前保护范围。');
    else
      for (const c of snapshot.conns) {
        for (const ch of c.children.filter((x) => x.state === 'INSTALLED')) {
          const nets = [ch.localTs, ch.remoteTs].flat().map(parseCidr);
          if (nets.some((n) => !n)) warnings.add('有无法解析的运行中选择器，请核对隧道明细。');
          if (nets.some((n) => n && cidrOverlap(n, studio)))
            warnings.add('现有隧道的选择器覆盖演播室网段，请核对直连路径。');
          if (nets.some((n) => n && cidrOverlap(n, office)))
            warnings.add('现有隧道的选择器覆盖办公网，请核对切换范围。');
        }
      }
  }
  if (!config.observe)
    for (const n of [office, studio, pool, home, p.input.probe + '/32']) {
      if (cidrOverlap(n, state.tunnel.cidr))
        warnings.add('现有 IKEv2 地址池 ' + state.tunnel.cidr + ' 与 ' + n + ' 重叠。');
    }
  for (const site of state.sites.filter((s) => s.enabled)) {
    if (site.local_id.toLowerCase() === p.input.siteId.toLowerCase())
      warnings.add('已启用站点 ' + site.name + ' 使用相同的本端身份。');
    const current = [...site.subnets, ...hubNetsForSite(state, site)];
    if (current.some((n) => cidrOverlap(n, studio)))
      warnings.add('站点 ' + site.name + ' 的保护范围与演播室直连网段重叠。');
    if (site.subnets.some((n) => cidrOverlap(n, office)))
      warnings.add('现有 IPsec 站点 ' + site.name + ' 已声明办公网范围，请复核替换顺序。');
  }
  if (ovpn.state !== 'ready') warnings.add('未取得有效 OpenVPN 快照，无法核对旧站点路由。');
  else {
    const target = mode === 'pilot' && p.input.pilotHost ? p.site.local[0] : office;
    for (const r of ovpn.routes)
      if (cidrOverlap(r.cidr, target))
        warnings.add('OpenVPN 仍报告 ' + r.cidr + '，与拟用办公地址重叠。');
  }
  return [...warnings];
}
module.exports = { parseStatus, readOpenVPN, siteStatus, inventory, checkConflicts };
