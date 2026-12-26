'use strict';
// No panel database or privileged actions in the plan compiler.
const { plan, defaults, profile, guide } = require('../../public/relay/hybrid');
const { parseCidr, isIPv4, cidrContainsIp, cidrOverlap } = require('../util');

function exact(o, keys) {
  if (
    !o ||
    typeof o !== 'object' ||
    Array.isArray(o) ||
    Object.keys(o).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(o, k))
  ) {
    throw Error('字段不完整或存在未知字段，请核对规划和访问清单。');
  }
}
function compile(input, access = null, studio = null) {
  exact(input, Object.keys(defaults));
  const p = plan(input);
  if (p.blocks.length) throw Error(p.blocks.join(' '));
  const v = p.input;
  if (v.mode === 'pilot') {
    if (access !== null) throw Error('隔离测试不能启用转发清单。');
  } else {
    validateAccess(p, access);
  }
  if (studio !== null) {
    if (v.mode !== 'parallel') throw Error('扩展网仅支持内置 OpenVPN 并行接入。');
    exact(studio, ['wan2', 'router', 'rules']);
    const range = parseCidr(v.studio);
    const usable = (ip) =>
      isIPv4(ip) &&
      parseCidr(ip).network > range.network &&
      parseCidr(ip).network < range.broadcast;
    if (!usable(studio.wan2) || !usable(studio.router) || studio.wan2 === studio.router)
      throw Error('WAN2 和扩展网关 LAN 必须是扩展网段内两个不同的可用地址。');
    validateAccess(p, { ...access, rules: studio.rules }, true);
    p.site.local.push(v.studio);
    p.steps = guide(p.site);
    return { ...p, access, studio };
  }
  return { ...p, access };
}

function validateAccess(p, access, studio = false) {
  const v = p.input;
  const dest = studio ? v.studio : v.office;
  if ((v.mode === 'parallel') !== require('../ov/model').managed(access))
    throw Error('并行模式仅允许内置 OpenVPN 接口。');
  exact(access, ['interface', 'statusFile', 'rules']);
  if (
    typeof access.interface !== 'string' ||
    !/^tun[0-9]{1,5}$/.test(access.interface) ||
    typeof access.statusFile !== 'string' ||
    !/^\/[a-zA-Z0-9_./-]+$/.test(access.statusFile) ||
    !Array.isArray(access.rules) ||
    (v.mode !== 'parallel' && access.rules.length < 1) ||
    access.rules.length > 64
  )
    throw Error('请核对 tun 接口、状态文件和授权数量，每个网段最多 64 条。');
  for (const r of access.rules) {
    exact(r, ['from', 'to', 'protocol', 'port']);
    const host = (s, n) =>
      typeof s === 'string' &&
      isIPv4(s) &&
      cidrContainsIp(n, s) &&
      parseCidr(s).network > parseCidr(n).network &&
      parseCidr(s).network < parseCidr(n).broadcast;
    if (
      !p.site.remote.some((n) => host(r.from, n)) ||
      !(host(r.to, dest) || (v.mode === 'parallel' && r.to === dest)) ||
      r.to === v.legacyHost ||
      !(r.protocol === 'all' && v.mode === 'parallel'
        ? r.port === null
        : r.protocol === 'icmp'
          ? r.port === null
          : ['tcp', 'udp'].includes(r.protocol) &&
            Number.isInteger(r.port) &&
            r.port >= 1 &&
            r.port <= 65535)
    )
      throw Error(
        studio
          ? '请选有效成员，目标须为扩展网设备或完整扩展网段，TCP/UDP 限单端口。'
          : '授权须从受保护的单一来源 IP 到主网单一目标 IP，使用 TCP/UDP 单端口或 ICMP。',
      );
  }
  if (
    new Set(access.rules.map((r) => [r.from, r.to, r.protocol, r.port].join('/'))).size !==
    access.rules.length
  )
    throw Error('授权重复。');
}

function settings(p, id) {
  if (!/^[a-f0-9]{12}$/.test(id)) throw Error('无效的实例编号。');
  const name = 'site-Relay-' + id;
  const child = 'Relay-' + id;
  const { hubId, siteId, local, remote } = p.site;
  const owners = ['@' + hubId, '@' + siteId];
  const connection = {
    version: '2',
    local_addrs: ['%any'],
    remote_addrs: ['%any'],
    proposals: [profile.ike],
    encap: 'yes',
    mobike: 'no',
    dpd_delay: '30s',
    rekey_time: '23h',
    over_time: '1h',
    local: { auth: 'psk', id: owners[0] },
    remote: { auth: 'psk', id: owners[1] },
    children: {
      [child]: {
        mode: 'tunnel',
        local_ts: remote,
        remote_ts: local,
        esp_proposals: [profile.esp],
        start_action: 'none',
        dpd_action: 'clear',
        life_time: '1h',
        rekey_time: '50m',
      },
    },
  };
  return { name, child, owners, key: 'relay-' + id, connection };
}

