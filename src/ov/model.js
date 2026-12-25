'use strict';
const { isIPv4, parseCidr, cidrOverlap, ipToInt, intToIp } = require('../util');
const channel = '/channel/ov';
const source = { interface: 'tun66', statusFile: channel + '/status' };
function managed(a) {
  return a?.interface === source.interface && a.statusFile === source.statusFile;
}
function checkConfig(input) {
  const { endpoint, port, pool, office, studio, oldPool, dns } = input;
  if (
    typeof endpoint !== 'string' ||
    endpoint.length > 253 ||
    !(
      isIPv4(endpoint) ||
      (/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i.test(endpoint) &&
        endpoint.split('.').every((x) => x.length > 0 && x.length <= 63))
    ) ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    port === 4500 ||
    !(dns === '' || isIPv4(dns))
  )
    throw Error('请检查公网地址、UDP 端口（1024–65535，排除 4500）和可选 DNS 地址。');
  const nets = [pool, oldPool, office, studio].map((s) => {
    const n = parseCidr(s);
    if (
      !n ||
      n.cidr !== s ||
      n.prefix > 30 ||
      !['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'].some(
        (c) => parseCidr(c).network <= n.network && parseCidr(c).broadcast >= n.broadcast,
      )
    )
      throw Error('请填写规范的私网 IPv4 网段，必须核实旧服务器地址池。');
    return n;
  });
  if (nets[0].prefix < 20 || nets[0].prefix > 28) throw Error('新地址池支持 /20 至 /28。');
  if (nets.some((n, i) => nets.slice(i + 1).some((m) => cidrOverlap(n, m))))
    throw Error('新旧地址池、办公网和演播室不能相互重叠。');
  return { endpoint, port, pool, office, studio, oldPool, dns };
}
function matchPlan(p, state, deploy = true) {
  const c = state?.config;
  if (
    !state?.running ||
    !c ||
    !managed(p.access) ||
    p.input.homeMode !== 'nat' ||
    ['pool', 'office', 'studio'].some((k) => p.input[k] !== c[k])
  )
    throw Error('内置 OpenVPN 未就绪或网段不一致。请选择 NAT 模式，保留旧家庭路由。');
  if (
    deploy &&
    (p.studio ? p.studio.rules : p.access.rules).some(
      (r) => !state.members.some((m) => m.ip === r.from && !m.revoked),
    )
  )
    throw Error('授权来源必须是内置 OpenVPN 已分配且有效的成员地址。');
}
function memberIP(cfg, rows, requested) {
  const pool = parseCidr(cfg.pool);
  for (let n = pool.network + 2; n < pool.broadcast; n++) {
    const ip = intToIp(n);
    if ((!requested || requested === ip) && !rows.some((m) => m.ip === ip)) return ip;
  }
  throw Error('固定地址不可用。网关、已分配或曾授权的地址不能复用。');
}
function renderServer(c, base, channelDir = channel) {
  const pool = parseCidr(c.pool),
    office = parseCidr(c.office);
  return [
    'port ' + c.port,
    'proto udp4',
    'dev ' + source.interface,
    'topology subnet',
    'server ' + pool.address + ' ' + pool.netmask + ' nopool',
    'disable-dco',
    'push "route ' + office.address + ' ' + office.netmask + '"',
    ...(c.dns ? ['push "dhcp-option DNS ' + c.dns + '"'] : []),
    'ca ' + base + '/ca.crt',
    'cert ' + base + '/server.crt',
    'key ' + base + '/server.key',
    'dh none',
    'tls-version-min 1.2',
    'remote-cert-tls client',
    'verify-client-cert require',
    'tls-crypt ' + base + '/tc.key',
    'data-ciphers AES-256-GCM:AES-128-GCM',
    'client-config-dir ' + base + '/ccd',
    'ccd-exclusive',
    'max-routes-per-client 1',
    'crl-verify ' + base + '/revoked dir',
    'max-clients 128',
    'management ' + base + '/admin.sock unix',
    'status ' + channelDir + '/status 3',
    'status-version 3',
    'keepalive 10 60',
    'persist-key',
    'persist-tun',
    'verb 3',
    '',
  ].join('\n');
}
function profile(c, ca, cert, key, tc) {
  return [
    'client',
    'dev tun',
    'proto udp4',
    'remote ' + c.endpoint + ' ' + c.port,
    'resolv-retry infinite',
    'nobind',
    'persist-key',
    'persist-tun',
    'remote-cert-tls server',
    'verify-x509-name relay-server name',
    'tls-version-min 1.2',
    'data-ciphers AES-256-GCM:AES-128-GCM',
    'verb 3',
    ...Object.entries({ ca, cert, key, 'tls-crypt': tc }).map(
      ([k, v]) => '<' + k + '>\n' + v.trim() + '\n</' + k + '>',
    ),
    '',
  ].join('\n');
}
function guardRules(c) {
  const dev = source.interface,
    hub = intToIp(ipToInt(parseCidr(c.pool).address) + 1);
  // These deny rules precede the daemon. The gateway inserts IPsec-only grants above them.
  return [
    [
      'INPUT',
      '-i',
      dev,
      '-s',
      c.pool,
      '-d',
      hub,
      '-p',
      'icmp',
      '--icmp-type',
      'echo-request',
      '-j',
      'ACCEPT',
    ],
    ['INPUT', '-i', dev, '-j', 'DROP'],
    ['FORWARD', '-i', dev, '-j', 'DROP'],
    ['FORWARD', '-o', dev, '-j', 'DROP'],
    ['INPUT', '-p', 'udp', '--dport', String(c.port), '-j', 'ACCEPT'],
  ].map(([chain, ...args]) => [chain, '-m', 'comment', '--comment', 'relay-openvpn', ...args]);
}
module.exports = {
  source,
  channel,
  managed,
  checkConfig,
  memberIP,
  renderServer,
  profile,
  guardRules,
  matchPlan,
};
