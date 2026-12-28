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
  n == null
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
  }).catch(() => {
    throw Error('连接中断。请检查网络，刷新核对操作结果后再重试。');
  });
  if (res.status === 401 || res.status === 428) Maintenance.sync({ remaining: 0 });
  if (res.status === 401) {
    queries.clear();
    GatewayUI.reset();
    loaded = false;
    snapshot = null;
    values = { ...HybridVPN.defaults };
    drawers.close();
    $('rail').innerHTML = '';
    $('bar').innerHTML = '';
    throw Error('请返回管理面板登录后重新打开。');
  }
  const result = await res.json().catch(() => {
    throw Error('服务响应异常，请稍后重试。');
  });
  if (!res.ok)
    throw Error(
      res.status < 500 || res.status === 503
        ? result.error || '服务暂时不可用，请稍后重试。'
        : '服务器读取失败，请查看服务日志。',
    );
  if (result.maintenance) Maintenance.sync(result.maintenance);
  return result;
}
function homeAction() {
  return snapshot?.observe || snapshot?.role === 'viewer'
    ? button('logout', '退出登录', 'exit', 'plain')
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
const groups = [
  ['监控', ['overview', 'sites', 'logs']],
  ['访问管理', ['openvpn', 'users', 'gateway']],
  ['系统', ['plan', 'updates']],
];
const menuIcons = { gateway: 'server', openvpn: 'access', updates: 'package' };
function menuLive() {
  const { role, username, managed, observe, mock } = snapshot;
  const group = groups.find(([, items]) => items.includes(view))[0];
  const navigation = groups
    .map(([name, items]) => {
      const links = items
        .filter(allowedPage)
        .map(
          (k) =>
            `<a href="#${k}" ${k === view ? 'class="active" aria-current="page"' : ''}>${icon(menuIcons[k] || k, 18)}${pages[k]}</a>`,
        )
        .join('');
      return links ? `<div class="navgroup">${name}</div>${links}` : '';
    })
    .join('');
  $('rail').innerHTML = `<div class="brand">${logo}Relay</div><nav>${navigation}</nav>
  <div class="grow"></div><div class="identityBox">
  <div class="row"><span class="initial">${h(Array.from(username || 'R')[0].toUpperCase())}</span><div class="who"><strong>${h(username || '当前用户')}</strong><small>${role === 'admin' ? '管理员' : '只读用户'}</small></div>${role === 'admin' ? ib('accounts', '账号管理', 'plan') : ''}</div>
  ${homeAction()}</div>`;
  $('bar').innerHTML =
    `<div class="row crumb"><button class="mobile" data-do="menu" aria-label="打开菜单" aria-expanded="false" aria-controls="rail">${icon('menu')}</button><span>${group}</span>${icon('chev', 14)}<h1>${pages[view]}</h1></div>
  <div class="row tools">${mock ? '<span class="demo">模拟环境</span>' : ''}${role === 'viewer' ? '<span class="demo">只读</span>' : !managed && observe ? '<span class="demo">监控模式</span>' : ''}
  <small id="last-read" title="IPsec 最近采集时间">${snapshot.ipsec.fresh ? '采集于 ' + new Date(snapshot.ipsec.sampled * 1000).toLocaleTimeString('zh-CN', { hour12: false }) : '采集异常'}</small>
  ${managed ? '<button id="maintenance" data-do="maintenance" type="button"></button>' : ''}
  ${ib('reload', '刷新状态', 'refresh')}</div>`;
  Maintenance.paint();
  document.title = pages[view] + ' · Relay';
}
const actionLink = (page, title) =>
  `<a class="jump" href="#${page}">${title}${icon('chev', 14)}</a>`;
const sectionTitle = (name, count) => `${name} <span class="count">${count}</span>`;
const eventNames = {
  system: '系统事件',
  admin: '管理操作',
  up: '连接建立',
  down: '连接断开',
  gateway: '网关操作',
  plan: '接入配置',
  user: '成员变更',
  site: '站点变更',
};
const eventTitle = (e) => e.operation || eventNames[e.type] || e.type;
const shortTime = (t) =>
  new Date(t * 1000).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
function recent(events) {
  return box(
    '最近活动',
    events.length
      ? '<ol class="history">' +
          events
            .slice(0, 4)
            .map(
              (e) =>
                `<li><span class="marker ${e.type === 'down' || e.operation?.includes('失败') ? 'problem' : ''}"></span><div><b>${h(eventTitle(e))}</b><small>${h(e.entity || '系统')}</small></div><time title="${h(when(e.ts))}">${h(shortTime(e.ts))}</time></li>`,
            )
            .join('') +
          '</ol>'
      : empty('操作和连接事件将在这里显示。'),
    actionLink('logs', '全部日志'),
  );
}
function networkMap(g, o) {
  if (!g) return '';
  const link = snapshot.managed ? actionLink('gateway', '管理网关') : '';
  if (g.state === 'idle' || g.state === 'unavailable') {
    return box(
      '云端网关',
      empty(
        g.state === 'idle'
          ? '还没有接入站点。' + (snapshot.managed ? '请在接入配置中预检并部署。' : '')
          : '无法读取网关状态，请检查采集服务并重试。',
      ),
      snapshot.managed && g.state === 'idle' ? actionLink('plan', '配置接入') : link,
    );
  }
  const fresh = snapshot.ipsec.fresh,
    ready = fresh && g.state === 'ready',
    ok = ready && g.loaded && g.network && g.phase === 'installed';
  const destinations = g.coverage || [];
  const connected = o.state === 'ready';
  const mode = { pilot: '隔离测试', parallel: '并行接入', cutover: '正式切换' }[g.mode] || '';
  function point(mark, title, sub, state, href) {
    const el = href ? 'a' : 'div';
    return `<${el} class="point ${state}" ${href ? 'href="#' + href + '"' : ''}><span class="symbol">${icon(mark, 25)}</span><div><b>${h(title)}</b><small>${h(sub)}</small></div></${el}>`;
  }
  const gateway = point(
    'cloud',
    'Relay 网关',
    ready
      ? g.loaded && g.network
        ? '密钥与防火墙已核对'
        : '配置待核对'
      : fresh
        ? '操作待恢复'
        : '采集已过期',
    ready && g.network && g.loaded ? 'ok' : 'pending',
    snapshot.managed ? 'gateway' : 'sites',
  );
  const segment = (s, i) => {
    const label = g.mode === 'pilot' ? '测试主机' : i ? '扩展网' : '主网';
    const detail =
      !fresh && s.shared
        ? '共用计数 · 已过期'
        : !ready
          ? '待核对'
          : !s.installed
            ? '待协商'
            : s.shared
              ? '共用计数'
              : s.traffic
                ? '双向流量'
                : '待验证回包';
    return point(
      i ? 'sites' : 'server',
      label + ' · ' + detail,
      s.net,
      ready && s.installed && s.traffic && !s.shared ? 'ok' : 'pending',
      'sites',
    );
  };
  const hasVPN = g.mode !== 'pilot' && (o.state !== 'disabled' || g.mode === 'parallel');
  const incoming = hasVPN
    ? point(
        'devices',
        'OpenVPN',
        connected ? o.sessions.length + ' 个在线会话' : sources[o.state],
        connected ? (o.sessions.length ? 'ok' : '') : 'pending',
        snapshot.updates ? 'openvpn' : 'sites',
      )
    : '';
  const line = (good, txt) =>
    `<div class="cable ${good ? 'linked' : ''}"><span>${txt}</span></div>`;
  const warning = !fresh
    ? ''
    : !ready
      ? '网关配置尚未就绪，请检查上次操作。'
      : !g.loaded || !g.network
        ? '连接、密钥或防火墙尚未通过核对，请运行网关诊断。'
        : !ok
          ? g.hint || '隧道尚未建立。'
          : '';
  return `<section class="panel topology">
  <div class="panelhead"><h2>连接路径</h2><span class="mode">${mode}</span>${link}</div>
  ${warning ? '<div class="notice warn" role="status">' + h(warning) + '</div>' : ''}
  <div class="routeMap ${incoming ? '' : 'direct'}">${incoming}${incoming ? line(connected && o.sessions.length, '会话') : ''}
  ${gateway}${line(ok, 'IPsec · ' + (ok ? '已建立' : '待核对'))}
  <div class="endpoints">${destinations.length ? destinations.map(segment).join('') : point('sites', '站点', '未读取到网段', 'pending', 'sites')}</div></div>
  <div class="pathfoot">${icon('info', 15)}<span>${g.mode === 'parallel' && destinations.length === 1 ? '扩展网远程访问已关闭。' : ''}${!fresh ? '当前流量未知' : g.bidirectional ? '已有双向加密流量' : '尚未确认双向加密流量'}。业务连通性和换钥需单独验证。</span>
  ${snapshot.managed ? actionLink('plan', '接入配置') : ''}</div></section>`;
}
function overview() {
  const { ipsec, openvpn: o, day, events, gateway } = snapshot;
  const total = ipsec.sites.filter((s) => ['installed', 'observed'].includes(s.status)).length;
  const stats = [
    ['已建站点隧道', ipsec.fresh ? total : '—', 'sites', 'sites'],
    [
      '在线会话',
      o.state === 'ready' ? o.sessions.length : '—',
      'devices',
      snapshot.updates ? 'openvpn' : 'sites',
    ],
    ['24 h 接收', bytes(day.rx), 'receive'],
    ['24 h 发送', bytes(day.tx), 'send'],
  ];
  const strip = stats
    .map(([label, n, ic, page]) => {
      const el = page ? 'a' : 'div';
      const [num, unit] = String(n).split(' ');
      return `<${el} ${page ? 'href="#' + page + '"' : ''}><small>${icon(ic, 16)}${ic === 'devices' ? 'OpenVPN ' : 'IPsec '}${label}</small><strong>${h(num)}${unit ? ' <span>' + h(unit) + '</span>' : ''}</strong></${el}>`;
    })
    .join('');
  const alerts = !ipsec.fresh
    ? '<div class="notice warn">IPsec 采集失败，站点状态可能已过期。请刷新或检查采集服务。</div>'
    : '';
  const needsList =
    !gateway ||
    ipsec.sites.length > 1 ||
    ipsec.sites.some((s) => !['installed', 'disabled'].includes(s.status));
  return (
    alerts +
    '<div class="stats">' +
    strip +
    '</div>' +
    networkMap(gateway, o) +
    (needsList ? siteTable(ipsec.sites) : '') +
    '<div class="overviewTail">' +
    sessions(o, true) +
    recent(events) +
    '</div>'
  );
}
function siteTable(list) {
  return box(
    sectionTitle('IPsec 站点', list.length),
    list.length
      ? table(
          ['站点', '接口', '内网', '保护网段对', '状态', ''],
          list.map((s, i) => [
            h(s.name),
            h(s.wan),
            s.nets.map(h).join('<br>'),
            s.covered === null ? '—' : s.covered + ' / ' + s.expected,
            snapshot.ipsec.fresh
              ? badge(s.status === 'installed', statusNames[s.status], statusNames[s.status])
              : badge(false, '', '数据已过期'),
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
function sessions(o, summary = false) {
  return box(
    sectionTitle('OpenVPN 会话', o.state === 'ready' ? o.sessions.length : '—'),
    o.state !== 'ready'
      ? empty(
          o.state === 'disabled'
            ? '尚未配置 OpenVPN 状态来源。'
            : '会话数据' + sources[o.state] + '。请检查状态文件或服务后刷新。',
        )
      : o.sessions.length
        ? table(
            ['证书身份', '隧道地址', '接收', '发送'],
            (summary ? o.sessions.slice(0, 5) : o.sessions).map((c) => [
              h(c.name),
              h(c.ip || '—'),
              bytes(c.rx),
              bytes(c.tx),
            ]),
          )
        : empty('当前没有在线设备。'),
    summary ? actionLink('sites', '全部会话') : '<small>' + when(o.ts) + '</small>',
  );
}
// Keep the current query during polling. Values never leave the page.
const queries = new Map();
function filterTable(key, hint, categories, headings, rows) {
  const [q, category] = queries.get(key) || ['', ''];
  return `<div data-filter="${key}"><div class="filters">
    <input type="search" aria-label="${hint}" placeholder="${hint}" value="${h(q)}">
    <select aria-label="筛选${headings[1]}">${Object.entries(categories)
      .map(
        ([k, v]) => `<option value="${h(k)}" ${k === category ? 'selected' : ''}>${h(v)}</option>`,
      )
      .join('')}</select>
    <small role="status"></small></div>${table(headings, rows)}
    <div class="empty-query" hidden>没有匹配的记录。<button class="plain" data-clear>清除筛选</button></div></div>`;
}
function bindFilter(container) {
  const wrap = container.querySelector('[data-filter]');
  if (!wrap) return;
  const search = wrap.querySelector('input'),
    select = wrap.querySelector('select');
  const rows = Array.from(wrap.querySelectorAll('tbody tr'));

  function filter() {
    queries.set(wrap.dataset.filter, [search.value, select.value]);
    const term = search.value.trim().toLowerCase();
    let hits = 0;
    for (const r of rows) {
      r.hidden =
        !r.textContent.toLowerCase().includes(term) ||
        (!!select.value && r.cells[1].textContent !== select.selectedOptions[0].text);
      if (!r.hidden) hits++;
    }
    wrap.querySelector('small[role=status]').textContent = hits + ' / ' + rows.length;
    wrap.querySelector('.empty-query').hidden = !!hits;
  }
  search.oninput = select.onchange = filter;
  wrap.querySelector('[data-clear]').onclick = () => {
    search.value = '';
    select.value = '';
    filter();
    search.focus();
  };
  filter();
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
      '最近记录' + '<span class="count">最多 50 条</span>',
      events.length
        ? filterTable(
            'events',
            '搜索对象或操作',
            {
              '': '全部类型',
              ...Object.fromEntries(events.map((e) => [e.type, eventNames[e.type] || e.type])),
            },
            ['时间', '类型', '对象', '操作结果'],
            events.map((e) => [
              when(e.ts),
              h(eventNames[e.type] || e.type),
              h(e.entity || '系统'),
              h(e.operation || '—'),
            ]),
          )
        : empty('暂无日志。'),
    );
  if (view === 'plan')
    return (
      '<div class="draftline">草案 v<b id="version">' +
      version +
      '</b> · 保存不下发，部署后仍需配置站点网关。</div><div id="checks" aria-live="polite"></div>' +
      planner()
    );
  return overview();
}
function render() {
  if (!loaded || !snapshot) return;
  const page = location.hash.slice(1);
  view = allowedPage(page) ? page : 'overview';
  setMenu(false);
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
      : '';
  main.dataset.page = view;
  main.innerHTML =
    (actions ? '<div class="title">' + actions + '</div>' : '') +
    '<div class="live-content">' +
    liveBody() +
    '</div>';
  bindFilter(main);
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
  setMenu(false);
  $('rail').replaceChildren();
  $('bar').replaceChildren();
  GatewayUI.clearSecret();
  snapshot = null;
  drawers.close();
  main.innerHTML =
    '<div class="notice warn" role="alert">' +
    h(e.message) +
    '</div><div class="actions">' +
    back +
    button('reload', '重试', 'refresh') +
    '</div>';
}
function canPoll() {
  return (
    !document.hidden &&
    !drawers.open &&
    !document.body.classList.contains('menu') &&
    !document.querySelector(
      'details[open],input:focus,select:focus,textarea:focus,button:focus-visible,a:focus-visible',
    ) &&
    view !== 'plan' &&
    view !== 'updates' &&
    loaded
  );
}
async function refresh(background = false) {
  if (busy) return;
  const reload = document.querySelector('[data-do="reload"]');
  const restoreFocus = reload?.matches(':focus-visible');
  reload?.setAttribute('aria-busy', 'true');
  const id = ++seq;
  busy = true;
  try {
    const data = await request('status');
    if (background && snapshot?.role === data.role && !canPoll()) return;
    if (data.role !== 'admin') {
      GatewayUI.reset();
      values = { ...HybridVPN.defaults };
      version = 0;
    }
    if (snapshot && snapshot.role !== data.role) {
      loaded = false;
      queries.clear();
    }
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
    if (background && loaded && !canPoll()) toast('自动刷新失败。请检查网络并手动刷新。');
    else failure(e);
  } finally {
    reload?.removeAttribute('aria-busy');
    if (restoreFocus && !drawers.open)
      document.querySelector('[data-do="reload"]')?.focus({ preventScroll: true });
    busy = false;
  }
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
  if (k === 'ov')
    return OpenVPN.run(id, act.split(':')[2]).catch((e) => {
      if (!loaded) return failure(e);
      if (id === 'rights' && drawers.open) draw('设备权限', empty(e.message));
      else toast(e.message);
    });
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
  if (k === 'maintenance') return Maintenance.change();
  if (k === 'reload') return refresh();
  if (k === 'close') return drawers.close();
  if (k === 'menu') return setMenu(!document.body.classList.contains('menu'));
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
        ['站点网段', s.nets.join(', ')],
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
    if (handlePlanAction(k, id)) {
      if (k === 'mode' || k === 'tab')
        main.querySelector('[data-do="' + act + '"]')?.focus({ preventScroll: true });
      return;
    }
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
  if (e.target === $('veil') || e.target.closest('#rail a')) setMenu(false);
});
function setMenu(show) {
  const wasOpen = document.body.classList.contains('menu');
  document.body.classList.toggle('menu', show);
  document.querySelector('.workspace').inert = show;
  const trigger = document.querySelector('[data-do="menu"]');
  trigger?.setAttribute('aria-expanded', String(show));
  if (show) $('rail').querySelector('.active')?.focus();
  else if (trigger && wasOpen && matchMedia('(max-width:1000px)').matches) trigger.focus();
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !drawers.open && document.body.classList.contains('menu'))
    setMenu(false);
});
matchMedia('(max-width:1000px)').addEventListener('change', () => setMenu(false));
window.addEventListener('hashchange', () => {
  render();
  main.focus({ preventScroll: true });
  window.scrollTo(0, 0);
});
window.addEventListener('pageshow', (e) => {
  if (e.persisted) location.reload();
});
setInterval(() => {
  if (canPoll()) refresh(true);
}, 30000);
refresh();
