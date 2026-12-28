'use strict';
let timer,
  tab = 0;
const $ = (id) => document.getElementById(id),
  h = (s) =>
    String(s).replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
const drawers = $('drawer'),
  main = $('content');
function button(act, label, ic = '', cls = 'btn') {
  return `<button class="${cls}" data-do="${act}">${ic ? icon(ic, 17) : ''}${label}</button>`;
}
function ib(act, label, ic) {
  return `<button class="icon" title="${label}" aria-label="${label}" data-do="${act}">${icon(ic)}</button>`;
}
const box = (title, body, extra = '') =>
  `<section class="panel"><div class="panelhead"><h2>${title}</h2>${extra}</div>${body}</section>`;
const badge = (on, t = '在线', f = '未连接') =>
  `<span class="tag ${on ? '' : 'muted'}"><i class="dot ${on ? '' : 'off'}"></i>${on ? t : f}</span>`;
const field = (name, label, value = '', type = 'text') =>
  `<label>${label}<input type="${type}" name="${name}" value="${h(value)}" maxlength="253" autocomplete="off"></label>`;
const table = (head, rows) =>
  `<div class="tablebox"><table><thead><tr>${head.map((x) => '<th>' + x + '</th>').join('')}</tr></thead><tbody>${rows.map((row) => '<tr>' + row.map((x, i) => '<td data-label="' + h(head[i]) + '"><div class="cell">' + x + '</div></td>').join('') + '</tr>').join('')}</tbody></table></div>`;
const kv = (rows) =>
  rows.map(([x, y]) => `<div class="kv"><span>${h(x)}</span><b>${h(y)}</b></div>`).join('');
const stamp = (t) =>
  new Date(t).toLocaleTimeString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
function toast(t) {
  const target =
    drawers.open && typeof snapshot !== 'undefined'
      ? drawers.querySelector('.drawer-feedback')
      : $('toast');
  if (!target) return;
  target.textContent = t;
  target.classList.add('show');
  clearTimeout(timer);
  if (target !== $('toast')) $('toast').className = '';
  timer = setTimeout(() => target.classList.remove('show'), 3000);
}
function draw(title, body, big = false) {
  drawers.className = big ? 'big' : '';
  drawers.innerHTML = `<div class="spread drawhead"><h2 id="drawtitle" tabindex="-1">${h(title)}</h2>${ib('close', '关闭', 'close')}</div><div class="${big ? '' : 'drawbody'}">${body}</div><div class="drawer-feedback" role="status"></div>`;
  drawers.setAttribute('aria-labelledby', 'drawtitle');
  if (!drawers.open) drawers.showModal();
  drawers.scrollTop = 0;
  $('drawtitle').focus({ preventScroll: true });
}
function planner() {
  const f = (n, l) => field(n, l, values[n]),
    pilot = values.mode === 'pilot';
  const check = (n, l) =>
    `<label class="tick full"><input type="checkbox" name="${n}" ${(n === 'owner' ? values.owner === 'released' : values[n]) ? 'checked' : ''}>${l}</label>`;
  return `${typeof snapshot === 'undefined' ? '<div class="notice">预览和保存草案不会下发配置。云端部署后，仍需在站点网关管理页填写参数。</div>' : ''}
 <div class="config"><section class="panel pad"><div class="spread"><h2>接入参数</h2><div class="switch">${button('mode:pilot', '隔离测试', '', pilot ? 'on' : '')}${typeof snapshot !== 'undefined' && snapshot?.updates ? button('mode:parallel', '并行接入', '', values.mode === 'parallel' ? 'on' : '') : ''}${button('mode:cutover', '正式切换', '', values.mode === 'cutover' ? 'on' : '')}</div></div>
 ${values.mode === 'parallel' ? '<div class="notice">并行接入 · 仅新地址池经 WAN1。原服务器和旧旁路由保持运行。</div>' : ''}
 <form class="fields grid" id="params" style="margin-top:18px">
 <div class="full">${f('host', '云端公网 IP 或域名')}</div>
 ${f('siteId', '本端 FQDN')}${f('hubId', '云端 FQDN')}
 ${f('office', '主网 · WAN1 隧道')}${f('studio', '扩展网 · WAN2 直连')}
 ${f('pool', 'OpenVPN 地址池')}${f('home', '远端局域网')}
 <div class="full">${f('legacyHost', values.mode === 'parallel' ? '旧旁路由 IP（排除访问）' : '旧旁路由 IP（可选，用于排除测试地址）')}</div>
 <label class="full">远端接入模式<select name="homeMode"><option value="routed">路由模式 · 保留远端源地址</option><option value="nat" ${values.homeMode === 'nat' ? 'selected' : ''}>NAT 模式 · 使用隧道地址</option></select></label>
 ${
   pilot
     ? f('pilotHost', '独立测试主机 IP') +
       f('probe', '云端测试 IP') +
       check('isolation', '已核实测试主机专用，云端路由与生产隔离')
     : check(
         'owner',
         values.mode === 'parallel'
           ? '已核实旧服务器独立运行，旧池回程保留，新池经站点网关'
           : '已解除旧 OpenVPN 对主网的接管并核对回程',
       ) +
       check(
         'acl',
         values.mode === 'parallel'
           ? '已核对转发、NAT 豁免和授权清单，部署后将验证未授权访问被拒绝'
           : '已验证转发、NAT 豁免及未授权访问拦截',
       )
 }
 </form></section>
 <section class="panel pad"><h2>配置预览</h2><div class="planout"><div class="switch">${['网关指南', '云端草案', '路由路径'].map((t, i) => button('tab:' + i, t, '', i === tab ? 'on' : '')).join('')}</div></div><div id="result"></div></section></div>`;
}
function bindPlan() {
  $('planfile').onchange = (e) => importPlan(e.target.files[0]);
  const form = $('params');
  form.onsubmit = (e) => e.preventDefault();
  form.oninput = (e) => {
    const a = e.target;
    values[a.name] =
      a.name === 'owner'
        ? a.checked
          ? 'released'
          : 'legacy'
        : a.type === 'checkbox'
          ? a.checked
          : a.value;
    if (a.type !== 'checkbox') {
      values.owner = 'legacy';
      values.acl = false;
      values.isolation = false;
      form.querySelectorAll('[type=checkbox]').forEach((x) => (x.checked = false));
    }
    preview();
  };
  preview();
}
function preview() {
  const out = $('result');
  try {
    const p = HybridVPN.plan(values);
    out.innerHTML =
      `<div style="margin-top:14px" class="notice ${p.blocks.length ? 'warn' : ''}">${p.blocks.length ? p.blocks.map(h).join('<br>') : '参数格式检查通过，设备连通性尚未验证。'}</div>` +
      (tab === 0
        ? p.steps.map((s) => '<h3>' + s.title + '</h3>' + kv(s.rows)).join('')
        : tab === 1
          ? p.draft
            ? '<small>不含 PSK、路由和防火墙。仅供审核。</small><pre>' +
              h(p.draft) +
              '</pre>' +
              button('copy', '复制草案', 'copy')
            : '先填写独立测试主机 IP。'
          : p.paths
              .map(
                ([n, net, path]) =>
                  '<h3>' +
                  h(n) +
                  '</h3>' +
                  kv([
                    ['网段', net],
                    ['路径', path],
                  ]),
              )
              .join(''));
  } catch (e) {
    out.innerHTML = '<div class="notice warn" style="margin-top:13px">' + h(e.message) + '</div>';
  }
}
function save(name, content) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}

