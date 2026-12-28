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
    kick: '断开会话',
    profile: '下载配置',
    revoke: '撤销证书',
  };
  const tips = {
    configure:
      '请按原服务器实测值填写旧池。默认推送主网路由，不接管默认上网。扩展网路由在网关管理单独授权。',
    start: '请在云安全组放行新 UDP 端口。启动后先用一台设备测试，不要同时连接新旧 VPN。',
    stop: '新成员都会断开。旧服务器、原网关及证书保留。',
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
          const { active, target } = await request('gateway/inspect', 'POST', {});
          v.target = target;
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
  function addFlow(v, home) {
    if (v.nextIP === null) return draw('无法添加设备', note('地址池没有可分配的地址。已撤销的设备地址不会重复使用。'));
    const title = home ? '添加共享网关' : '添加设备';
    const member = { name: home ? 'shared-gateway' : '', ip: v.nextIP || '' };
    const start = () => {
      draw(
        title + (v.policy ? ' · 1/3' : ' · 1/2'),
        (home
          ? note(
              '请核对路由器支持 tls-crypt 和隧道源地址转换。共用此连接的设备共享权限，请隔离访客。',
            )
          : '') +
          '<form class="fields" id="new-device">' +
          field('name', '设备名称', member.name) +
          field('ip', '固定 IP', member.ip) +
          '<div role="alert"></div><button class="btn primary">' +
          (v.policy ? '分配权限' : '核对设备') +
          '</button></form>',
      );
      const form = $('new-device');
      const name = form.elements.namedItem('name'),
        ip = form.elements.ip;
      name.maxLength = 32;
      name.required = ip.required = true;
      name.focus();
      form.onsubmit = async (e) => {
        e.preventDefault();
        member.name = name.value.trim();
        member.ip = ip.value.trim();
        if (
          !/^[\p{L}\p{N}_. -]{1,32}$/u.test(member.name) ||
          v.members.some((m) => !m.revoked && m.name === member.name)
        )
          return (form.querySelector('[role=alert]').textContent =
            '请使用未占用的名称，可含文字、数字、空格、点、短横线和下划线。');
        if (
          v.members.some((m) => m.ip === member.ip) ||
          [v.policy?.access, v.policy?.studio].some((a) =>
            a?.rules.some((r) => r.from === member.ip),
          )
        )
          return (form.querySelector('[role=alert]').textContent =
            '该地址已有签发记录或授权，请更换地址。');
        if (!v.policy) return review(null, [], start);
        try {
          await GatewayUI.permissionDialog({ active: v.policy, target: v.target }, null, {
            info: v,
            member,
            back: start,
            review,
          });
        } catch (err) {
          draw(title, note(err.message));
        }
      };
    };
    function review(changes, rows, back) {
      const level = changes ? Maintenance.scope(changes) : 'routine';
      const rights = rows.length
        ? table(
            ['区域', '访问范围'],
            rows.map(([k, , r]) => [k, r]),
          )
        : note('仅签发连接配置，未授权访问内网。');
      draw(
        v.policy ? '确认签发 · 3/3' : '确认签发 · 2/2',
        kv([
          ['设备', member.name],
          ['固定 IP', member.ip],
          ['有效期', '一年'],
        ]) +
          rights +
          (level === 'password' ? note('全网段授权可能包含设备管理入口，请核对访问范围。') : '') +
          '<form class="fields" id="issue">' +
          Maintenance.field(level) +
          '<div role="alert"></div>' +
          actions(
            '<button type="button" class="btn">返回修改</button>',
            '<button class="btn primary" type="submit">确认签发</button>',
          ) +
          '</form>',
      );
      const form = $('issue');
      form.querySelector('button').onclick = back;
      form.onsubmit = async (e) => {
        e.preventDefault();
        if (form.ariaBusy === 'true') return;
        form.ariaBusy = 'true';
        const busy = (x) => form.querySelectorAll('button').forEach((b) => (b.disabled = x));
        busy(true);
        try {
          const r = await request('gateway/ovAction', 'POST', {
            op: 'add',
            revision: v.revision,
            data: member,
            ...(rows.length ? { grant: { target: v.target, changes } } : {}),
            password: Maintenance.take(form),
          });
          void mount();
          if (!drawers.open || form !== $('issue')) return;
          draw(
            r.grantError ? '权限待核对' : '设备已签发',
            kv([
              ['设备', member.name],
              ['固定 IP', member.ip],
            ]) +
              (r.grantError
                ? note(r.grantError)
                : rights +
                  note(tips.profile) +
                  '<button id="issued-download" class="btn primary">下载配置</button><p role="alert" id="download-error"></p>'),
          );
          if (!r.grantError) {
            const b = $('issued-download');
            b.onclick = async () => {
              if (!Maintenance.first(r.created.id)) return profileDialog(r);
              b.disabled = true;
              try {
                const file = await request('gateway/ovAction', 'POST', {
                  op: 'profile',
                  revision: r.revision,
                  data: { id: r.created.id },
                });
                if (drawers.open && b === $('issued-download')) {
                  save('Relay-' + file.id + '.ovpn', file.profile);
                  drawers.close();
                  toast('已发起配置下载。');
                }
              } catch (err) {
                if (!loaded) failure(err);
                else if (b === $('issued-download')) {
                  $('download-error').textContent = err.message;
                  b.disabled = false;
                  b.onclick = () => profileDialog(r);
                }
              }
            };
          }
        } catch (err) {
          if (!loaded) failure(err);
          else if (form === $('issue')) {
            form.querySelector('[role=alert]').textContent = err.message;
            busy(false);
            form.ariaBusy = 'false';
          }
        }
      };
    }
    function profileDialog(r) {
      return run('profile', r.created.id, { ...v, revision: r.revision, members: r.members });
    }
    start();
  }
  async function run(op, id, context) {
    if (!info || !snapshot?.managed || view !== 'openvpn') return;
    const v = context || info;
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
    if (op === 'home' || op === 'add') return addFlow(v, op === 'home');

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
        : '';
    const level =
      op === 'kick'
        ? 'session'
        : op === 'configure'
          ? 'routine'
          : op === 'profile' && Maintenance.first(id)
            ? 'first'
            : 'password';
    draw(
      labels[op],
      note(tips[op]) +
        (member
          ? kv([
              ['成员', member.name],
              ['固定 IP', member.ip],
            ])
          : '') +
        '<form class="grid fields" id="ov-confirm">' +
        fields +
        '' +
        Maintenance.field(level) +
        '<div role="alert" class="full" id="ov-feedback"></div><button type="submit" class="btn primary full">' +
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
      Maintenance.take(form);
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
