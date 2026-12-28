'use strict';
// Live console only. The demo and standalone observer never get a control channel.
const GatewayUI = (() => {
  let info = null,
    working = false,
    epoch = 0,
    secretTimer;
  let acl = null,
    options = { interfaces: [], files: [] };
  const fresh = () => ({ interface: '', statusFile: '', rules: [] });
  const send = (action, body = {}) => request('gateway/' + action, 'POST', body);
  const op = (key, title, glyph = '', primary = false) =>
    button('gw:' + key, title, glyph, 'btn' + (primary ? ' primary' : ''));
  const go = (url, title) => '<a class="btn" href="#' + url + '">' + title + '</a>';
  const strip = (html) => '<div class="gw-actions">' + html + '</div>';
  const panel = (title, body, extra) => box(title, '<div class="pad">' + body + '</div>', extra);
  const note = (msg) => '<div class="notice">' + h(msg) + '</div>';
  const error = (msg) => '<div role="alert" class="notice warn">' + h(msg) + '</div>';
  const labels = {
    permissions: '调整设备权限',
    studio: '调整扩展网远程访问',
    restart: '重启网关服务',
    up: '部署网关',
    down: '停用并保留配置',
    resume: '恢复原配置',
    forget: '删除暂停配置',
    psk: '查看预共享密钥',
    rekey: '更新会话密钥',
    rotate: '更换 PSK',
    repair: '恢复服务状态',
  };
  const warnings = {
    restart:
      '将重启专用服务器的 strongSwan 和状态采集服务。所有 IPsec 连接会中断，需要等分支重新协商。面板保持在线。',
    down: '将终止当前 IPsec 连接并撤下本实例规则。原配置和 PSK 会保留在服务器，供重新启用。',
    resume: '将重新检查网络并加载原配置，站点网关可继续使用原 PSK。',
    forget: '将永久删除暂停的配置及其 PSK，此操作无法撤销。',
    repair: '将尝试恢复服务重启前的配置，或完成上次中断的清理。',
    psk: '仅在当前页面显示 30 秒。请在受信设备上查看，勿截图或转发。',
    rekey: '发起子隧道换钥，不改变 PSK。完成后请对比子隧道编号并再次验证流量。',
    rotate:
      '将中断当前隧道并生成新 PSK。请确保能通过其他路径登录站点网关。成功后需在站点网关同步新密钥。',
  };
  const ruleRow = (r, i, studioMembers = null) => {
    const parallel = studioMembers !== null || values.mode === 'parallel';
    const members = studioMembers || options.members || [];
    const text = (key, label, value, type = 'text') =>
      '<label>' +
      label +
      '<input data-n="' +
      i +
      '" data-k="' +
      key +
      '" type="' +
      type +
      '" value="' +
      h(value) +
      '" autocomplete="off"></label>';
    return (
      '<div class="gw-rule">' +
      (parallel
        ? '<label>成员<select data-n="' +
          i +
          '" data-k="from"><option value="">请选择成员</option>' +
          [...new Set([...members.map((m) => m.ip), r.from].filter(Boolean))]
            .map(
              (ip) =>
                '<option value="' +
                h(ip) +
                '" ' +
                (ip === r.from ? 'selected' : '') +
                '>' +
                h(members.find((m) => m.ip === ip)?.name || '待核实') +
                ' · ' +
                h(ip) +
                '</option>',
            )
            .join('') +
          '</select></label>'
        : text('from', '来源 IP', r.from)) +
      text(
        'to',
        studioMembers ? '设备 IP 或扩展网段' : parallel ? '设备 IP 或主网段' : '主网设备 IP',
        r.to,
      ) +
      '<label>协议<select data-n="' +
      i +
      '" data-k="protocol">' +
      (parallel ? ['tcp', 'udp', 'icmp', 'all'] : ['tcp', 'udp', 'icmp'])
        .map(
          (v) =>
            '<option value="' +
            v +
            '" ' +
            (v === r.protocol ? 'selected' : '') +
            '>' +
            v.toUpperCase() +
            '</option>',
        )
        .join('') +
      '</select></label>' +
      (r.protocol === 'all'
        ? '<small>全部端口</small>'
        : r.protocol === 'icmp'
          ? '<small>回显</small>'
          : text('port', '端口', r.port ?? '', 'number')) +
      ib('gw:remove-' + i, '删除授权', 'close') +
      '</div>'
    );
  };
  function drawAccess() {
    const root = $('gw-acl');
    if (!root) return;
    const field = (k, title, opts) =>
      '<label class="full">' +
      title +
      '<select data-k="' +
      k +
      '"><option value="">请选择</option>' +
      [...new Set([...opts, acl[k]].filter(Boolean))]
        .map(
          (v) =>
            '<option ' +
            (v === acl[k] ? 'selected' : '') +
            ' value="' +
            h(v) +
            '">' +
            h(v) +
            (opts.includes(v) ? '' : '（待核实）') +
            '</option>',
        )
        .join('') +
      '</select></label>';
    root.innerHTML =
      '<div class="spread"><h3>远程访问授权</h3>' +
      op('sources', '刷新来源', 'refresh') +
      '</div>' +
      (values.mode === 'parallel'
        ? '<p>新服务 · tun66。目标可填单台设备，或填 ' +
          h(values.office) +
          ' 授权整段。ALL 允许全部协议，旧旁路由始终排除。未授权流量默认拒绝。</p><small id="gw-source-note">' +
          h(options.ovNote || '正在获取成员…') +
          '</small>'
        : '<p>仅允许指定来源访问单台主网设备。未匹配的转发将被拒绝。</p>' +
          '<div class="grid fields">' +
          field('interface', 'OpenVPN 接口', options.interfaces) +
          field('statusFile', '已检测的状态文件', options.files) +
          '</div>' +
          '<small id="gw-source-note">' +
          (!options.interfaces.length || !options.files.length
            ? '等待同机 OpenVPN 接口和有效的状态文件。'
            : '已发现可用来源。') +
          '</small>') +
      acl.rules.map(ruleRow).join('') +
      strip(op('add', '增加授权', 'plus'));
    root.oninput = (e) => {
      const a = e.target;
      if (!a.dataset.k) return;
      const k = a.dataset.k;
      if (a.dataset.n === undefined) acl[k] = a.value;
      else {
        const r = acl.rules[Number(a.dataset.n)];
        r[k] = k === 'port' ? (a.value ? Number(a.value) : null) : a.value;
        if (k === 'protocol') {
          r.port = null;
          drawAccess();
        }
      }
      invalidate();
    };
  }
  function invalidate() {
    values.acl = false;
    values.owner = 'legacy';
    $('params')
      ?.querySelectorAll('[type=checkbox]')
      .forEach((x) => (x.checked = false));
    checkNo++;
    $('checks')?.replaceChildren();
    preview();
  }
  async function discover() {
    const root = $('gw-acl');
    if (!root) return;
    try {
      if (values.mode === 'parallel') {
        const ov = await send('ovStatus');
        if (root !== $('gw-acl')) return;
        options = {
          interfaces: [],
          files: [],
          members: (ov.members || []).filter((m) => !m.revoked),
          ovNote: ov.running
            ? '已读取内置 OpenVPN，实际地址池 ' + ov.config.pool
            : '请先启动内置 OpenVPN。',
        };
        Object.assign(acl, ov.source);
        drawAccess();
        return;
      }
      const result = await send('sources');
      if (root !== $('gw-acl')) return;
      options = result;
      drawAccess();
    } catch (e) {
      if (!loaded) failure(e);
      else if ($('gw-source-note')) $('gw-source-note').textContent = e.message;
    }
  }
  function bindPlanAccess() {
    if (values.mode === 'pilot') return;
    acl ??= fresh();
    $('params').insertAdjacentHTML('afterend', '<div class="fields" id="gw-acl"></div>');
    drawAccess();
    discover();
  }
  function clearSecret() {
    clearTimeout(secretTimer);
    if ($('visible-key')) $('visible-key').textContent = '';
    if ($('admin-proof')) $('admin-proof').value = '';
  }
  drawers.addEventListener('close', clearSecret);
  window.addEventListener('pagehide', clearSecret);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && $('visible-key')) {
      clearSecret();
      drawers.close();
    }
  });
  function summary(config, compact = false) {
    const fold = compact && config.access?.rules.length > 3;
    const v = config.values;
    return (
      kv([
        [
          '接入模式',
          v.mode === 'pilot' ? '隔离测试' : v.mode === 'parallel' ? '并行接入' : '正式切换',
        ],
        ['云端对端', v.host],
        ['网关出口', 'WAN1 · IKEv2'],
        ['主网', v.mode === 'pilot' ? v.pilotHost + '/32' : v.office],
        [
          '云端侧',
          v.mode === 'pilot'
            ? v.probe + '/32'
            : [v.pool, ...(v.homeMode === 'routed' ? [v.home] : [])].join('，'),
        ],
        ['扩展网直连', v.studio + ' · WAN2'],
      ]) +
      (config.access
        ? kv([
            ['来源接口', config.access.interface],
            ...(!fold ? [['访问授权', config.access.rules.length + ' 条']] : []),
          ]) +
          (fold
            ? '<details class="grant-list"><summary>查看 ' +
              config.access.rules.length +
              ' 条授权</summary>'
            : '') +
          table(
            ['来源', '目标', '服务'],
            config.access.rules.map((r) => [
              h(r.from),
              h(r.to),
              h(r.protocol.toUpperCase() + (r.port ? ' / ' + r.port : '')),
            ]),
          ) +
          (fold ? '</details>' : '')
        : '')
    );
  }
  function coverageText(segment) {
    if (!segment?.installed) return '等待保护流';
    if (segment.shared) return '已协商 · 共用计数，需实测';
    return segment.traffic ? '已协商 · 有双向流量' : '已协商 · 待验证回包';
  }

  async function compareStudio(data) {
    const read = async () => {
      const { target, health: g } = await send('inspect');
      if (target !== data.target || !g.loaded || !g.network || !g.children?.length)
        throw Error('网关状态已变或未建立保护流，请刷新后重测。');
      const children = [...g.children].sort((a, b) => String(a.id).localeCompare(String(b.id)));
      return { at: Date.now(), children };
    };
    draw('本地路径对照', note('正在读取云端子隧道…'));
    const mount = drawers.querySelector('.drawbody');
    const before = await read();
    if (!drawers.open || mount !== drawers.querySelector('.drawbody')) return;
    const router = data.active.studio?.router || '扩展网关的 LAN 地址';
    mount.innerHTML =
      note('只读取 IPsec 计数，不发起测速。测试期间请暂停其他远程大流量。') +
      '<h3>1 · 已记录基线 ' +
      stamp(before.at) +
      '</h3>' +
      table(
        ['子隧道', '接收', '发送'],
        before.children.map((c) => [h(c.id), bytes(c.rx), bytes(c.tx)]),
      ) +
      '<h3>2 · 在主网电脑测试</h3><p>断开测试电脑上的 VPN，在 ' +
      h(router) +
      ' 临时启用局域网吞吐测试服务端。用兼容的 iPerf3 客户端反向限速测试 10 秒，同时观察站点网关 WAN2 接收字节数。测试后关闭服务端。</p>' +
      '<p>若使用默认端口，可将下方的地址替换为实际扩展网关 LAN 地址。不要对公网开放测速端口。</p>' +
      '<code>iperf3 -c ' +
      h(data.active.studio?.router || '扩展网关的 LAN 地址') +
      ' -p 5201 -R -b 20M -t 10</code>' +
      '<h3>3 · 比对增量</h3><p>20 Mbps 持续 10 秒约传输 25 MB。WAN2 接收量与实测值接近、云端增量很小，支持本地直连判断。若云端同量级增长，先排查其他成员流量。本次不能替代实际业务验证。</p>' +
      '<button class="btn primary" id="studio-finish">读取结束计数</button><div id="studio-delta" aria-live="polite"></div>';
    const finish = $('studio-finish'),
      result = $('studio-delta');
    finish.onclick = async () => {
      finish.disabled = true;
      try {
        const after = await read();
        if (
          before.children.length !== after.children.length ||
          before.children.some((c, i) => {
            const a = after.children[i];
            return c.id !== a.id || c.rx > a.rx || c.tx > a.tx;
          })
        )
          throw Error('子隧道已换钥或计数重置，请关闭后重新开始。');
        result.innerHTML =
          '<p>采样间隔 ' +
          Math.round((after.at - before.at) / 1000) +
          ' 秒，包含其他成员的 VPN 流量。</p>' +
          table(
            ['子隧道', '接收增量', '发送增量'],
            after.children.map((c, i) => [
              h(c.id),
              bytes(c.rx - before.children[i].rx),
              bytes(c.tx - before.children[i].tx),
            ]),
          );
      } catch (e) {
        result.innerHTML = error(e.message);
      }
    };
  }
  function studioPanel(c, g) {
    if (c.values.mode !== 'parallel') return '';
    const { studio: s, values: v } = c;
    const status = c.studioPending ? '待恢复' : s ? '已开启' : '已关闭';
    return panel(
      '扩展网 · 远程访问',
      (c.studioPending ? error('上次变更尚未完成，请先点击「恢复状态」。') : '') +
        '<div class="studio-pair">' +
        kv([
          ['主网', coverageText(g.coverage?.[0])],
          [v.studio + ' · WAN2', s ? coverageText(g.coverage?.[1]) : '仅本地直连'],
        ]) +
        '</div>' +
        (s
          ? table(
              ['授权成员 IP', '扩展网目标', '服务'],
              s.rules.map((r) => [
                h(r.from),
                h(r.to),
                h(r.protocol.toUpperCase() + (r.port ? ' / ' + r.port : '')),
              ]),
            )
          : '<p>默认关闭。沿用主网的 WAN1 隧道，单独授权远程成员。不会向其他成员推送扩展网路由。</p>') +
        (c.studioPending
          ? ''
          : strip(
              op('studio-compare', '本地路径对照', 'activity') +
                op('studio-config', s ? '编辑授权' : '配置并开启扩展网', 'plan', !s) +
                (s
                  ? op('studio-guide', '网关配置指南', 'copy') + op('studio-off', '关闭扩展网')
                  : ''),
            )),
      badge(!!s && !c.studioPending, status, status),
    );
  }
  function studioGuide(v, s) {
    const dotted = (cidr) => {
      const [address, bits] = cidr.split('/');
      const mask = [0, 8, 16, 24].map((i) => 256 - 2 ** (8 - Math.max(0, Math.min(8, bits - i))));
      return address + '/' + mask.join('.');
    };
    return (
      '<h3>1 · 站点网关只在原 WAN1 策略中追加一条 IP 保护流</h3>' +
      kv([
        ['保留主网', v.office + ' → ' + v.pool],
        ['新增本端', dotted(v.studio)],
        ['新增对端', dotted(v.pool)],
      ]) +
      '<p>保留 PSK 和 WAN2 直连。站点网关保存策略可能重新协商，请避开业务高峰期并从本地操作。</p>' +
      '<h3>2 · 扩展网关回程</h3>' +
      kv([
        ['扩展网关 LAN', s.router],
        ['目的网段', v.pool],
        ['下一跳 · 站点网关 WAN2', s.wan2],
      ]) +
      '<p>保留成员源地址且缺少回程时，才在扩展网关经相应 LAN 添加上面这条静态路由。若已转换为 WAN2 地址，无需重复添加。不改默认路由。</p>' +
      '<h3>3 · 验收与撤回</h3><p>仅让已授权的外网成员重连 VPN。验证目标端口、未授权访问被拒绝、主网设备和本地业务流量。关闭时先在面板关闭扩展网，再移除新增保护流及本次新增的回程。</p>'
    );
  }
  async function studioDialog(data) {
    const v = data.active.values;
    const s = structuredClone(data.active.studio || { wan2: '', router: '', rules: [] });
    draw('扩展网', note('正在读取有效成员…'));
    const mount = drawers.querySelector('.drawbody');
    const ov = await send('ovStatus');
    if (!drawers.open || mount !== drawers.querySelector('.drawbody')) return;
    if (!ov.running || ov.config?.studio !== v.studio)
      throw Error('请核对内置 OpenVPN 和扩展网段。');
    const members = ov.members.filter((m) => !m.revoked);
    const add = () => s.rules.push({ from: '', to: '', protocol: 'tcp', port: 443 });
    if (!s.rules.length) add();
    draw(
      '扩展网 · 单独授权',
      note(
        '保留主网和 PSK。仅为所选成员在下次连接时推送路由。先试一台管理设备，不建议给业务主机推送扩展网路由。',
      ) +
        '<form id="studio-form" class="fields">' +
        '<h3>WAN2 直连 · ' +
        h(v.studio) +
        '</h3>' +
        field('wan2', '站点网关 WAN2 实际 IPv4', s.wan2) +
        field('router', '扩展网关 LAN 地址', s.router) +
        '<p>确认 WAN2 已固定或保留租约。这里的地址只用于校验与生成指南，不会修改路由器。</p>' +
        '<h3>成员与服务</h3><p>目标填写单台设备 IP 或完整网段 ' +
        h(v.studio) +
        '。ALL 允许所有端口。主网授权不会自动继承到这里。</p>' +
        '<div id="studio-rules"></div><button type="button" id="studio-add" class="btn">增加授权</button>' +
        '<label class="tick"><input type="checkbox" required>已核对设备地址、客户端网段冲突与回程方案，当前处于维护窗口</label>' +
        '<div role="alert" id="studio-error"></div><button class="btn primary" type="submit">预览变更</button></form>',
    );
    const form = $('studio-form'),
      root = $('studio-rules');
    const render = () => {
      root.innerHTML = s.rules.map((r, i) => ruleRow(r, i, members)).join('');
      root.querySelectorAll('button').forEach((b, i) => {
        b.type = 'button';
        b.removeAttribute('data-do');
        b.onclick = () => {
          s.rules.splice(i, 1);
          render();
        };
      });
      $('studio-add').disabled = s.rules.length >= 64;
    };
    render();
    $('studio-add').onclick = () => {
      add();
      render();
    };
    root.oninput = (e) => {
      const { n, k } = e.target.dataset;
      if (!k) return;
      const r = s.rules[n];
      r[k] = k === 'port' ? Number(e.target.value) : e.target.value.trim();
      if (k === 'protocol') {
        r.port = ['tcp', 'udp'].includes(r.protocol) ? 443 : null;
        render();
      }
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      s.wan2 = form.elements.wan2.value.trim();
      s.router = form.elements.router.value.trim();
      if (
        !s.rules.length ||
        !s.wan2 ||
        !s.router ||
        s.rules.some((r) => !r.to || !members.some((m) => m.ip === r.from))
      )
        return ($('studio-error').textContent = '请填写两个地址并选择有效成员和目标。');
      requestProof(
        'studio',
        note('申请开启扩展网。不会自动调整两端网关。') +
          table(
            ['成员 IP', '目标', '服务'],
            s.rules.map((r) => [
              h(r.from),
              h(r.to),
              h(r.protocol.toUpperCase() + (r.port ? ' / ' + r.port : '')),
            ]),
          ) +
          studioGuide(v, s),
        { target: data.target, studio: s },
      );
    };
  }

  const areas = ['office', 'studio'];
  const areaTitle = { office: '主网', studio: '扩展网' };
  const scope = (rs, net) =>
    !rs.length
      ? '未授权'
      : rs.some((r) => r.to === net && r.protocol === 'all')
        ? '全网段 · ALL'
        : rs.length + ' 条指定规则';
  function permissionPanel(c) {
    if (c.values.mode !== 'parallel') return '';
    return panel(
      '设备权限',
      c.permissionsPending
        ? error('上次调整未完成。请展开「密钥与服务维护」，点击「恢复状态」。')
        : '<p>新成员默认无权限。共享网关下的设备共用一份授权。</p>' +
            strip(
              op('permissions', '管理设备权限', 'access', true) +
                op('local', '本地单向访问指南', 'copy') +
                op('home', '共享网关接入指南', 'copy'),
            ),
    );
  }
  function showLocal(c) {
    draw(
      '主网与扩展网 · 本地单向访问',
      note('本地通信经站点网关的 WAN2 直连，Relay 看不到本地会话。下列限制需在现场核实。') +
        kv([
          ['允许主动连接', c.values.office + ' → ' + c.values.studio],
          ['仅允许已有会话的回包', '扩展网 → 主网'],
          ['站点网关 WAN2', c.studio?.wan2 || '请核对'],
        ]) +
        '<h3>在站点网关上检查</h3><p>保留 WAN2 NAT 和本地路由。确认 WAN2 入站仅允许已建立连接的回包，阻止从该口向主网新建连接。另查 WAN2 管理入口、端口映射、DMZ 和 UPnP。若界面不能区分连接状态，先不要添加双向或整段拒绝规则。</p>' +
        '<h3>维护窗口内验证</h3><p>先在主网访问扩展网服务并确认回包。再用未连 VPN 的扩展网电脑访问主网已知在线服务，检查站点网关拒绝记录。只看到超时还需排除缺少路由或服务未启动。</p>',
    );
  }
  function showHome(c) {
    const v = c.values;
    draw(
      '共享网关 · 统一拨号',
      note('多个终端共用隧道地址时，授权会覆盖所有经该地址接入的终端，包括访客和智能设备。') +
        kv([
          ['远端 LAN', v.home],
          ['主网', v.office],
          ['扩展网', c.studio ? v.studio : '未开启'],
        ]) +
        '<h3>1 · 新建独立成员</h3><p>在「OpenVPN 服务」点击「添加共享网关」，下载专用配置。请在共享网关中核对证书、tls-crypt 和加密算法兼容性。若固件不支持，请停止配置，保留现有安全设置。</p>' +
        '<h3>2 · 仅转发授权目标</h3><p>使用 TUN 和服务端推送的内网路由。保留远端默认上网线路，确认拨号接口能将终端源地址转换为固定 VPN 地址。访客网络和不可信设备请在共享网关侧隔离。</p>' +
        '<h3>3 · 确认权限</h3><p>在设备权限中选择共享网关，分别设置主网和扩展网。先授权访问一台目标设备，重拨后验证允许与拒绝。不要从远端局域网映射管理端口到公网。</p>',
    );
  }
  async function permissionDialog(data, memberID = null, enrollment = null) {
    if (
      data?.active?.values?.mode !== 'parallel' ||
      data.active.permissionsPending ||
      data.active.studioPending
    )
      throw Error('请先在网关管理中核对并行接入并完成未结束的变更。');
    const c = data.active,
      v = c.values;
    draw('设备权限', note('正在读取成员…'));
    const mount = drawers.querySelector('.drawbody');
    const ov = enrollment?.info || (await send('ovStatus'));
    if (!drawers.open || mount !== drawers.querySelector('.drawbody')) return;
    if (!ov.running || ov.config?.pool !== v.pool) throw Error('请核实内置 OpenVPN 服务和地址池。');
    const grants = (ip, k) =>
      (k === 'office' ? c.access : c.studio)?.rules.filter((r) => r.from === ip) || [];
    const members = ov.members.filter(
      (m) => !m.revoked || areas.some((k) => grants(m.ip, k).length),
    );
    const list = () => {
      draw(
        '设备权限',
        note('只修改选中成员的权限。主网与扩展网分别生效，未授权的访问默认拒绝。') +
          (members.length
            ? table(
                ['成员', '主网', '扩展网', ''],
                members.map((m, i) => [
                  h(m.name) +
                    '<br><small>' +
                    h(m.ip) +
                    ' · ' +
                    (m.revoked ? '已撤销' : m.online ? '在线' : '离线') +
                    '</small>',
                  scope(grants(m.ip, 'office'), v.office),
                  c.studio ? scope(grants(m.ip, 'studio'), v.studio) : '已关闭',
                  '<button class="btn" data-member="' +
                    i +
                    '">' +
                    (m.revoked ? '清理' : '编辑') +
                    '</button>',
                ]),
              )
            : '<p>请先在 OpenVPN 服务中新建成员。</p>'),
      );
      drawers
        .querySelectorAll('[data-member]')
        .forEach((b) => (b.onclick = () => editor(members[+b.dataset.member])));
    };
    const editor = (m, draft) => {
      const changes = {
        ip: m.ip,
        office: structuredClone(draft?.office ?? grants(m.ip, 'office')),
        studio: structuredClone(draft?.studio ?? grants(m.ip, 'studio')),
      };
      draw(
        enrollment ? '分配权限 · 2/3' : '编辑设备权限',
        kv([
          ['成员', m.name],
          ['固定 IP', m.ip],
        ]) +
          note(
            m.revoked
              ? '成员已撤销，仅可清空原权限。'
              : '未授权的访问默认拒绝。主网始终排除旧旁路由 ' + v.legacyHost + '。',
          ) +
          '<form id="rights-form" class="fields">' +
          areas
            .map(
              (k) =>
                '<h3>' +
                areaTitle[k] +
                ' · ' +
                h(v[k]) +
                '</h3>' +
                (k === 'studio' && !c.studio
                  ? '<p>扩展网尚未启用。请先在网关管理开启。</p>'
                  : `<div class="scope" role="radiogroup" aria-label="${areaTitle[k]}访问范围">
                  ${(m.revoked
                    ? [['none', '清空授权']]
                    : [
                        ['none', '禁止访问'],
                        ['specific', '指定设备或服务'],
                        ['all', '全网段'],
                      ]
                  )
                    .map(
                      ([id, title]) =>
                        `<label><input type="radio" name="scope-${k}" value="${id}"><span>${title}</span></label>`,
                    )
                    .join('')}
                  </div><div id="targets-${k}"></div>`),
            )
            .join('') +
          '<div role="alert" id="rights-error"></div><div class="gw-actions"><button type="button" class="btn" id="rights-back">返回列表</button><button type="submit" class="btn primary">预览变更</button></div></form>',
      );
      $('rights-back').onclick = enrollment?.back || list;
      if (enrollment) $('rights-back').textContent = '返回设备信息';
      for (const k of areas) {
        const sel = $('rights-form').elements.namedItem('scope-' + k),
          root = $('targets-' + k);
        if (!sel) continue;
        const rs = changes[k];
        const add = () => rs.push({ from: m.ip, to: '', protocol: 'tcp', port: 443 });
        if (m.revoked) sel.checked = true;
        else
          sel.value = !rs.length
            ? 'none'
            : rs.length === 1 && rs[0].to === v[k] && rs[0].protocol === 'all'
              ? 'all'
              : 'specific';
        const render = () => {
          $('rights-error').textContent = '';
          if (sel.value !== 'specific') {
            root.innerHTML =
              sel.value === 'all'
                ? '<div class="notice warn">允许访问整个网段的所有服务，包括管理入口。</div>'
                : '';
            return;
          }
          if (!rs.length) add();
          root.innerHTML =
            rs.map((r, i) => ruleRow(r, i, [m])).join('') +
            '<button type="button" class="btn add">增加规则</button>';
          root.querySelectorAll('.gw-rule').forEach((row, i) => {
            row.querySelector('label').remove();
            row.querySelector('label').firstChild.textContent = '目标 IP 或 ' + v[k];
            const b = row.querySelector('button');
            b.type = 'button';
            b.removeAttribute('data-do');
            b.onclick = () => {
              rs.splice(i, 1);
              if (!rs.length) sel.value = 'none';
              render();
              (
                root.querySelector('.add') || root.previousElementSibling.querySelector(':checked')
              ).focus();
            };
          });
          const b = root.querySelector('.add');
          b.disabled = rs.length >= 64;
          b.onclick = () => {
            add();
            render();
            root.querySelector('[data-k=to][data-n="' + (rs.length - 1) + '"]').focus();
          };
        };
        root.oninput = (e) => {
          $('rights-error').textContent = '';
          const { n, k: key } = e.target.dataset;
          if (!key) return;
          const r = rs[n];
          r[key] = key === 'port' ? Number(e.target.value) : e.target.value.trim();
          if (key === 'protocol') {
            r.port = ['tcp', 'udp'].includes(r.protocol) ? 443 : null;
            render();
            root.querySelector('[data-k=protocol][data-n="' + n + '"]').focus();
          }
        };
        root.previousElementSibling.onchange = () => {
          if (
            sel.value === 'specific' &&
            rs.length === 1 &&
            rs[0].to === v[k] &&
            rs[0].protocol === 'all'
          )
            rs.splice(0, 1);
          render();
        };
        render();
      }
      $('rights-form').onsubmit = (e) => {
        e.preventDefault();
        const payload = { ip: m.ip },
          rows = [];
        for (const k of areas) {
          const mode = $('rights-form').elements.namedItem('scope-' + k)?.value;
          const rs = (payload[k] =
            mode === 'all'
              ? [{ from: m.ip, to: v[k], protocol: 'all', port: null }]
              : mode === 'specific'
                ? changes[k]
                : []);
          if (
            rs.some(
              (r) =>
                !r.to ||
                (['tcp', 'udp'].includes(r.protocol) &&
                  (!Number.isInteger(r.port) || r.port < 1 || r.port > 65535)),
            )
          )
            return ($('rights-error').textContent = '请核对目标地址和服务端口。');
          const describe = (rules) =>
            rules
              .map((r) =>
                h(
                  r.to +
                    ' · ' +
                    (r.protocol === 'all' ? '全部协议' : r.protocol.toUpperCase()) +
                    (r.port ? ' / ' + r.port : ''),
                ),
              )
              .sort()
              .join('<br>') || '禁止访问';
          const before = describe(grants(m.ip, k)),
            after = describe(rs);
          if (before !== after) rows.push([areaTitle[k], before, after]);
        }
        if (enrollment) return enrollment.review(payload, rows, () => editor(m, payload));
        if (!rows.length)
          return ($('rights-error').textContent = '权限没有变化。请先修改访问范围或规则。');
        requestProof(
          'permissions',
          kv([
            ['成员', m.name],
            ['固定 IP', m.ip],
          ]) +
            table(['区域', '原权限', '新权限'], rows) +
            (areas.some((k) => payload[k].some((r) => r.to === v[k] && r.protocol === 'all'))
              ? '<div class="notice warn">全网段授权包含设备管理入口，请确认访问范围。</div>'
              : '') +
            (areas.some(
              (k) =>
                (k === 'office' || c.studio) &&
                !payload[k].length &&
                !(k === 'office' ? c.access : c.studio).rules.some((r) => r.from !== m.ip),
            )
              ? note(
                  '该区域将没有任何授权。回退至 3.3 前请备份并关闭扩展网，确认主网至少有一条有效授权。',
                )
              : '') +
            note(
              '保存后云端立即执行。扩展网目标变动后请让该成员重连。原有隧道、密钥和本地业务路由保持不变。',
            ),
          { target: data.target, changes: payload },
          () => editor(m, payload),
        );
      };
    };
    if (enrollment) return editor(enrollment.member);
    if (memberID) {
      const member = members.find((m) => m.id === memberID);
      if (!member) throw Error('未找到当前成员，请刷新后重试。');
      editor(member);
    } else list();
  }

  function body(data) {
    const { active, paused, health: g } = data;
    const c = active || paused;
    if (!c)
      return panel(
        '开始站点网关联调',
        '<p>先在接入配置中填写测试电脑和云端探测地址，再预检和部署。两端各使用一个 /32 地址。</p>' +
          strip(
            go('plan', '配置接入') +
              op('doctor', '运行诊断', 'activity') +
              op('restart', '重启网关服务'),
          ),
      );
    const good = g.phase === 'installed' && g.loaded && g.network;
    const state = paused
      ? '已停用'
      : g.state === 'unavailable'
        ? '采集异常'
        : g.state !== 'ready'
          ? '待恢复'
          : good
            ? '隧道已建立'
            : g.phase === 'waiting'
              ? '等待站点网关连接'
              : '待核对';
    const header = panel(
      paused ? '暂停的配置' : '当前配置',
      summary(c, true) +
        strip(
          op('guide', '网关填写指南', 'copy') +
            op('edit', '载入编辑', 'plan') +
            op('backup', '备份配置', 'down'),
        ),
      badge(good, state, state),
    );
    const view = paused
      ? panel(
          '恢复或删除',
          '<p>服务器保留了原密钥。重新启用前会再次检查现有连接和路由。</p>' +
            strip(
              op('resume', labels.resume, 'refresh', true) +
                op('forget', labels.forget) +
                op('restart', '重启网关服务'),
            ),
        )
      : panel(
          '隧道与流量',
          note(g.hint || '请先完成上次操作。') +
            kv([
              ['连接与密钥', g.loaded ? '已加载' : '待检查'],
              ['防火墙与地址', g.network ? '已核对' : '待检查'],
              ['双向加密计数', g.bidirectional ? '有双向流量' : '未确认'],
              ['已建立的 IKE', g.ikeCount ?? '—'],
            ]) +
            strip(
              op('doctor', '诊断', 'activity') +
                (c.values.mode === 'pilot' && good ? op('probe', '验证回包', 'speed', true) : '') +
                (good ? op('rekey', labels.rekey) : ''),
            ) +
            '<details class="maintenance"><summary>密钥与服务维护</summary>' +
            strip(
              (data.target.endsWith(':ready')
                ? op('psk', '查看 PSK', 'access') + op('rotate', labels.rotate)
                : '') +
                op('repair', '恢复状态', 'refresh') +
                op('restart', '重启网关服务') +
                op('down', '停用网关'),
            ) +
            '</details>',
        );
    return (
      (active ? permissionPanel(c) : '') +
      '<div class="config gw-grid">' +
      header +
      view +
      '</div>' +
      (active ? studioPanel(c, g) : '') +
      (g.children?.length
        ? box(
            '子隧道',
            table(
              ['编号', '本端 → 对端', '接收 / 发送', '加密算法', 'UDP 封装'],
              g.children.map((c) => [
                h(c.id),
                h(c.local.join(', ') + ' → ' + c.remote.join(', ')),
                h(bytes(c.rx) + ' / ' + bytes(c.tx)),
                h([c.cipher, c.bits, c.integrity].filter(Boolean).join(' · ')),
                c.encap ? '是' : '否',
              ]),
            ),
          )
        : '')
    );
  }
  async function fetchStatus() {
    const mount = $('gw-detail');
    if (!mount) return;
    const n = ++epoch;
    mount.innerHTML = empty('正在读取网关…');
    info = null;
    try {
      const data = await send('inspect');
      if (mount !== $('gw-detail') || epoch !== n) return;
      info = data;
      mount.innerHTML = body(data);
    } catch (e) {
      if (!loaded) failure(e);
      else mount.innerHTML = error(e.message) + op('retry', '重新读取', 'refresh');
    }
  }
  function requestProof(action, details, sendBody, edit) {
    draw(
      labels[action],
      (details || note(warnings[action])) +
        '<form class="fields" id="gw-confirm">' +
        Maintenance.field(
          action === 'permissions'
            ? Maintenance.scope(sendBody.changes)
            : action === 'rekey'
              ? 'routine'
              : 'password',
        ) +
        '<div role="alert" id="proof-error"></div>' +
        strip(
          (edit
            ? '<button class="btn" type="button" id="edit-again">返回修改</button>'
            : button('close', '取消', '', 'btn gw-cancel').replace(
                '<button',
                '<button type="button"',
              )) +
            '<button class="btn primary" type="submit">确认' +
            labels[action] +
            '</button>',
        ) +
        '</form>',
    );
    if (edit)
      $('edit-again').onclick = () => {
        if (!working) edit();
      };
    else $('admin-proof')?.focus();
    $('gw-confirm').onsubmit = async (e) => {
      e.preventDefault();
      if (working) return toast('正在执行上一项操作，请稍候。');
      working = true;
      const form = e.target,
        submit = form.querySelector('[type=submit]');
      submit.disabled = true;
      submit.textContent = '处理中…';
      const password = Maintenance.take(form);
      try {
        const result = await send(action, { ...sendBody, password });
        if (action === 'psk') {
          if (!drawers.open || form !== $('gw-confirm') || document.hidden) return;
          draw(
            '预共享密钥',
            note('30 秒后自动隐藏。请粘贴到站点网关的预共享密钥字段。') +
              '<pre id="visible-key"></pre>' +
              strip(op('copy', '复制密钥', 'copy')),
          );
          $('visible-key').textContent = result.secret;
          secretTimer = setTimeout(() => {
            if ($('visible-key')) {
              clearSecret();
              drawers.close();
            }
          }, 30000);
          return;
        }
        if (drawers.open && form === $('gw-confirm')) drawers.close();
        const message =
          action === 'restart'
            ? '已请求重启，请稍后刷新并确认重新协商。'
            : action === 'rekey'
              ? '换钥请求已提交。原子隧道编号 ' + result.previous.join('、') + '，请刷新后比对。'
              : action === 'rotate'
                ? '已更换 PSK，请查看并同步至站点网关。'
                : action === 'up'
                  ? result.reuse
                    ? '授权已更新，站点网关原有参数和 PSK 继续有效。'
                    : '已加载配置，请按网关填写指南设置设备。'
                  : labels[action] + '完成。';
        if (action === 'studio' && result.enabled && info?.active)
          draw('扩展网已配置 · 设备操作指南', studioGuide(info.active.values, sendBody.studio));
        toast(
          action === 'studio' && !result.enabled
            ? '扩展网云端权限已关闭。请让相关成员重连。'
            : message,
        );
        if (view === 'gateway') await fetchStatus();
        else if (view === 'openvpn' && action === 'permissions') await OpenVPN.mount();
        else location.hash = 'gateway';
      } catch (err) {
        if (!loaded) failure(err);
        else if ($('proof-error') && form === $('gw-confirm'))
          $('proof-error').textContent = err.message;
        else toast(err.message);
      } finally {
        working = false;
        submit.disabled = false;
        submit.textContent = '确认' + labels[action];
      }
    };
  }
  async function launch() {
    const p = HybridVPN.plan(values);
    if (p.blocks.length) throw Error(p.blocks.join(' '));
    const n = ++checkNo;
    const payload = {
      values: p.input,
      revision: version,
      access: values.mode !== 'pilot' ? structuredClone(acl) : null,
    };
    $('checks').innerHTML = note('正在预检现有连接、路由和防火墙…');
    const before = await send('inspect');
    if (n !== checkNo || view !== 'plan') return;
    if (before.active) {
      $('checks').innerHTML =
        note('已有活动配置。请在维护窗口先停用网关，再部署新配置。') +
        go('gateway', '进入网关管理');
      return;
    }
    const check = await send('check', { ...payload, target: before.target });
    if (n !== checkNo || view !== 'plan') return;
    $('checks').replaceChildren();
    requestProof(
      'up',
      note(
        '预检通过 · strongSwan ' +
          check.version +
          '。确认有效期 5 分钟。部署会加载云端连接和防火墙规则。',
      ) +
        (check.warning ? error(check.warning) : '') +
        (check.reuse
          ? note('正式站点参数未变，保留站点网关策略名称和原 PSK。')
          : before.paused
            ? error('成功部署将替换暂停的配置和原 PSK，需同步更新站点网关。')
            : note('部署后请在站点网关的 Web 页面填写参数。')) +
        summary(payload),
      { ticket: check.ticket },
    );
  }
  async function run(id) {
    if (!snapshot?.managed) return;
    if (id === 'copy') {
      const el = $('visible-key');
      if (!el?.textContent) return;
      try {
        await navigator.clipboard.writeText(el.textContent);
        $('drawer').querySelector('.notice').textContent = '已复制。使用后请清空剪贴板。';
      } catch {
        $('drawer').querySelector('.notice').textContent = '浏览器未允许复制，请手动选取。';
      }
      return;
    }
    if (working) return toast('正在执行上一项操作，请稍候。');
    if (id === 'retry') return fetchStatus();
    if (id === 'sources') return discover();
    if (id === 'add' || id.startsWith('remove-')) {
      if (id === 'add') {
        if (acl.rules.length >= 64) return toast('最多 64 条授权。');
        acl.rules.push({ from: '', to: '', protocol: 'tcp', port: 443 });
      } else acl.rules.splice(Number(id.slice(7)), 1);
      drawAccess();
      invalidate();
      return;
    }
    if (id === 'launch') {
      working = true;
      try {
        await launch();
      } catch (e) {
        if (!loaded) failure(e);
        else if ($('checks')) $('checks').innerHTML = error(e.message);
      } finally {
        working = false;
      }
      return;
    }
    if (!info) return;
    const config = info.active || info.paused;
    if (id === 'local' && info.active) return showLocal(info.active);
    if (id === 'home' && info.active) return showHome(info.active);
    if (id === 'permissions' && info.active) {
      try {
        await permissionDialog(info);
      } catch (e) {
        draw('设备权限', error(e.message));
      }
      return;
    }
    if (id === 'studio-compare' && info.active) {
      try {
        await compareStudio(info);
      } catch (e) {
        draw('本地路径对照', error(e.message));
      }
      return;
    }
    if (id === 'studio-config' && info.active) {
      try {
        await studioDialog(info);
      } catch (e) {
        draw('扩展网', error(e.message));
      }
      return;
    }
    if (id === 'studio-guide' && config?.studio)
      return draw('扩展网 · 设备配置指南', studioGuide(config.values, config.studio));
    if (id === 'studio-off' && config?.studio)
      return requestProof(
        'studio',
        note(
          '仅撤销扩展网的全部授权和路由推送。主网规则和 PSK 保留。请让相关成员重连，并在维护窗口移除站点网关的第二条保护流和本次新增的扩展网关回程。',
        ),
        { target: info.target, studio: null },
      );
    if (id === 'backup' && config) {
      backup(config.values, config.access, config.studio);
      return;
    }
    if (id === 'edit' && config) {
      if (!confirm('用网关配置替换本页尚未保存的输入？已保存的草案不会改变。')) return;
      values = { ...config.values, owner: 'legacy', acl: false, isolation: false };
      acl = structuredClone(config.access);
      tab = 0;
      location.hash = 'plan';
      return;
    }
    if (id === 'guide' && config) {
      draw(
        '网关填写指南',
        note('请在站点网关的 Web 管理页面按顺序填写。WAN2 的本地路径保持本地直连。') +
          config.steps
            .map((step, i) => '<h3>' + (i + 1) + ' · ' + h(step.title) + '</h3>' + kv(step.rows))
            .join('') +
          (info.active && info.target.endsWith(':ready')
            ? strip(op('psk', '查看 PSK', 'access'))
            : ''),
      );
      return;
    }
    if (Object.hasOwn(labels, id)) return requestProof(id, null, { target: info.target });
    if (id !== 'probe' && id !== 'doctor') return;
    working = true;
    draw(id === 'probe' ? '验证回包' : '网关诊断', note('正在读取网关…'));
    const mount = drawers.querySelector('.drawbody');
    try {
      const r = await send(id, id === 'probe' ? { target: info.target } : {});
      if (!drawers.open || mount !== drawers.querySelector('.drawbody')) return;
      if (id === 'probe')
        mount.innerHTML =
          note(
            r.verified
              ? '验证通过，收到回包且同一子隧道双向计数增加。'
              : '尚未通过。请核对测试电脑的防火墙、网关、NAT 豁免及换钥状态。',
          ) +
          kv([
            ['ICMP 回应', r.reply ? '已收到' : '未收到'],
            ['双向计数增加', r.countersAdvanced ? '是' : '否'],
          ]);
      else
        mount.innerHTML =
          note(r.health.hint || '暂无活动隧道。') +
          '<h3>最近 15 分钟</h3>' +
          (r.last15min.length
            ? r.last15min.map((x) => '<p>' + h(x) + '</p>').join('')
            : '<p>没有识别到常见协商错误。仍需检查设备端状态。</p>');
      if (id === 'probe') await fetchStatus();
    } catch (e) {
      if (!loaded) failure(e);
      else mount.innerHTML = error(e.message);
    } finally {
      working = false;
    }
  }
  function backup(input, access, studio) {
    const v = { ...input, owner: 'legacy', isolation: false, acl: false };
    save(
      'relay-plan.json',
      JSON.stringify(
        {
          format: 'relay-web-v1',
          values: v,
          access: access || null,
          ...(studio ? { studio } : {}),
        },
        null,
        2,
      ),
    );
    toast('已导出不含密码和 PSK 的配置，请私下保管。');
  }
  return {
    run,
    backup,
    fetchStatus,
    permissionDialog,
    bindPlanAccess,
    clearSecret,
    reset() {
      acl = null;
      info = null;
      options = { interfaces: [], files: [] };
      clearSecret();
      epoch++;
    },
    access: () => (values.mode !== 'pilot' ? acl : null),
    load: (a) => {
      acl = a || null;
    },
  };
})();
