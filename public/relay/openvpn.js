'use strict';
const OpenVPN = (() => {
  const act = (key, label, primary = false) =>
    button('ov:' + key, label, '', primary ? 'btn primary' : 'btn');
  const actions = (...buttons) => '<div class="gw-actions">' + buttons.join('') + '</div>';
  const note = (t) => '<div class="notice">' + h(t) + '</div>';
  const labels = {
    configure: '保存服务配置',
    start: '启动 OpenVPN',
    stop: '停用 OpenVPN',
    add: '添加成员',
    kick: '断开会话',
    profile: '下载配置',
    revoke: '撤销证书',
  };
  const tips = {
    configure:
      '请按原服务器实测值填写旧池。默认推送主网路由，不接管默认上网。扩展网路由在网关管理单独授权。',
    start: '请在云安全组放行新 UDP 端口。启动后先用一台设备测试，不要同时连接新旧 VPN。',
    stop: '新成员都会断开。旧服务器、原网关及证书保留。',
    add: '每台设备单独签发，有效期一年。固定 IP 用于授权，留空自动分配。',
    kick: '客户端可能自动重连。阻止后续连接请用撤销证书。',
    revoke: '永久撤销并删除该成员密钥，地址不再复用。若无法单独断开，将重启新 OpenVPN。',
    profile: '文件包含个人私钥，请只交给对应设备，不要通过群聊分享。',
  };
  let info = null;
  function environment(v) {
    return box(
      '运行条件',
      '<div class="pad">' +
        kv([
          ['容器', !v.available ? '待接入' : v.backendMatch ? '已接入' : '防火墙后端不一致'],
          ['IPv4 转发', v.forwarding ? '已开启' : '未开启，暂不能转发至主网'],
          ['ESP4', v.esp4 ? '已检测到' : '未检测到模块，请核实内核支持'],
          ['主网授权', v.bound ? '已载入 · 仍需实测' : '尚未接入新隧道'],
        ]) +
        '</div>',
    );
  }
  function content(v) {
    const c = v.config;
    if (!v.available)
      return (
        '<div class="ov-grid">' +
        box(
          '首次启用 OpenVPN',
          '<div class="pad ov-stack">' +
            '<p>现有网关没有检测到独立的 OpenVPN 容器。已有容器时请先检查运行状态，避免重复部署。</p>' +
            '<ol><li>确认原编排项目名为 relay，已升级至 3.2 或以上。</li><li>在宝塔 Docker 编排中新建 relay-openvpn，粘贴下方配置并构建启动。保留原编排和数据卷。</li><li>回到此页刷新状态，再配置新地址池。</li></ol>' +
            actions(act('copy', '复制 Compose', true), act('file', '下载 YAML')) +
            '<details><summary>查看独立编排</summary><pre>' +
            h(v.compose) +
            '</pre></details>' +
            '<small>需要宿主机 TUN 和 Docker 构建访问 GitHub。服务默认关闭，不会改动旧 VPN。</small></div>',
        ) +
        environment(v) +
        '</div>'
      );
    const header =
      '<div class="ov-grid">' +
      box(
        '独立服务',
        '<div class="pad ov-stack">' +
          (v.error ? note(v.error) : '') +
          (c
            ? kv([
                ['公网入口', c.endpoint + ' · UDP ' + c.port],
                ['新地址池', c.pool],
                ['旧池 · 仅检查重叠', c.oldPool],
                ['主网', c.office],
                ['DNS', c.dns || '沿用客户端'],
              ])
            : '<p>创建新地址池，使用独立证书与固定地址。旧服务器继续为原成员提供连接。</p>') +
          actions(
            !v.enabled ? act('configure', c ? '编辑配置' : '配置服务', !c) : '',
            c && !v.running && !v.enabled ? act('start', '启动服务', true) : '',
            v.enabled && !v.bound ? act('stop', '停用服务') : '',
            v.running
              ? v.bound
                ? '<a class="btn" href="#gateway">网关管理</a>'
                : act('plan', '配置并行接入', true)
              : '',
          ) +
          '</div>',
        badge(v.running, '运行中', v.enabled ? '恢复中' : '未启动'),
      ) +
      environment(v) +
      '</div>';
    const gw = v.policy;
    function permission(m, key) {
      if (!gw) return '待核对';
      const area = key === 'office' ? gw.access : gw.studio;
      if (!area) return '已关闭';
      const rules = area.rules.filter((r) => r.from === m.ip);
      if (!rules.length) return '<span class="dim">未授权</span>';
      if (rules.some((r) => r.to === gw.values[key] && r.protocol === 'all')) return '全网段';
      return rules.length + ' 条规则';
    }
    const rows = v.members.map((m) => [
      h(m.name) + '<small class="member-ip">' + h(m.ip) + '</small>',
      m.revoked ? '已撤销' : badge(v.running && m.online),
      ...(v.bound ? [permission(m, 'office'), permission(m, 'studio')] : []),
      bytes(m.rx) + ' / ' + bytes(m.tx),
      when(m.created / 1000 + 365 * 86400),
      m.revoked
        ? '—'
        : actions(
            v.bound ? button('ov:rights:' + h(m.id), '设备权限', '', 'btn rights') : '',
            '<button class="icon more" aria-label="' +
              h(m.name) +
              ' 的更多操作" title="更多操作" data-do="ov:more:' +
              h(m.id) +
              '">' +
              icon('more', 20) +
              '</button>',
          ),
    ]);
    const ready = c && v.bound && v.running && !v.error && v.backendMatch && v.forwarding && v.esp4;
    const service = ready
      ? `<details class="service"><summary>${badge(true, '运行中')} <span>${h(c.endpoint)} · UDP ${h(c.port)}</span><span>${h(c.pool)}</span><b>服务详情</b></summary>${header}</details>`
      : header;
    return (
      service +
      (v.bound && !gw
        ? '<div class="notice warn" role="alert">暂时无法确认权限。请刷新页面，并在网关管理检查当前配置。</div>'
        : '') +
      box(
        '设备与证书 <span class="count">' +
          (v.running
            ? v.members.filter((m) => m.online && !m.revoked).length + ' 在线'
            : v.members.length + ' 台') +
          '</span>',
        rows.length
          ? filterTable(
              'members',
              '搜索设备或 IP',
              { '': '全部状态', online: '在线', offline: '未连接', revoked: '已撤销' },
              [
                '设备 / 固定 IP',
                '状态',
                ...(v.bound ? ['主网', '扩展网'] : []),
                '接收 / 发送',
                '证书到期',
                '操作',
              ],
              rows,
            )
          : empty(
              v.running
                ? '还没有设备。添加成员后，下载配置并导入客户端。'
                : '暂无设备。请先启动服务，再添加成员。',
            ),
        v.running ? actions(act('home', '添加共享网关'), act('add', '添加成员', true)) : '',
      ) +
      (v.running && !v.bound
        ? box(
            '并行测试顺序',
            '<ol class="ov-steps"><li>下载测试设备配置，断开该设备上的旧 VPN，导入并连接。确认成员在线，测试新网关 ' +
              h(
                c.pool
                  .split('/')[0]
                  .split('.')
                  .map((x, i) => (i === 3 ? Number(x) + 1 : x))
                  .join('.'),
              ) +
              '。</li><li>配置并行接入，先给单台设备授权。备份现有站点网关和网关配置，停用隔离测试策略和网关，再预检部署。</li><li>在站点网关更新保护流和新 PSK 后，分别验证允许与拒绝的访问、旧 VPN 回程及扩展网业务流量。</li></ol>',
          )
        : '')
    );
  }
  let readNo = 0;
  async function mount() {
    const n = ++readNo;
    const root = $('ov-main');
    if (!root) return;
    try {
      const v = await request('gateway/ovStatus', 'POST', {});
      if (v.available && !v.config) {
        const live = await request('gateway/inspect', 'POST', {});
        v.defaults = (live.active || live.paused)?.values;
      }
      if (v.available && v.config && v.bound) {
        try {
          const { active } = await request('gateway/inspect', 'POST', {});
          if (
            active?.values?.mode === 'parallel' &&
            active.values.pool === v.config.pool &&
            active.access &&
            !active.permissionsPending &&
            !active.studioPending
          )
            v.policy = active;
        } catch (e) {
          if (!loaded) throw e;
        }
      }
      if (root !== $('ov-main') || n !== readNo) return;
      info = v;
      root.innerHTML = content(v);
      bindFilter(root);
    } catch (e) {
      if (!loaded) failure(e);
      else if (root === $('ov-main') && n === readNo)
        root.innerHTML = note(e.message) + actions(button('reload', '重新读取', 'refresh'));
    }
  }
  async function run(op, id) {
    if (!info || !snapshot?.managed || view !== 'openvpn') return;
    const v = info;
    if (op === 'copy') {
      try {
        await navigator.clipboard.writeText(v.compose);
        toast('已复制独立编排。');
      } catch {
        toast('复制失败，可下载 YAML。');
      }
      return;
    }
    if (op === 'file') return save('relay-openvpn.yml', v.compose);
    if (op === 'plan') {
      if (!confirm('载入新地址池并编辑并行规划？已保存的草案和现有连接不会更改。')) return;
      const gw = await request('gateway/inspect', 'POST', {});
      const live = gw.active || gw.paused;
      const c = v.config;
      values = {
        ...(live?.values || values),
        pool: c.pool,
        office: c.office,
        studio: c.studio,
        mode: 'parallel',
        homeMode: 'nat',
        owner: 'legacy',
        acl: false,
        isolation: false,
      };
      GatewayUI.load({
        ...v.source,
        rules: live?.values?.mode === 'parallel' ? structuredClone(live.access.rules) : [],
      });
      tab = 0;
      location.hash = 'plan';
      return;
    }
    if (op === 'rights') {
      const gw = await request('gateway/inspect', 'POST', {});
      if (view === 'openvpn' && info === v) return GatewayUI.permissionDialog(gw, id);
      return;
    }
    const home = op === 'home';
    if (home) op = 'add';

    const member = v.members.find((m) => m.id === id);
    if (op === 'more' && member && !member.revoked) {
      return draw(
        '设备操作',
        kv([
          ['设备', member.name],
          ['固定 IP', member.ip],
          ['证书到期', when(member.created / 1000 + 365 * 86400)],
        ]) +
          '<div class="member-tools">' +
          ['profile', ...(member.online ? ['kick'] : []), 'revoke']
            .map(
              (k) =>
                '<div>' +
                button('ov:' + k + ':' + h(id), labels[k]) +
                '<small>' +
                h(tips[k]) +
                '</small></div>',
            )
            .join('') +
          '</div>',
      );
    }
    if (!Object.hasOwn(labels, op)) return;
    const initial = v.defaults || values;
    const c = v.config || {
      endpoint: initial.host.endsWith('.example.com') ? '' : initial.host,
      port: 1194,
      pool: '10.64.0.0/24',
      oldPool: '',
      office: initial.office,
      studio: initial.studio,
      dns: '',
    };
    const fields =
      op === 'configure'
        ? [
            ['endpoint', 'OpenVPN 公网域名或 IPv4'],
            ['port', 'UDP 端口'],
            ['pool', '新地址池'],
            ['oldPool', '旧服务器实际地址池'],
            ['office', '主网'],
            ['studio', '扩展网直连网段'],
            ['dns', 'DNS 地址（选填）'],
          ]
            .map(([k, l]) => field(k, l, c[k]))
            .join('')
        : op === 'add'
          ? field('name', '设备名称', home ? 'shared-gateway' : '') + field('ip', '固定 IP（选填）')
          : '';
    draw(
      home ? '添加共享网关' : labels[op],
      note(
        home
          ? '签发独立的路由器证书，默认没有访问权限。请先核对网关是否支持 tls-crypt 和隧道源地址转换。远端共用此拨号的设备将共享这份权限，请隔离访客。'
          : tips[op],
      ) +
        (member
          ? kv([
              ['成员', member.name],
              ['固定 IP', member.ip],
            ])
          : '') +
        '<form class="grid fields" id="ov-confirm">' +
        fields +
        '<label class="full">管理员密码<input type="password" name="password" autocomplete="current-password" required></label><div role="alert" class="full" id="ov-feedback"></div><button type="submit" class="btn primary full">' +
        labels[op] +
        '</button></form>',
    );
    const form = $('ov-confirm');
    form.onsubmit = async (e) => {
      e.preventDefault();
      const submit = form.querySelector('button');
      submit.disabled = true;
      const { password, ...data } = Object.fromEntries(new FormData(form));
      if (op === 'configure') data.port = Number(data.port);
      if (id) data.id = id;
      form.elements.password.value = '';
      try {
        const result = await request('gateway/ovAction', 'POST', {
          op,
          data,
          revision: v.revision,
          password,
        });
        if (!drawers.open || form !== $('ov-confirm')) return;
        if (op === 'profile') save('Relay-' + result.id + '.ovpn', result.profile);
        drawers.close();
        toast(labels[op] + '完成');
        await mount();
      } catch (err) {
        if (!loaded) failure(err);
        else if (form === $('ov-confirm')) $('ov-feedback').textContent = err.message;
      } finally {
        submit.disabled = false;
      }
    };
  }
  return { mount, run };
})();