function handlePlanAction(k, id) {
  switch (k) {
    case 'mode':
      if (id !== values.mode) {
        if (typeof GatewayUI !== 'undefined' && (values.mode === 'parallel' || id === 'parallel'))
          GatewayUI.load(null);
        values.mode = id;
        if (id === 'parallel') values.homeMode = 'nat';
        values.owner = 'legacy';
        values.isolation = false;
        values.acl = false;
        render();
      }
      break;
    case 'tab':
      tab = Number(id);
      render();
      break;
    case 'json':
      try {
        const v = HybridVPN.plan(values).input;
        save('relay-plan.json', JSON.stringify(v, null, 2));
        toast('已导出无密钥规划，未下发');
      } catch (e) {
        toast(e.message);
      }
      break;
    case 'copy':
      if (!navigator.clipboard) {
        toast('请手动选择草案复制');
        break;
      }
      navigator.clipboard.writeText(HybridVPN.plan(values).draft).then(
        () => toast('已复制无密钥草案'),
        () => toast('浏览器限制复制，请手动选择草案'),
      );
      break;

    default:
      return false;
  }
  return true;
}
function planActions() {
  return (
    '<div class="plan-actions"><label class="btn filebtn">' +
    icon('copy', 16) +
    '导入规划<input type="file" accept=".json" id="planfile"></label>' +
    button('json', '导出规划', 'down') +
    '</div>'
  );
}
async function importPlan(file) {
  if (!file) return;
  try {
    if (file.size > 32768) throw Error('规划文件超过 32 KB。');
    const raw = JSON.parse(await file.text());
    const backup = raw?.format === 'relay-web-v1';
    const input = backup ? raw.values : raw;
    const access = backup ? raw.access : null;
    if (access != null) {
      if (
        typeof GatewayUI === 'undefined' ||
        !snapshot?.managed ||
        !['cutover', 'parallel'].includes(input?.mode)
      )
        throw Error('此备份含正式授权，请在已部署的管理面板导入。');
      if (
        typeof access.interface !== 'string' ||
        typeof access.statusFile !== 'string' ||
        !Array.isArray(access.rules) ||
        access.rules.length > 64 ||
        access.rules.some(
          (r) =>
            !r ||
            typeof r.from !== 'string' ||
            typeof r.to !== 'string' ||
            !['tcp', 'udp', 'icmp', 'all'].includes(r.protocol) ||
            !(r.port === null || Number.isInteger(r.port)),
        )
      )
        throw Error('授权清单格式无效。');
    }
    if (!input || Object.keys(HybridVPN.defaults).some((k) => !Object.hasOwn(input, k)))
      throw Error('缺少字段，请选择 Relay 导出的 JSON。');
    const parsed = HybridVPN.plan(input);
    if (view !== 'plan') return;
    if (typeof GatewayUI !== 'undefined') GatewayUI.load(access);
    values = { ...parsed.input, owner: 'legacy', acl: false, isolation: false };
    tab = 0;
    render();
    toast(
      raw.studio
        ? '已导入主网草案。扩展网授权仅作备份，请在网关管理单独确认。'
        : '已导入，切换前需重新确认现网条件。',
    );
  } catch (e) {
    toast(e instanceof SyntaxError ? '规划 JSON 格式错误' : e.message);
  }
}
