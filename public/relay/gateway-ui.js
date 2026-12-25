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
  const ruleRow = (r, i) => {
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
      (values.mode === 'parallel'
        ? '<label>成员<select data-n="' +
          i +
          '" data-k="from"><option value="">请选择成员</option>' +
          [...new Set([...(options.members || []).map((m) => m.ip), r.from].filter(Boolean))]
            .map(
              (ip) =>
                '<option value="' +
                h(ip) +
                '" ' +
                (ip === r.from ? 'selected' : '') +
                '>' +
                h(options.members?.find((m) => m.ip === ip)?.name || '待核实') +
                ' · ' +
                h(ip) +
                '</option>',
            )
            .join('') +
          '</select></label>'
        : text('from', '来源 IP', r.from)) +
      text('to', values.mode === 'parallel' ? '设备 IP 或办公网段' : '办公设备 IP', r.to) +
      '<label>协议<select data-n="' +
      i +
      '" data-k="protocol">' +
      (values.mode === 'parallel' ? ['tcp', 'udp', 'icmp', 'all'] : ['tcp', 'udp', 'icmp'])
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
        toast(message);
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
    if (id === 'backup' && config) {
      backup(config.values, config.access);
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
  function backup(input, access) {
    const v = { ...input, owner: 'legacy', isolation: false, acl: false };
    save(
      'relay-plan.json',
      JSON.stringify({ format: 'relay-web-v1', values: v, access: access || null }, null, 2),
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
