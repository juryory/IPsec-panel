'use strict';
const { readFileSync } = require('node:fs');
const { run, cidrOverlap } = require('../util');
const { readOpenVPN } = require('../openvpn-status');
const { routeConflicts, rules } = require('./spec');
const { hints } = require('./health');

class Linux {
  constructor(exec = run) {
    this.exec = exec;
    this.overlayTags = new Map();
  }
  async cmd(bin, args) {
    return (await this.exec(bin, args, { timeout: 15000 })).stdout;
  }
  async ip(...args) {
    return JSON.parse(await this.cmd('ip', ['-j', '-4', ...args]));
  }
  async address(p) {
    if (p.access) return false;
    const info = await this.ip('addr', 'show', 'dev', 'lo');
    const found = info.flatMap((i) => i.addr_info).find((a) => a.local === p.input.probe);
    if (found && (found.label !== 'lo:relay' || found.prefixlen !== 32))
      throw Error('探测地址已被占用。');
    return !!found;
  }
  async preflight(p, restore = false) {
    this.espWarning =
      process.env.RELAY_ROLE === 'gateway' && !require('node:fs').existsSync('/sys/module/esp4')
        ? '尚未检测到 esp4 模块。内核可能已内置或按需加载。若仅建立 IKE，请检查宿主机安全更新与模块禁用规则。'
        : null;
    const owned = await this.address(p);
    if (owned && !restore) throw Error('发现既有探测地址，拒绝接管。');
    const conflicts = routeConflicts(p, await this.ip('route', 'show', 'table', 'all'), owned);
    if (conflicts.length) throw Error('与已有路由重叠，请在独立实例联调。' + conflicts.join(', '));
    const policies = await this.cmd('ip', ['-4', 'xfrm', 'policy', 'list']);
    if (/^\s*dir (in|out|fwd)\b/m.test(policies))
      throw Error('发现其他 XFRM 策略，需要独立的 IPsec 网关。');
    await this.cmd('iptables', ['-w', '5', '-S', 'INPUT']);
    await this.cmd('iptables', ['-w', '5', '-t', 'nat', '-S', 'POSTROUTING']);
    if (!p.access) return;
    if (readFileSync('/proc/sys/net/ipv4/ip_forward', 'utf8').trim() !== '1')
      throw Error('正式接入前需由管理员确认并启用 IPv4 转发。');
    const a = p.access;
    const ov = await readOpenVPN(a.statusFile, Math.floor(Date.now() / 1000));
    if (ov.state !== 'ready') throw Error('正式接入需要有效的 OpenVPN 状态快照。');
    if (ov.routes.some((r) => cidrOverlap(r.cidr, p.input.office)))
      throw Error('OpenVPN 仍在报告主网路由。');
    const tun = await this.ip('addr', 'show', 'dev', a.interface);
    if (!tun[0]?.flags?.includes('UP') || !tun[0]?.flags?.includes('POINTOPOINT'))
      throw Error('OpenVPN 接口未就绪。');
    for (const addr of new Set(a.rules.map((r) => r.from))) {
      const route = await this.ip('route', 'get', addr);
      if (route[0]?.dev !== a.interface) throw Error('授权源回程未经过指定 tun 接口。');
    }
  }
  async studioCheck(p, editing) {
    if (readFileSync('/proc/sys/net/ipv4/ip_forward', 'utf8').trim() !== '1')
      throw Error('未启用云端 IPv4 转发。');
    const routes = await this.ip('route', 'show', 'table', 'all');
    const conflict = routeConflicts(
      { site: { local: [p.input.studio] }, input: p.input },
      routes.filter((r) => !(editing && String(r.table) === '220' && r.dst === p.input.studio)),
    );
    if (conflict.length) throw Error('云端扩展网路由冲突，请保留当前配置并核对。');
    for (const ip of new Set(p.studio.rules.map((r) => r.from))) {
      const route = await this.ip('route', 'get', ip);
      if (route[0]?.dev !== p.access.interface) throw Error('扩展网成员回程未经过 tun66。');
    }
  }
  // The previous release used numeric comment suffixes. Discover the existing
  // tag once per instance so a hot upgrade keeps ownership of the live rules.
  async ruleArgs(r) {
    const idx = r.args.indexOf('--comment') + 1;
    const tag = idx && r.args[idx];
    if (!/^relay-[0-9a-f]{12}-ext$/.test(tag)) return r.args;
    if (!this.overlayTags.has(tag)) {
      const prefix = tag.slice(0, -3);
      const output = await this.cmd('iptables', ['-w', '5', '-S', 'FORWARD']);
      const tags = new Set();
      for (const line of output.split('\n')) {
        const match = line.match(
          /^\-A FORWARD .* -m comment --comment "?(relay-[a-f0-9]{12}-(?:ext|[0-9]{3}))"? -j (?:DROP|ACCEPT)$/,
        );
        if (match?.[1].startsWith(prefix)) tags.add(match[1]);
      }
      if (tags.size > 1) throw Error('发现冲突的扩展网规则标记，请先核实现场防火墙。');
      this.overlayTags.set(tag, [...tags][0] || tag);
    }
    const args = r.args.slice();
    args[idx] = this.overlayTags.get(tag);
    return args;
  }
  async filterDelta(del, insert) {
    const resolve = async (group) => {
      const list = [];
      for (const rule of group) list.push({ ...rule, args: await this.ruleArgs(rule) });
      return list;
    };
    del = await resolve(del);
    insert = await resolve(insert);
    const bin = {
      nft: '/usr/sbin/iptables-nft-restore',
      legacy: '/usr/sbin/iptables-legacy-restore',
    }[this.backend];
    if (!bin) throw Error('不支持当前防火墙后端。');
    const line = (op, r) => {
      if (
        r.table !== 'filter' ||
        r.chain !== 'FORWARD' ||
        !r.args.every((a) => typeof a === 'string' && /^[A-Za-z0-9_.\/-]+$/.test(a))
      )
        throw Error('拒绝非法转发参数。');
      return [op, 'FORWARD', ...r.args].join(' ');
    };
    const input = [
      '*filter',
      ...del.map((r) => line('-D', r)),
      ...[...insert].reverse().map((r) => line('-I', r)),
      'COMMIT',
      '',
    ].join('\n');
    await this.exec(bin, ['--wait', '5', '--noflush'], { input, timeout: 15000 });
  }
  async ipt(r, op) {
    const args = [
      '-w',
      '5',
      '-t',
      r.table,
      op,
      r.chain,
      ...(op === '-I' ? ['1'] : []),
      ...(await this.ruleArgs(r)),
    ];
    try {
      await this.cmd('iptables', args);
      return true;
    } catch (e) {
      if (op === '-C' && e.code === 1) return false;
      throw e;
    }
  }
  async configure(p, id) {
    for (const r of rules(p, id).reverse()) {
      if (!(await this.ipt(r, '-C'))) await this.ipt(r, '-I');
    }
    if (!p.access && !(await this.address(p))) {
      await this.cmd('ip', [
        'addr',
        'add',
        p.input.probe + '/32',
        'dev',
        'lo',
        'label',
        'lo:relay',
      ]);
    }
  }
  async verify(p, id) {
    if (!p.access && !(await this.address(p))) return false;
    for (const r of rules(p, id)) if (!(await this.ipt(r, '-C'))) return false;
    return true;
  }
  async remove(p, id) {
    if (!p.access && (await this.address(p)))
      await this.cmd('ip', [
        'addr',
        'del',
        p.input.probe + '/32',
        'dev',
        'lo',
        'label',
        'lo:relay',
      ]);
    for (const r of rules(p, id)) {
      if (await this.ipt(r, '-C')) await this.ipt(r, '-D');
    }
  }
  async probe(p) {
    try {
      await this.cmd('ping', ['-n', '-I', p.input.probe, '-c', '3', '-w', '6', p.input.pilotHost]);
      return true;
    } catch (e) {
      if (e.code === 1) return false;
      throw e;
    }
  }
  async restart() {
    // The restore unit uses the same flock. Queue the restart and release this lock first.
    await this.cmd('systemctl', [
      '--no-block',
      'restart',
      'strongswan.service',
      'relay-gateway.service',
      'relay-status.timer',
    ]);
  }
  async logs() {
    const text = await this.cmd('journalctl', [
      '-u',
      'strongswan.service',
      '--since',
      '-15min',
      '-n',
      '300',
      '--no-pager',
      '-o',
      'cat',
    ]);
    return hints(text);
  }
}
module.exports = { Linux };
