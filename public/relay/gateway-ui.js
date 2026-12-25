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
    studio: '调整 227 远程访问',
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
    resume: '将重新检查网络并加载原配置，H3C 可继续使用原 PSK。',
    forget: '将永久删除暂停的配置及其 PSK，此操作无法撤销。',
    repair: '将尝试恢复服务重启前的配置，或完成上次中断的清理。',
    psk: '仅在当前页面显示 30 秒。请在受信设备上查看，勿截图或转发。',
    rekey: '发起子隧道换钥，不改变 PSK。完成后请对比子隧道编号并再次验证流量。',
    rotate: '将中断当前隧道并生成新 PSK。请确保能通过其他路径登录 H3C。成功后需在 H3C 同步新密钥。',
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
        studioMembers ? '设备 IP 或演播室网段' : parallel ? '设备 IP 或办公网段' : '办公设备 IP',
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
        : '<p>仅允许指定来源访问单台办公设备。未匹配的转发将被拒绝。</p>' +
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
  function summary(config) {
    const v = config.values;
    return (
      kv([
        [
          '接入模式',
          v.mode === 'pilot' ? '隔离测试' : v.mode === 'parallel' ? '并行接入' : '正式切换',
        ],
        ['云端对端', v.host],
        ['网关出口', 'WAN1 · IKEv2'],
        ['办公侧', v.mode === 'pilot' ? v.pilotHost + '/32' : v.office],
        [
          '云端侧',
          v.mode === 'pilot'
            ? v.probe + '/32'
            : [v.pool, ...(v.homeMode === 'routed' ? [v.home] : [])].join('，'),
        ],
        ['演播室直连', v.studio + ' · WAN2'],
      ]) +
      (config.access
        ? kv([
            ['来源接口', config.access.interface],
            ['访问授权', config.access.rules.length + ' 条'],
          ]) +
          table(
            ['来源', '目标', '服务'],
            config.access.rules.map((r) => [
              h(r.from),
              h(r.to),
              h(r.protocol.toUpperCase() + (r.port ? ' / ' + r.port : '')),
            ]),
          )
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
    const router = data.active.studio?.router || '227 爱快的 LAN 地址';
    mount.innerHTML =
      note('只读取 IPsec 计数，不发起测速。测试期间请暂停其他远程大流量。') +
      '<h3>1 · 已记录基线 ' +
      stamp(before.at) +
      '</h3>' +
      table(
        ['子隧道', '接收', '发送'],
        before.children.map((c) => [h(c.id), bytes(c.rx), bytes(c.tx)]),
      ) +
      '<h3>2 · 在 211 电脑测试</h3><p>断开测试电脑上的 VPN，在 ' +
      h(router) +
      ' 临时启用局域网吞吐测试服务端。用兼容的 iPerf3 客户端反向限速测试 10 秒，同时观察 H3C WAN2 接收流量。测试后关闭服务端。</p>' +
      '<p>若使用默认端口，可将下方的地址替换为实际爱快 LAN 地址。不要对公网开放测速端口。</p>' +
      '<code>iperf3 -c ' +
      h(data.active.studio?.router || '爱快LAN地址') +
      ' -p 5201 -R -b 20M -t 10</code>' +
      '<h3>3 · 比对增量</h3><p>20 Mbps 持续 10 秒约传输 25 MB。WAN2 接收量与实测值接近、云端增量很小，支持本地直连判断。若云端同量级增长，先排查其他成员流量。本次不能替代 LinkPi 实测。</p>' +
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
      '227 演播室 · 远程访问',
      (c.studioPending ? error('上次变更尚未完成，请先点击「恢复状态」。') : '') +
        '<div class="studio-pair">' +
        kv([
          ['211 办公网', coverageText(g.coverage?.[0])],
          [v.studio + ' · WAN2', s ? coverageText(g.coverage?.[1]) : '仅本地直连'],
        ]) +
        '</div>' +
        (s
          ? table(
              ['授权成员 IP', '演播室目标', '服务'],
              s.rules.map((r) => [
                h(r.from),
                h(r.to),
                h(r.protocol.toUpperCase() + (r.port ? ' / ' + r.port : '')),
              ]),
            )
          : '<p>默认关闭。沿用 211 的 WAN1 隧道，单独授权远程成员。不会向其他成员推送演播室路由。</p>') +
        (c.studioPending
          ? ''
          : strip(
              op('studio-compare', '本地路径对照', 'activity') +
                op('studio-config', s ? '编辑授权' : '配置并开启 227', 'plan', true) +
                (s
                  ? op('studio-guide', 'H3C 与爱快指南', 'copy') + op('studio-off', '关闭 227')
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
      '<h3>1 · H3C 只在原 WAN1 策略中追加一条 IP 保护流</h3>' +
      kv([
        ['保留 211', v.office + ' → ' + v.pool],
        ['新增本端', dotted(v.studio)],
        ['新增对端', dotted(v.pool)],
      ]) +
      '<p>保留 PSK 和 WAN2 直连。H3C 保存策略可能重新协商，请避开直播并从本地操作。</p>' +
      '<h3>2 · 227 爱快回程</h3>' +
      kv([
        ['爱快 LAN', s.router],
        ['目的网段', v.pool],
        ['下一跳 · H3C WAN2', s.wan2],
      ]) +
      '<p>保留成员源地址且缺少回程时，才在爱快经相应 LAN 添加上面这条静态路由。若已转换为 WAN2 地址，无需重复添加。不改默认路由。</p>' +
      '<h3>3 · 验收与撤回</h3><p>仅让已授权的外网成员重连 VPN。验证目标端口、未授权访问被拒绝、211 设备和本地 SRT 收流。关闭时先在面板关闭 227，再移除新增保护流及本次新增的回程。</p>'
    );
  }
  async function studioDialog(data) {
    const v = data.active.values;
    const s = structuredClone(data.active.studio || { wan2: '', router: '', rules: [] });
    draw('227 演播室', note('正在读取有效成员…'));
    const mount = drawers.querySelector('.drawbody');
    const ov = await send('ovStatus');
    if (!drawers.open || mount !== drawers.querySelector('.drawbody')) return;
    if (!ov.running || ov.config?.studio !== v.studio)
      throw Error('请核对内置 OpenVPN 和演播室网段。');
    const members = ov.members.filter((m) => !m.revoked);
    const add = () => s.rules.push({ from: '', to: '', protocol: 'tcp', port: 443 });
    if (!s.rules.length) add();
    draw(
      '227 演播室 · 单独授权',
      note(
        '保留 211 和 PSK。仅为所选成员在下次连接时推送路由。先试一台管理设备，不建议给导播机推送 227 路由。',
      ) +
        '<form id="studio-form" class="fields">' +
        '<h3>WAN2 直连 · ' +
        h(v.studio) +
        '</h3>' +
        field('wan2', 'H3C WAN2 实际 IPv4', s.wan2) +
        field('router', '227 爱快 LAN 地址', s.router) +
        '<p>确认 WAN2 已固定或保留租约。这里的地址只用于校验与生成指南，不会修改路由器。</p>' +
        '<h3>成员与服务</h3><p>目标填写单台设备 IP 或完整网段 ' +
        h(v.studio) +
        '。ALL 允许所有端口。办公网授权不会自动继承到这里。</p>' +
        '<div id="studio-rules"></div><button type="button" id="studio-add" class="btn">增加授权</button>' +
        '<label class="tick"><input type="checkbox" required>已核对设备地址、客户端网段冲突与回程方案，当前不在直播中</label>' +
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
        note('申请开启 227。不会自动调整 H3C 与爱快。') +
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

  function body(data) {
    const { active, paused, health: g } = data;
    const c = active || paused;
    if (!c)
      return panel(
        '开始 H3C 联调',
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
              ? '等待 H3C 连接'
              : '待核对';
    const header = panel(
      paused ? '暂停的配置' : '当前配置',
      summary(c) +
        strip(
          op('guide', 'H3C 填写指南', 'copy', true) +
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
            '<h3>配置维护</h3>' +
            strip(
              (data.target.endsWith(':ready')
                ? op('psk', '查看 PSK', 'access') + op('rotate', labels.rotate)
                : '') +
                op('repair', '恢复状态', 'refresh') +
                op('restart', '重启网关服务') +
                op('down', '停用网关'),
            ),
        );
    return (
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
  function requestProof(action, details, sendBody) {
    draw(
      labels[action],
      (details || note(warnings[action])) +
        '<form class="fields" id="gw-confirm"><label>管理员密码<input id="admin-proof" autocomplete="current-password" required type="password" maxlength="1024"></label>' +
        '<div role="alert" id="proof-error"></div>' +
        strip(
          button('close', '取消', '', 'btn gw-cancel').replace('<button', '<button type="button"') +
            '<button class="btn primary" type="submit">确认' +
            labels[action] +
            '</button>',
        ) +
        '</form>',
    );
    $('admin-proof').focus();
    $('gw-confirm').onsubmit = async (e) => {
      e.preventDefault();
      if (working) return toast('正在执行上一项操作，请稍候。');
      working = true;
      const form = e.target,
        submit = form.querySelector('[type=submit]');
      submit.disabled = true;
      submit.textContent = '处理中…';
      const password = $('admin-proof').value;
      $('admin-proof').value = '';
      try {
        const result = await send(action, { ...sendBody, password });
        if (action === 'psk') {
          if (!drawers.open || form !== $('gw-confirm') || document.hidden) return;
          draw(
            '预共享密钥',
            note('30 秒后自动隐藏。请粘贴到 H3C 的预共享密钥字段。') +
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
                ? '已更换 PSK，请查看并同步至 H3C。'
                : action === 'up'
                  ? result.reuse
                    ? '授权已更新，H3C 原有参数和 PSK 继续有效。'
                    : '已加载配置，请按 H3C 填写指南设置设备。'
                  : labels[action] + '完成。';
        if (action === 'studio' && result.enabled && info?.active)
          draw('227 已配置 · 设备操作指南', studioGuide(info.active.values, sendBody.studio));
        toast(
          action === 'studio' && !result.enabled
            ? '227 云端权限已关闭。请让相关成员重连。'
            : message,
        );
        if (view === 'gateway') await fetchStatus();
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
          ? note('正式站点参数未变，保留 H3C 策略名称和原 PSK。')
          : before.paused
            ? error('成功部署将替换暂停的配置和原 PSK，需同步更新 H3C。')
            : note('部署后请在 H3C 的 Web 页面填写参数。')) +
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
        draw('227 演播室', error(e.message));
      }
      return;
    }
    if (id === 'studio-guide' && config?.studio)
      return draw('227 · 设备配置指南', studioGuide(config.values, config.studio));
    if (id === 'studio-off' && config?.studio)
      return requestProof(
        'studio',
        note(
          '仅撤销 227 的全部授权和路由推送。211 规则和 PSK 保留。请让相关成员重连，并在维护窗口移除 H3C 的第二条保护流和本次新增的爱快回程。',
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
        'H3C 填写指南',
        note('ER3208G3-X · 请在 H3C 的 Web 管理页面按顺序填写。WAN2 的直播路径保持本地直连。') +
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