function routeConflicts(p, routes, owned = false) {
  const check = p.site.local.concat(p.input.mode === 'pilot' ? p.site.remote : []);
  const conflicts = [];
  for (const r of routes) {
    if (!r.dst || r.dst === 'default' || r.dst === '0.0.0.0/0') continue;
    const net = parseCidr(r.dst);
    if (!net) throw Error('无法识别系统路由目标。');
    if (owned && r.dev === 'lo' && r.type === 'local' && net.cidr === p.input.probe + '/32')
      continue;
    if (check.some((c) => cidrOverlap(net, c)))
      conflicts.push(r.dst + ' (' + (r.dev || r.type || 'unknown') + ')');
  }
  return conflicts;
}

// Ordered from highest to lowest priority within each built-in chain. Install in reverse.
// An ACCEPT for private traffic always requires an IPsec policy. No default-route edits.
function rules(p, id) {
  return [...segmentRules(p, id), ...studioRules(p, id)];
}
// Independent comments and disjoint destinations make live changes reversible.
// Never touch office rules or the permanent tun66 deny rules during studio edits.
function studioRules(p, id) {
  if (!p.studio) return [];
  return segmentRules(p, id + '-ext', true);
}
function segmentRules(p, id, studio = false) {
  const list = [];
  const add = (chain, match, action = 'ACCEPT', table = 'filter') =>
    list.push({
      chain,
      table,
      args: [...match.split(' '), '-m', 'comment', '--comment', 'relay-' + id, '-j', action],
    });
  const incoming = '-m policy --dir in --pol ipsec --mode tunnel';
  const outgoing = '-m policy --dir out --pol ipsec --mode tunnel';
  const office = p.site.local[studio ? 1 : 0];

  if (p.input.mode === 'pilot') {
    const probe = p.site.remote[0];
    const toCloud = '-s ' + office + ' -d ' + probe;
    const toTest = '-s ' + probe + ' -d ' + office;
    add('INPUT', toCloud + ' -p icmp ' + incoming);
    add('INPUT', '-d ' + probe, 'DROP');
    add('OUTPUT', toTest + ' -p icmp ' + outgoing);
    add('OUTPUT', '-s ' + probe, 'DROP');
    add('FORWARD', toCloud, 'DROP');
    add('FORWARD', toTest, 'DROP');
  } else {
    const tun = p.access.interface;
    if (!studio && p.input.mode === 'parallel' && p.input.legacyHost) {
      add('FORWARD', '-i ' + tun + ' -d ' + p.input.legacyHost, 'DROP');
      add('FORWARD', '-o ' + tun + ' -s ' + p.input.legacyHost, 'DROP');
    }
    for (const a of (studio ? p.studio : p.access).rules) {
      const ports =
        a.protocol === 'all'
          ? ''
          : a.protocol === 'icmp'
            ? ' --icmp-type echo-request'
            : ' --dport ' + a.port;
      const forward = '-i ' + tun + ' -s ' + a.from + ' -d ' + a.to + ' -p ' + a.protocol + ports;
      add('FORWARD', forward + ' ' + outgoing);
      const reverse =
        '-o ' +
        tun +
        ' -s ' +
        a.to +
        ' -d ' +
        a.from +
        ' -p ' +
        a.protocol +
        (a.protocol === 'all'
          ? ''
          : a.protocol === 'icmp'
            ? ' --icmp-type echo-reply'
            : ' --sport ' + a.port);
      add('FORWARD', reverse + ' -m conntrack --ctstate ESTABLISHED ' + incoming);
    }
    if (p.input.mode === 'parallel') {
      // Scope denial to this new path. Other servers may still serve the same office.
      add('FORWARD', '-i ' + tun + ' -d ' + office, 'DROP');
      add('FORWARD', '-o ' + tun + ' -s ' + office, 'DROP');
      add('FORWARD', '-s ' + office + ' ' + incoming, 'DROP');
    } else {
      add('FORWARD', '-d ' + office, 'DROP');
      add('FORWARD', '-s ' + office, 'DROP');
    }
    add('INPUT', '-s ' + office + ' ' + incoming, 'DROP');
    add('OUTPUT', '-d ' + office, 'DROP');
  }
  for (const net of p.site.remote) {
    add('POSTROUTING', '-s ' + net + ' -d ' + office + ' ' + outgoing, 'ACCEPT', 'nat');
    if (p.access)
      add(
        'POSTROUTING',
        '-s ' + office + ' -d ' + net + ' -o ' + p.access.interface,
        'ACCEPT',
        'nat',
      );
  }
  if (!studio) add('INPUT', '-p udp -m multiport --dports 500,4500');
  return list;
}
module.exports = { validateAccess, compile, settings, routeConflicts, rules, studioRules };
