'use strict';
const Maintenance = (() => {
  let until = 0,
    downloads = [];
  const seconds = () => Math.max(0, Math.ceil((until - Date.now()) / 1000));
  const first = (id) => seconds() > 0 && downloads.includes(id);
  const scope = (c) =>
    [...c.office, ...c.studio].some((r) => r.to.includes('/')) ? 'password' : 'routine';
  function paint() {
    const b = $('maintenance'),
      s = seconds();
    if (b) {
      const text = s
        ? '锁定 ' + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0')
        : '解锁维护';
      if (b.textContent !== text) {
        b.innerHTML = icon('access', 16) + '<span>' + text + '</span>';
        b.title = s
          ? '立即锁定维护授权，倒计时结束后自动锁定'
          : '验证管理员密码后，常用操作 15 分钟内免重复验证';
        b.setAttribute('aria-label', s ? '立即锁定维护授权' : '解锁维护 15 分钟');
        b.classList.toggle('unlocked', !!s);
      }
    }
    const slot = $('proof-slot');
    if (slot && !s && !slot.querySelector('input'))
      slot.innerHTML = promptField(slot.dataset.level);
  }
  function sync(state) {
    if (!state) return;
    until = Date.now() + 1000 * state.remaining;
    downloads = state.firstDownloads || [];
    paint();
  }
  function promptField(level) {
    return (
      '<label>管理员密码<input type="password" name="password" id="admin-proof" autocomplete="current-password" maxlength="1024" required></label><small>' +
      (level === 'routine' ? '验证后可连续维护 15 分钟。' : '此操作需单独验证。') +
      '</small>'
    );
  }
  function field(level) {
    if (level === 'session') return '';
    return (
      '<div class="full proof-slot" id="proof-slot" data-level="' +
      level +
      '">' +
      (level === 'password' || !seconds()
        ? promptField(level)
        : '<small>' +
          (level === 'first' ? '首次下载免验证，再次下载需输入密码。' : '维护授权有效') +
          '</small>') +
      '</div>'
    );
  }
  function take(form) {
    const input = form.elements.password;
    if (!input) return undefined;
    const password = input.value;
    input.value = '';
    return password;
  }
  async function change() {
    if (!snapshot?.managed) return;
    if (seconds()) {
      try {
        sync(await request('maintenance', 'POST', { op: 'lock' }));
        toast('维护已锁定，当前连接保持不变。');
      } catch (e) {
        if (!loaded) failure(e);
        else toast(e.message);
      }
      return;
    }
    draw(
      '解锁维护',
      '<form class="fields" id="unlock">' +
        field('routine') +
        '<div role="alert"></div><button class="btn primary">解锁 15 分钟</button></form>',
    );
    const form = $('unlock');
    form.elements.password.focus();
    form.onsubmit = async (e) => {
      e.preventDefault();
      const b = form.querySelector('button');
      b.disabled = true;
      try {
        sync(await request('maintenance', 'POST', { op: 'unlock', password: take(form) }));
        if (form === $('unlock')) drawers.close();
        toast('维护已解锁。敏感操作仍需单独验证。');
      } catch (err) {
        if (!loaded) failure(err);
        else form.querySelector('[role=alert]').textContent = err.message;
      } finally {
        b.disabled = false;
      }
    };
  }
  setInterval(paint, 1000);
  return { sync, field, scope, take, first, change, paint };
})();
