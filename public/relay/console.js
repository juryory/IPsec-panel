'use strict';
// Authenticated entry point. Never loads demo.js or the simulated inventory.
const pages = {
  overview: '网络概览',
  gateway: '网关管理',
  openvpn: 'OpenVPN 服务',
  sites: '站点与会话',
  users: '远程成员',
  plan: '接入配置',
  logs: '活动日志',
  updates: '版本管理',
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
const sources = {
  disabled: '尚未配置',
  unavailable: '读取失败',
  stale: '快照已过期',
  ready: '已读取',
};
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
    GatewayUI.reset();
    loaded = false;
    snapshot = null;
    values = { ...HybridVPN.defaults };
    drawers.close();
    $('rail').innerHTML = '';
    $('bar').innerHTML = '';
    throw Error('请返回管理面板登录后重新打开。');
  }
  const result = await res.json();
  if (!res.ok)
    throw Error(
      res.status < 500 || res.status === 503 ? result.error : '服务器读取失败，请查看服务日志。',
    );
  return result;
}
function homeAction() {
  return snapshot?.observe || snapshot?.role === 'viewer'
    ? button('logout', '退出登录', 'users', 'plain')
    : back;
}
function allowedPage(k) {
  return (
    Object.hasOwn(pages, k) &&
    (k !== 'plan' || snapshot.role === 'admin') &&
    (k !== 'gateway' || snapshot.managed) &&
    (k !== 'openvpn' || snapshot.updates) &&
    (k !== 'updates' || snapshot.updates)
  );
}
function menuLive() {
  $('rail').innerHTML =
    '<div class="brand">' +
    logo +
    'Relay</div><div class="navgroup">工作空间</div>' +
    Object.entries(pages)
      .filter(([k]) => allowedPage(k))
      .map(
        ([k, v]) =>
          '<a class="' +
          (view === k ? 'active' : '') +
          '" href="#' +
          k +
          '">' +
          icon(k === 'gateway' || k === 'openvpn' ? 'server' : k === 'updates' ? 'refresh' : k) +
          v +
          '</a>',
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
    (snapshot.mock
      ? '开发模拟模式'
      : snapshot.managed
        ? '网关管理已启用'
        : snapshot.observe
          ? '只读监控'
          : '面板采集 · 只读') +
    '</span>' +
    (snapshot.role === 'admin' ? ib('accounts', '账号管理', 'users') : '<small>只读</small>') +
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
      ? empty(
          '状态文件 ' +
            sources[o.state] +
            (snapshot.managed
              ? '。正式接入时可在接入配置中选择同机 OpenVPN 来源。'
              : '。仅支持 v2 或 v3 快照。'),
        )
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
  if (view === 'openvpn') return '<div id="ov-main">' + empty('正在检查 OpenVPN 服务…') + '</div>';
  if (view === 'updates') return '<div id="version-manager">' + empty('正在读取版本…') + '</div>';
  if (view === 'gateway') return '<div id="gw-detail">' + empty('正在读取网关…') + '</div>';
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
          : empty(
              ipsec.fresh ? '暂无已登记或已发现的成员。' : 'IPsec 采集不可用，无法确定成员状态。',
            ),
      ) + sessions(openvpn)
    );
  if (view === 'logs')
    return box(
      '最近 50 条记录',
      events.length
        ? table(
            ['时间', '类型', '对象', '操作结果'],
            events.map((e) => [
              when(e.ts),
              h(e.type === 'gateway' ? '网关' : e.type),
              h(e.entity || '系统'),
              h(e.operation || '—'),
            ]),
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
      ipsec.fresh
        ? ipsec.sites.filter((s) => ['installed', 'observed'].includes(s.status)).length
        : '—',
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
    (snapshot.managed
      ? '<div class="gw-start">' +
        '<div><h2>H3C · 云端网关</h2><small>WAN1 接入专网，WAN2 保持本地收流</small></div>' +
        '<div class="gw-actions"><a class="btn" href="#plan">接入配置</a><a class="btn primary" href="#gateway">管理网关</a></div></div>'
      : '') +
    gatewayCard(snapshot.gateway) +
    siteTable(ipsec.sites) +
    sessions(openvpn)
  );
}
function render() {
  if (!loaded || !snapshot) return;
  const page = location.hash.slice(1);
  view = allowedPage(page) ? page : 'overview';
  document.body.classList.remove('menu');
  drawers.close();
  menuLive();
  GatewayUI.clearSecret();
  checkNo++;
  const actions =
    view === 'plan'
      ? '<div class="plan-actions">' +
        planActions() +
        (snapshot.managed ? '' : button('check', '检查冲突', 'access')) +
        button('save', '保存草案', 'check', snapshot.managed ? 'btn' : 'btn primary') +
        (snapshot.managed ? button('gw:launch', '预检并部署', 'access', 'btn primary') : '') +
        '</div>'
      : snapshot.observe || snapshot.role === 'viewer'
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
  UpdateUI.mount();
  if (view === 'openvpn') OpenVPN.mount();
  if (view === 'gateway') GatewayUI.fetchStatus();
  if (view === 'plan') {
    bindPlan();
    if (snapshot.managed) GatewayUI.bindPlanAccess();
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
    if (data.role !== 'admin') {
      GatewayUI.reset();
      values = { ...HybridVPN.defaults };
      version = 0;
    }
    if (snapshot && snapshot.role !== data.role) loaded = false;
    if (!loaded) {
      const draft = data.role === 'admin' ? await request('plan') : { revision: 0 };
      version = draft.revision;
      GatewayUI.load(draft.access);
      if (draft.values) values = HybridVPN.plan(draft.values).input;
      loaded = true;
    }
    if (id !== seq) return;
    snapshot = data;
    if (data.role !== 'admin' || view !== 'plan' || !$('params')) render();
    else toast('状态已更新，当前输入已保留。');
  } catch (e) {
    failure(e);
  } finally {
    busy = false;
  }
}
function gatewayCard(g) {
  if (!g) return '';
  if (g.state === 'idle' || g.state === 'unavailable')
    return box(
      '云端网关',
      empty(g.state === 'idle' ? '未载入网关配置。' : '采集快照失效，请在网关管理中运行诊断。'),
    );
  return box(
    g.mode === 'pilot' ? 'H3C 隔离联调' : g.mode === 'parallel' ? 'H3C 并行接入' : 'H3C 办公网接入',
    '<div class="pad">' +
      kv([
        ['连接与密钥', g.loaded ? '已加载' : '未完整加载'],
        ['防火墙与地址', g.network ? '已核对' : '异常'],
        ['双向加密计数', g.bidirectional ? '双向有流量' : '未确认'],
        ...(g.mode === 'parallel'
          ? [
              [
                '227 演播室',
                g.coverage?.[1]
                  ? g.coverage[1].installed
                    ? '保护流已协商'
                    : '等待协商'
                  : '远程访问关闭',
              ],
            ]
          : []),
        ['状态', g.hint],
      ]) +
      '</div>',
  );
}
async function accounts() {
  const list = await request('accounts');
  const pass = (name, label, auto = 'new-password') =>
    '<label class="full">' +
    label +
    '<input type="password" required name="' +
    name +
    '" autocomplete="' +
    auto +
    '"></label>';
  draw(
    '控制台账号',
    '<div class="notice">管理员 ' +
      h(snapshot.username) +
      ' · 只读用户可查看运行信息，不授予 VPN 接入权限。</div>' +
      '<h3>添加只读用户</h3><form class="fields grid" id="create-viewer"><label class="full">用户名<input name="username" required autocomplete="off"></label>' +
      pass('password', '密码（12–128 位）') +
      '<button class="btn primary" type="submit">创建用户</button></form>' +
      (list.length
        ? table(
            ['只读用户', '操作'],
            list.map((v) => [
              h(v.username),
              '<div class="gw-actions">' +
                button('reset:' + v.id, '重置密码', '', 'plain') +
                button('remove:' + v.id, '移除', '', 'plain') +
                '</div>',
            ]),
          )
        : '') +
      '<h3>修改管理员密码</h3><form class="fields grid" id="change-password">' +
      pass('current_password', '当前密码', 'current-password') +
      pass('new_password', '新密码（至少 8 位）') +
      '<button class="btn primary" type="submit">修改并退出</button></form>',
  );
  for (const form of ['create-viewer', 'change-password']) {
    $(form).onsubmit = async (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(e.target));
      try {
        if (form === 'create-viewer') {
          await request('accounts', 'POST', data);
          await accounts();
          toast('已添加只读用户。');
        } else {
          await request('../admin', 'PUT', data);
          location.replace('../index.html');
        }
      } catch (err) {
        if (!loaded) failure(err);
        else toast(err.message);
      }
    };
  }
}
async function run(act) {
  const [k, id] = act.split(':');
  if (k === 'ov') return OpenVPN.run(id, act.split(':')[2]).catch((e) => toast(e.message));
  if (k === 'gw') return GatewayUI.run(id);
  if (k === 'update') return UpdateUI.run(id);
  if (k === 'logout') {
    GatewayUI.reset();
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
  if (k === 'reset' && snapshot.role === 'admin') {
    draw(
      '重置只读账号密码',
      '<form class="fields" id="reset-viewer"><label>新密码（12–128 位）<input type="password" name="password" autocomplete="new-password" required minlength="12" maxlength="128"></label><div class="actions"><button type="submit" class="btn primary">重置并注销原会话</button></div><p role="alert" id="reset-error"></p></form>',
    );
    $('reset-viewer').onsubmit = async (e) => {
      e.preventDefault();
      try {
        await request('accounts/' + id, 'PUT', Object.fromEntries(new FormData(e.target)));
        await accounts();
        toast('密码已重置。');
      } catch (err) {
        if (!loaded) failure(err);
        else if ($('reset-error')) $('reset-error').textContent = err.message;
      }
    };
    return;
  }
  if ((k === 'accounts' || k === 'remove') && snapshot.role === 'admin') {
    try {
      if (k === 'remove') {
        if (!confirm('移除该用户并立即注销其全部会话？')) return;
        await request('accounts/' + id, 'DELETE');
      }
      await accounts();
    } catch (err) {
      if (!loaded) failure(err);
      else toast(err.message);
    }
    return;
  }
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
        (snapshot.observe || snapshot.role === 'viewer' || !s.id
          ? ''
          : '<a class="plain" href="../index.html#/sites/' + Number(s.id) + '">打开站点管理</a>'),
    );
    return;
  }
  if (view !== 'plan') return;
  try {
    if (k === 'json' && snapshot.managed) {
      GatewayUI.backup(HybridVPN.plan(values).input, GatewayUI.access());
      return;
    }
    if (handlePlanAction(k, id)) return;
    const input = HybridVPN.plan(values).input;
    if (k === 'save' && !saving) {
      saving = true;
      try {
        const d = await request('plan', 'PUT', {
          revision: version,
          values: input,
          access: snapshot.managed ? GatewayUI.access() : null,
        });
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
  if (!document.hidden && !drawers.open && view !== 'plan' && view !== 'updates' && loaded)
    refresh();
}, 30000);
refresh();
