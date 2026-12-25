'use strict';
// Authenticated entry point. Never loads demo.js or the simulated inventory.
const pages = {
  overview: '网络概览',
  sites: '站点与会话',
  users: '远程成员',
  plan: '接入配置',
  logs: '活动日志',
};
const statusNames = {
  unknown: '采集不可用',
  observed: '已发现 · 未核对',
  disabled: '已停用',
  offline: '未连接',
  ike: '仅 IKE',
  partial: '网段待核对',
  installed: '隧道已建立',
  residual: '停用后仍有隧道',
};
const sources = { disabled: '尚未配置', unavailable: '读取失败', stale: '快照已过期', ready: '已读取' };
let view = 'overview',
  snapshot = null,
  values = { ...HybridVPN.defaults },
  version = 0,
  loaded = false,
  seq = 0;
let busy = false,
  saving = false,
  checkNo = 0;
const bytes = (n) =>
  n === null
    ? '—'
    : n < 1024
      ? n + ' B'
      : n < 1048576
        ? (n / 1024).toFixed(1) + ' KB'
        : n < 1073741824
          ? (n / 1048576).toFixed(1) + ' MB'
          : (n / 1073741824).toFixed(2) + ' GB';
const when = (t) => (t ? new Date(t * 1000).toLocaleString('zh-CN', { hour12: false }) : '未采集');
const back = '<a class="plain" href="../index.html">返回管理面板</a>';
const empty = (msg) => '<div class="pad meta">' + h(msg) + '</div>';
async function request(path, method = 'GET', body) {
  const res = await fetch('../api/relay/' + path, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'X-Requested-With': 'ipsec-panel', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) {
    loaded = false;
    snapshot = null;
    values = { ...HybridVPN.defaults };
    drawers.close();
    $('rail').innerHTML = '';
    $('bar').innerHTML = '';
    throw Error('请返回管理面板登录后重新打开。');
  }
  const result = await res.json();
  if (!res.ok) throw Error(res.status < 500 ? result.error : '服务器读取失败，请查看服务日志。');
  return result;
}
function homeAction() {
  return snapshot?.observe ? button('logout', '退出观察模式', 'users', 'plain') : back;
}
function menuLive() {
  $('rail').innerHTML =
    '<div class="brand">' +
    logo +
    'Relay</div><div class="navgroup">工作空间</div>' +
    Object.entries(pages)
      .map(
        ([k, v]) =>
          '<a class="' + (view === k ? 'active' : '') + '" href="#' + k + '">' + icon(k) + v + '</a>',
      )
      .join('') +
    '<div class="grow"></div><div class="user">' +
    homeAction() +
    '</div>';
  $('bar').innerHTML =
    '<div class="row crumb"><button class="mobile" data-do="menu" aria-label="菜单">' +
    icon('menu') +
    '</button>' +
    icon('panel', 18) +
    '<span>专网控制台</span>' +
    icon('chev', 15) +
    '<b>' +
    pages[view] +
    '</b></div><div class="row"><span class="demo">' +
    (snapshot.mock ? '开发模拟模式' : snapshot.observe ? '独立观察模式' : '面板采集 · 只读') +
    '</span>' +
    ib('reload', '刷新状态', 'refresh') +
    '</div>';
}
function siteTable(list) {
  return box(
    'IPsec 站点',
    list.length
      ? table(
          ['站点', '接口', '内网', '保护网段对', '状态', ''],
          list.map((s, i) => [
            h(s.name),
            h(s.wan),
            s.nets.map(h).join('<br>'),
            s.covered === null ? '—' : s.covered + ' / ' + s.expected,
            badge(s.status === 'installed', statusNames[s.status], statusNames[s.status]),
            button('site:' + i, '详情', '', 'plain'),
          ]),
        )
      : empty(
          snapshot.ipsec.fresh
            ? '尚未发现 site- 开头的 IPsec 站点。'
            : 'IPsec 采集不可用，无法确定站点状态。',
        ),
  );
}
function sessions(o) {
  return box(
    'OpenVPN 当前会话',
    o.state !== 'ready'
      ? empty('状态文件 ' + sources[o.state] + '。服务端可配置 OPENVPN_STATUS_FILE 读取 v2 或 v3 快照。')
      : o.sessions.length
        ? table(
            ['证书身份', '隧道地址', '接收', '发送'],
            o.sessions.map((c) => [h(c.name), h(c.ip || '—'), bytes(c.rx), bytes(c.tx)]),
          )
        : empty('暂无连接。'),
    '<small>' + when(o.ts) + '</small>',
  );
}
function liveBody() {
  const { ipsec, openvpn, day, events } = snapshot;
  if (view === 'sites')
    return (
      siteTable(ipsec.sites) +
      sessions(openvpn) +
      box(
        'OpenVPN 已报告的 IPv4 路由',
        openvpn.routes.length
          ? table(
              ['网段', '证书身份'],
              openvpn.routes.map((r) => [h(r.cidr), h(r.name)]),
            )
          : empty('没有可用的路由记录。'),
      )
    );
  if (view === 'users')
    return (
      box(
        'IKEv2 成员',
        ipsec.members.length
          ? table(
              ['用户名', '账户', '连接'],
              ipsec.members.map((u) => [
                h(u.name),
                u.enabled === null ? '未登记' : u.enabled ? '启用' : '停用',
                u.online === null ? '未知' : badge(u.online),
              ]),
            )
          : empty(ipsec.fresh ? '暂无已登记或已发现的成员。' : 'IPsec 采集不可用，无法确定成员状态。'),
      ) + sessions(openvpn)
    );
  if (view === 'logs')
    return box(
      '最近 25 条记录',
      events.length
        ? table(
            ['时间', '类型', '对象'],
            events.map((e) => [when(e.ts), h(e.type), h(e.entity || '系统')]),
          )
        : empty('暂无日志。'),
    );
  if (view === 'plan')
    return (
      '<div class="notice">保存草案只更新面板数据库，重新载入后需要重新确认现场条件。当前版本 <b id="version">' +
      version +
      '</b>。</div><div id="checks" aria-live="polite"></div>' +
      planner()
    );
  const metrics = [
    [
      'sites',
      'IPsec 已建隧道',
      ipsec.fresh ? ipsec.sites.filter((s) => ['installed', 'observed'].includes(s.status)).length : '—',
    ],
    ['users', 'OpenVPN 会话', openvpn.state === 'ready' ? openvpn.sessions.length : '—'],
    ['down', 'IPsec 24h 接收', bytes(day.rx)],
    ['arrows', 'IPsec 24h 发送', bytes(day.tx)],
  ];
  return (
    '<div class="metrics">' +
    metrics
      .map(
        ([i, t, n]) =>
          '<div class="metric"><span class="token">' +
          icon(i, 22) +
          '</span><div><small>' +
          t +
          '</small><strong>' +
          n +
          '</strong></div></div>',
      )
      .join('') +
    '</div>' +
    '<div class="notice ' +
    (!ipsec.fresh || openvpn.state !== 'ready' ? 'warn' : '') +
    '">IPsec ' +
    (ipsec.fresh ? '采集于 ' + when(ipsec.sampled) : '采集不可用') +
    '　·　OpenVPN ' +
    sources[openvpn.state] +
    '。仅反映隧道和会话，业务可达性需另行验证。</div>' +
    siteTable(ipsec.sites) +
    sessions(openvpn)
  );
}
function render() {
  if (!loaded || !snapshot) return;
  const page = location.hash.slice(1);
  view = Object.hasOwn(pages, page) ? page : 'overview';
  document.body.classList.remove('menu');
  drawers.close();
  menuLive();
  checkNo++;
  const actions =
    view === 'plan'
      ? '<div class="plan-actions">' +
        planActions() +
        button('check', '检查冲突', 'access') +
        button('save', '保存草案', 'check', 'btn primary') +
        '</div>'
      : snapshot.observe
        ? button('reload', '刷新状态', 'refresh')
        : back;
  main.innerHTML =
    '<div class="spread title"><h1>' +
    pages[view] +
    '</h1>' +
    actions +
    '</div><div class="live-content">' +
    liveBody() +
    '</div>';
  if (view === 'plan') {
    bindPlan();
    $('params').addEventListener('input', () => {
      checkNo++;
      $('checks').replaceChildren();
    });
  }
}
function failure(e) {
  snapshot = null;
  drawers.close();
  main.innerHTML =
    '<div class="notice warn">' +
    h(e.message) +
    '</div><div class="actions">' +
    back +
    button('reload', '重试', 'refresh') +
    '</div>';
}
async function refresh() {
  if (busy) return;
  const id = ++seq;
  busy = true;
  try {
    const data = await request('status');
    if (!loaded) {
      const draft = await request('plan');
      version = draft.revision;
      if (draft.values) values = HybridVPN.plan(draft.values).input;
      loaded = true;
    }
    if (id !== seq) return;
    snapshot = data;
    if (view !== 'plan' || !$('params')) render();
    else toast('状态已更新，当前输入已保留。');
  } catch (e) {
    failure(e);
  } finally {
    busy = false;
  }
}
async function run(act) {
  const [k, id] = act.split(':');
  if (k === 'logout') {
    try {
      await request('../logout', 'POST');
      location.replace('../index.html');
    } catch (e) {
      failure(e);
    }
    return;
  }
  if (k === 'reload') return refresh();
  if (k === 'close') return drawers.close();
  if (k === 'menu') return document.body.classList.toggle('menu');
  if (!snapshot || !loaded) return;
  if (k === 'site') {
    const s = snapshot.ipsec.sites[id];
    draw(
      s.name,
      kv([
        ['状态', statusNames[s.status]],
        ['接口', s.wan],
        ['公司网段', s.nets.join(', ')],
        ['待核对网段对', s.missing?.map((m) => m.local + ' ↔ ' + m.remote).join('，') || '—'],
      ]) +
        '<div class="notice">仅统计在同一条已安装的子隧道中同时出现的网段对。范围收窄或协议限制需手工核对。</div>' +
        (snapshot.observe || !s.id
          ? ''
          : '<a class="plain" href="../index.html#/sites/' + Number(s.id) + '">打开站点管理</a>'),
    );
    return;
  }
  if (view !== 'plan') return;
  try {
    if (handlePlanAction(k, id)) return;
    const input = HybridVPN.plan(values).input;
    if (k === 'save' && !saving) {
      saving = true;
      try {
        const d = await request('plan', 'PUT', { revision: version, values: input });
        version = d.revision;
        if ($('version')) $('version').textContent = String(version);
        toast('已保存草案 v' + version + '，未下发。');
      } finally {
        saving = false;
      }
    }
    if (k === 'check') {
      const n = ++checkNo;
      const result = await request('check', 'POST', input);
      if (n !== checkNo || !$('checks')) return;
      $('checks').innerHTML =
        '<div class="notice ' +
        (result.warnings.length ? 'warn' : '') +
        '">' +
        (result.warnings.length
          ? result.warnings.map(h).join('<br>')
          : '当前记录没有发现网段重叠。仍需核对实际路由、NAT 与 ACL。') +
        '</div>';
    }
  } catch (e) {
    if (!loaded) failure(e);
    else toast(e.message);
  }
}
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-do]');
  if (a) run(a.dataset.do);
  if (e.target === $('veil') || e.target.closest('#rail a')) document.body.classList.remove('menu');
});
window.addEventListener('hashchange', render);
window.addEventListener('pageshow', (e) => {
  if (e.persisted) location.reload();
});
setInterval(() => {
  if (!document.hidden && !drawers.open && view !== 'plan' && loaded) refresh();
}, 30000);
refresh();
