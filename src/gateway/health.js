'use strict';
const { parseCidr } = require('../util');
const { settings } = require('./spec');

function sessions(events, name) {
  return events.filter((e) => Object.hasOwn(e, name)).map((e) => e[name]);
}
function diagnose(p, id, sas) {
  const { owners, child } = settings(p, id);
  const norm = (v) => String(v).toLowerCase().replace(/^@/, '');
  const established = sas.filter((sa) => sa.state === 'ESTABLISHED');
  const verified = established.filter(
    (sa) =>
      sa.version === '2' &&
      norm(sa['local-id']) === norm(owners[0]) &&
      norm(sa['remote-id']) === norm(owners[1]),
  );
  const installed = verified
    .flatMap((sa) => Object.values(sa['child-sas'] || {}))
    .filter(
      (c) =>
        c.state === 'INSTALLED' && c.name === child && c.mode === 'TUNNEL' && c.protocol === 'ESP',
    );
  const expected = p.site.remote;
  const targets = p.site.local;
  const nets = (c, k) => (c[k] || []).map((x) => parseCidr(x)?.cidr || 'unparsed');
  const children = installed.map((c) => ({
    id: c.uniqueid,
    local: nets(c, 'local-ts'),
    remote: nets(c, 'remote-ts'),
    rx: Number(c['bytes-in'] || 0),
    tx: Number(c['bytes-out'] || 0),
    encap: c.encap === 'yes',
    cipher: c['encr-alg'],
    bits: c['encr-keysize'],
    integrity: c['integ-alg'],
    rekeyIn: c['rekey-time'] || null,
  }));
  const coverage = targets.map((net) => {
    const matches = children.filter((c) => c.remote.includes(net));
    const missing = expected.filter((pool) => !matches.some((c) => c.local.includes(pool)));
    // A shared CHILD_SA cannot tell us which subnet generated its bytes.
    return {
      net,
      missing,
      installed: !missing.length,
      shared: matches.some((c) => c.remote.length > 1),
      traffic: matches.some((c) => c.remote.length === 1 && c.rx > 0 && c.tx > 0),
    };
  });
  const missing = [...new Set(coverage.flatMap((c) => c.missing))];
  const unexpected = children.some(
    (c) => c.local.some((n) => !expected.includes(n)) || c.remote.some((n) => !targets.includes(n)),
  );
  const phase = !established.length
    ? 'waiting'
    : !verified.length
      ? 'identity'
      : !installed.length
        ? 'ike'
        : unexpected || missing.length
          ? 'selectors'
          : 'installed';
  return {
    phase,
    coverage,
    ikeCount: verified.length,
    children,
    missing,
    unexpected,
    bidirectional: children.some((c) => c.rx > 0 && c.tx > 0),
    hint: {
      waiting: '尚未建立 IKE。检查 WAN1 自协商、云安全组 UDP 500/4500 与两端身份。',
      identity: 'IKE 版本或身份未匹配，核对两侧 FQDN。',
      ike: '仅 IKE 已建立。核对 ESP、PFS Group_14 和两侧保护流。',
      selectors:
        p.studio && coverage[0].installed && !coverage[1].installed && !unexpected
          ? '211 保护流已建立。等待 H3C 协商 227，请核对新增的第二条保护流。'
          : '已协商的选择器与规划不一致，逐项核对掩码和方向。',
      installed: '保护范围匹配。仍需验证实际回包与换钥。',
    }[phase],
  };
}

// Only return categories. Never send the journal or credentials to the dashboard.
function hints(text) {
  const checks = [
    [
      /NO_PROPOSAL_CHOSEN|no proposal chosen|no acceptable proposal/i,
      '核对两端 AES-CBC-256、SHA256、DH14 和 ESP PFS。',
    ],
    [
      /AUTHENTICATION_FAILED|no shared key|authentication of .* failed|no matching peer config/i,
      '核对双方 FQDN 类型、取值和预共享密钥。',
    ],
    [
      /TS_UNACCEPTABLE|traffic selectors? .*unacceptable|no acceptable traffic selectors/i,
      '检查本端和对端保护网段方向及掩码。',
    ],
    [
      /install.*policy.*failed|unable to install|failed to install|unable to add.*SAD/i,
      '检查内核 XFRM、重复策略和路由。',
    ],
    [/giving up after|peer not responding/i, '检查链路、NAT 映射和 UDP 4500 双向放行。'],
  ];
  return checks.filter(([r]) => r.test(text)).map(([, msg]) => msg);
}
module.exports = { sessions, diagnose, hints };
