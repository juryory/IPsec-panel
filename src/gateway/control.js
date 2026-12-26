'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { compile, settings } = require('./spec');
const { sessions, diagnose } = require('./health');
const { Linux } = require('./linux');
const vici = require('../vici');

class State {
  constructor(dir, name = 'current.json') {
    this.dir = dir;
    this.file = path.join(dir, name);
  }
  read() {
    if (!fs.existsSync(this.file)) return null;
    const st = fs.lstatSync(this.file);
    if (!st.isFile() || st.mode & 0o077 || st.uid !== process.getuid())
      throw Error('网关状态文件权限异常。');
    const record = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    if (!/^[a-f0-9]{64}$/.test(record.secret)) throw Error('密钥记录异常。');
    const p = compile(record.input, record.access, record.studio);
    settings(p, record.id);
    return record;
  }
  write(record) {
    const tmp = this.file + '.' + crypto.randomUUID();
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(record));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, this.file);
    this.flush();
  }
  flush() {
    const fd = fs.openSync(this.dir, 'r');
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }
  clear() {
    fs.unlinkSync(this.file);
    this.flush();
  }
}

class Gateway {
  constructor(store, host = new Linux(), socket = '/run/charon.vici') {
    this.store = store;
    this.host = host;
    this.socket = socket;
  }
  async request(command, body = {}, event = null) {
    const { response, events } = await vici.call(command, body, {
      socket: this.socket,
      streamEvent: event,
      timeout: 10000,
    });
    if (event) return events;
    if (['get-conns', 'get-shared', 'version'].includes(command)) return response;
    if (response.success !== 'yes')
      throw Error('strongSwan 拒绝 ' + command + '，请查看本机 strongswan.service 日志。');
    return response;
  }
  async inventory() {
    const { conns } = await this.request('get-conns');
    const { keys } = await this.request('get-shared');
    if (!Array.isArray(conns) || !Array.isArray(keys)) throw Error('无法确认 VICI 配置清单。');
    return { conns, keys };
  }
  active() {
    const record = this.store.read();
    if (!record) throw Error('未启用 Relay 网关。');
    const p = compile(record.input, record.access, record.studio);
    return { record, p, s: settings(p, record.id) };
  }
  async check(p, restore = false) {
    const existing = this.store.read();
    if (existing && !restore)
      throw Error('已有网关记录。请在网关管理中核对当前状态，修改前先停用。');
    const version = await this.request('version');
    const { conns, keys } = await this.inventory();
    if (conns.length || keys.length || (await this.request('list-sas', {}, 'list-sa')).length)
      throw Error('已存在 IPsec 连接或共享密钥，拒绝接管。');
    if (restore && p.input.mode === 'parallel')
      await require('../ov/client').verify(this, p, false);
    await this.host.preflight(p, restore);
    return {
      version: version.version,
      warning: this.host.espWarning || null,
      mode: p.input.mode,
      cloud: p.site.remote,
      office: p.site.local,
      accessRules: p.access?.rules.length || 0,
    };
  }
  async up(p, record = null, identity = null) {
    const summary = await this.check(p, !!record);
    const rec = record || {
      id: identity?.id ?? crypto.randomBytes(6).toString('hex'),
      secret: identity?.secret ?? crypto.randomBytes(32).toString('hex'),
      input: p.input,
      access: p.access,
      created: Date.now(),
    };
    const s = settings(p, rec.id);
    this.store.write({ ...rec, phase: 'preparing' });
    try {
      await this.host.configure(p, rec.id);
      if (!(await this.host.verify(p, rec.id))) throw Error('探测地址或防火墙规则未生效。');
      await this.request('load-shared', {
        id: s.key,
        type: 'IKE',
        data: rec.secret,
        owners: s.owners,
      });
      await this.request('load-conn', { [s.name]: s.connection });
      const live = await this.inventory();
      if (!live.conns.includes(s.name) || !live.keys.includes(s.key))
        throw Error('VICI 未确认连接或密钥。');
      this.store.write({ ...rec, phase: 'ready', generation: crypto.randomUUID() });
      return {
        ...summary,
        connection: s.name,
        state: 'loaded',
        next: '请运行 relayctl guide 和 relayctl psk，在站点网关上填写参数。',
      };
    } catch (error) {
      // Retain an already committed configuration for recovery on a transient boot failure.
      try {
        await this.down();
        if (record) this.store.write(record);
      } catch {
        throw Error(
          error.message + ' 自动清理未完成，记录已保留。恢复 VICI 后请在网关管理中完成清理。',
        );
      }
      throw error;
    }
  }
  async restore() {
    if (!this.store.read()) return { state: 'idle' };
    if (this.store.read().permissionsPending) await require('./permissions').recover(this);
    if (Object.hasOwn(this.store.read(), 'studioPending')) await require('./studio').recover(this);
    const { record, p, s } = this.active();
    if (record.phase !== 'ready') return this.down();
    const inventory = await this.inventory();
    if (inventory.conns.includes(s.name) || inventory.keys.includes(s.key)) {
      if (
        !inventory.conns.includes(s.name) ||
        !inventory.keys.includes(s.key) ||
        !(await this.host.verify(p, record.id))
      )
        throw Error('网关状态不完整，请先停用网关，再恢复原配置。');
      return { state: 'loaded' };
    }
    return this.up(p, record);
  }
  async down() {
    if (!this.store.read()) return { state: 'idle' };
    const { record, p, s } = this.active();
    this.store.write({ ...record, phase: 'removing' });
    const { keys, conns } = await this.inventory();
    if (conns.includes(s.name)) await this.request('unload-conn', { name: s.name });
    if (keys.includes(s.key)) await this.request('unload-shared', { id: s.key });
    if ((await this.sas(s)).length)
      await this.request('terminate', { ike: s.name, force: 'yes', timeout: '3000' });
    const current = await this.inventory();
    if (
      current.conns.includes(s.name) ||
      current.keys.includes(s.key) ||
      (await this.sas(s)).length
    )
      throw Error('连接尚未完全卸载，请再次停用网关。');
    await this.host.remove(p, record.id);
    this.store.clear();
    return { state: 'removed' };
  }
  async sas(s) {
    return sessions(await this.request('list-sas', { ike: s.name }, 'list-sa'), s.name);
  }
  async status() {
    if (!this.store.read()) return { state: 'idle' };
    const { record, p, s } = this.active();
    const inventory = await this.inventory();
    const loaded = inventory.conns.includes(s.name) && inventory.keys.includes(s.key);
    const network = await this.host.verify(p, record.id);
    return {
      state: record.phase,
      connection: s.name,
      mode: p.input.mode,
      loaded,
      network,
      ...diagnose(p, record.id, await this.sas(s)),
    };
  }
  async test(action) {
    const { p, s } = this.active();
    const health = await this.status();
    if (
      health.state !== 'ready' ||
      !health.loaded ||
      !health.network ||
      health.phase !== 'installed'
    )
      throw Error('未确认完整的隧道、选择器和防火墙，取消操作。');
    if (action === 'rekey') {
      await this.request('rekey', { child: s.child });
      return {
        requested: true,
        previous: health.children.map((c) => c.id),
        next: '检查 CHILD_SA 编号更新后再次验证回包。',
      };
    }
    if (p.access || action !== 'probe') throw Error('仅在隔离测试中支持固定地址探测。');
    const reply = await this.host.probe(p);
    const after = await this.status();
    const changed = after.children.some((c) =>
      health.children.some((old) => old.id === c.id && c.rx > old.rx && c.tx > old.tx),
    );
    return {
      reply,
      countersAdvanced: changed,
      verified: reply && changed && after.phase === 'installed' && after.network,
    };
  }
}
module.exports = { Gateway, State };
