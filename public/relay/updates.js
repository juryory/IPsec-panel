'use strict';
const UpdateUI = (() => {
  let state,
    timer,
    waiting = false,
    previousEpoch;
  const send = (action, body = {}) => request('updates/' + action, 'POST', body);
  const label = {
    idle: '待检查',
    downloading: '下载中',
    verifying: '验证服务',
    recovering: '自动恢复中',
    reverted: '已恢复原版本',
    failed: '未完成',
    complete: '已切换',
  };
  const action = (name, text, primary = false) =>
    button(
      'update:' + name,
      text,
      name === 'check' ? 'refresh' : '',
      'btn' + (primary ? ' primary' : ''),
    );
  const version = (release) => (release ? 'v' + release.version : '—');
  function display(s, checked) {
    const status = s.busy
      ? s.message
      : checked
        ? s.available
          ? '有新版本可安装。'
          : '目前没有更新的正式版。'
        : s.message;
    const controls = s.busy
      ? ''
      : action('check', '检查更新') +
        (s.available && s.gateway && s.web
          ? action('install', '一键升级至 ' + version(s.available), true)
          : '') +
        (s.previous ? action('rollback', '回退至 ' + version(s.previous)) : '');
    return (
      '<div class="gw-grid">' +
      box(
        'Relay · Docker Compose',
        '<div class="pad">' +
          '<div role="status" class="notice' +
          (['failed', 'reverted', 'recovering'].includes(s.phase) ? ' warn' : '') +
          '">' +
          h(status) +
          '</div>' +
          kv([
            ['当前版本', version(s.active)],
            ['可用更新', version(s.available)],
            ['可回退版本', version(s.previous)],
            ['更新服务', label[s.phase] || '读取中'],
          ]) +
          '<div class="gw-actions">' +
          controls +
          '</div></div>',
      ) +
      box(
        '服务检查',
        '<div class="pad">' +
          kv([
            ['Web 面板', s.web ? '就绪' : '等待响应'],
            ['网关与 VICI', s.gateway ? '就绪' : '等待响应'],
            ['最近操作', when(Math.floor(s.changed / 1000))],
          ]) +
          '<p>只安装 juryory/IPsec-panel 的正式应用发布包。切换期间网页可能短暂断开，配置与密钥保留。请避开业务高峰期。</p>' +
          '<p>新版本在两分钟内未通过健康检查时，会自动恢复原版本。回退仅切换程序，不撤销业务数据变更。</p></div>',
      ) +
      '</div>'
    );
  }
  async function load(check = false) {
    const root = $('version-manager');
    if (!root || waiting || !snapshot?.updates) return;
    clearTimeout(timer);
    waiting = true;
    if (check) root.innerHTML = empty('正在检查 GitHub 正式版本…');
    try {
      const next = await send(check ? 'check' : 'status');
      if (root !== $('version-manager')) return;
      state = next;
      root.innerHTML = display(state, check);
      if (previousEpoch && !state.busy && previousEpoch !== state.epoch) {
        previousEpoch = null;
        location.reload();
        return;
      }
      if (state.busy || !state.gateway || !state.web) timer = setTimeout(load, 3000);
    } catch (e) {
      if (!loaded) return failure(e);
      if (root !== $('version-manager')) return;
      root.innerHTML =
        empty(previousEpoch ? '正在重新连接面板，恢复后将自动刷新。' : e.message) +
        action('refresh', '重新读取');
      if (previousEpoch) timer = setTimeout(load, 3500);
    } finally {
      waiting = false;
      if (root !== $('version-manager') && $('version-manager')) void load();
    }
  }
  function mount() {
    clearTimeout(timer);
    state = null;
    if (view === 'updates') void load();
  }
  async function run(which) {
    if (!snapshot?.updates || view !== 'updates' || waiting) return;
    if (which === 'refresh' || which === 'check') return load(which === 'check');
    if (!state || state.busy || !['install', 'rollback'].includes(which)) return;
    const target = which === 'install' ? state.available : state.previous;
    if (!target) return;
    const verb = which === 'install' ? '升级' : '回退';
    const epoch = state.epoch;
    clearTimeout(timer);
    draw(
      verb + '至 ' + h(version(target)),
      '<p>应用将从 ' +
        h(version(state.active)) +
        ' 切换至 ' +
        h(version(target)) +
        '。请先保存编辑中的草案，暂时不要变更网关配置。内置 OpenVPN 客户端可能短暂重连，请避开业务高峰期。</p>' +
        '<form class="fields" id="version-form"><label>管理员密码<input required type="password" maxlength="1024" autocomplete="current-password"></label><div role="alert"></div><button type="submit" class="btn primary">确认' +
        verb +
        '</button></form>',
    );
    const form = $('version-form'),
      input = form.querySelector('input');
    input.focus();
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (waiting) return;
      waiting = true;
      const password = input.value;
      input.value = '';
      const submit = form.querySelector('button');
      submit.disabled = true;
      try {
        const result = await send(which, { epoch, id: target.id, password });
        previousEpoch = epoch;
        if ($('version-form') === form) drawers.close();
        state = result;
        if ($('version-manager')) $('version-manager').innerHTML = display(result, false);
        timer = setTimeout(load, 2000);
      } catch (error) {
        if (!loaded) return failure(error);
        form.querySelector('[role=alert]').textContent = error.message;
      } finally {
        waiting = false;
        submit.disabled = false;
      }
    };
  }
  return { mount, run };
})();
