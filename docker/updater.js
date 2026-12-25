'use strict';
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const { readFrame } = require('../src/gateway/bridge');
const { requireKeys } = require('../src/gateway/operations');
const release = require('./release');
const catalog = require('./catalog');
const base = { version: release.version, id: 'base' };
const roles = ['web', 'gateway'];
const switching = ['verifying', 'recovering'];
const activeJobs = ['downloading', ...switching];
function compareBase(active) {
  return release.compare(base.version, active.version) > 0;
}
class Manager {
  constructor(dir, remote = catalog, clock = Date.now) {
    this.dir = dir;
    this.remote = remote;
    this.clock = clock;
    this.acks = new Map();
    this.file = path.join(dir, 'state.json');
    if (!fs.existsSync(this.file))
      this.save({
        active: base,
        previous: null,
        phase: 'idle',
        epoch: randomUUID(),
        message: '尚未检查新版本。',
      });
    else {
      this.state = JSON.parse(fs.readFileSync(this.file));
      // A deliberate base image rebuild supersedes any older application slots.
      if (compareBase(this.state.active))
        this.save({
          active: base,
          previous: null,
          epoch: randomUUID(),
          phase: 'idle',
          message: '已使用新镜像内置版本。',
        });
      if (this.state.phase === 'downloading')
        this.save({ phase: 'failed', message: '上次下载中断，原版本未切换。' });
      if (switching.includes(this.state.phase)) this.save({ deadline: clock() + 120000 });
    }
    this.cleanup();
  }
  cleanup() {
    for (const name of fs.readdirSync(this.dir)) {
      if (!/^(?:[a-f0-9]{64}|stage-[a-zA-Z0-9]{6})$/.test(name)) continue;
      if (![this.state.active.id, this.state.previous?.id].includes(name))
        fs.rmSync(path.join(this.dir, name), { recursive: true, force: true });
    }
  }
  save(patch) {
    const next = { ...this.state, ...patch, changed: this.clock() };
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o644, flush: true });
    fs.renameSync(tmp, this.file);
    const fd = fs.openSync(this.dir, 'r');
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    this.state = next;
  }
  online(role) {
    const r = this.acks.get(role);
    return !!r && r.epoch === this.state.epoch && this.clock() - r.ts < 35000;
  }
  status() {
    const { active, previous, phase, changed, epoch, message } = this.state;
    return {
      active,
      previous,
      phase,
      changed,
      epoch,
      message,
      available: this.candidate || null,
      web: this.online('web'),
      gateway: this.online('gateway'),
      busy: activeJobs.includes(phase) || !!this.checking,
    };
  }
  async handle(body) {
    const action = body?.action;
    if (action === 'ready') {
      requireKeys(body, ['action', 'epoch', 'role']);
      if (!roles.includes(body.role) || body.epoch !== this.state.epoch) throw Error('stale');
      this.acks.set(body.role, { epoch: body.epoch, ts: this.clock() });
      return { ok: true };
    }
    if (action === 'status') {
      requireKeys(body, ['action']);
      return this.status();
    }
    if (this.status().busy) throw Error('操作正在进行，请等待结果。');
    if (action === 'check') {
      requireKeys(body, ['action']);
      this.checking = true;
      this.candidate = null;
      try {
        this.candidate = await this.remote.check(this.state.active.version);
        this.checkedAt = this.clock();
      } catch {
        throw Error('检查失败，请核对 GitHub 连通性、访问频率和发布包完整性。');
      } finally {
        this.checking = false;
      }
      return this.status();
    }
    if (!['install', 'rollback'].includes(action)) throw Error('未允许的操作。');
    requireKeys(body, ['action', 'epoch', 'id']);
    if (this.state.epoch !== body.epoch) throw Error('版本已变化，请刷新。');
    if (action === 'rollback') {
      const target = this.state.previous;
      if (!target || body.id !== target.id) throw Error('没有匹配的回退版本。');
      this.activate(target, '正在回退并检查两项服务。');
    } else {
      const target = this.candidate;
      if (!target || target.id !== body.id || this.clock() - this.checkedAt > 600000)
        throw Error('请重新检查版本。');
      if (!roles.every((k) => this.online(k))) throw Error('请等待 Web 和网关均就绪后再升级。');
      this.candidate = null;
      this.save({ phase: 'downloading', message: '正在下载并校验 v' + target.version + '。' });
      this.task = this.prepare(target);
    }
    return this.status();
  }
  async prepare(target) {
    try {
      const bytes = await this.remote.download(target);
      // A manual rollback may leave the same artifact in the previous slot.
      if (target.id !== this.state.previous?.id) release.install(this.dir, bytes, target);
      else release.unpack(bytes, target);
      this.activate(target, '正在切换版本，等待 Web 和网关就绪。');
    } catch (e) {
      this.save({
        phase: 'failed',
        message:
          e.message === 'runtime'
            ? '运行环境或依赖不兼容，请安排基础镜像升级。'
            : '下载或校验失败，保留原版本。',
      });
      this.cleanup();
    }
  }
  activate(target, message) {
    this.candidate = null;
    this.save({
      active: target,
      previous: this.state.active,
      epoch: randomUUID(),
      phase: 'verifying',
      deadline: this.clock() + 120000,
      message,
    });
  }
  tick() {
    if (!switching.includes(this.state.phase)) return;
    const recovering = this.state.phase === 'recovering';
    if (roles.every((k) => this.online(k))) {
      this.save({
        phase: recovering ? 'reverted' : 'complete',
        message: recovering ? '新版本健康检查失败，已自动恢复原版本。' : '切换完成，Web 和网关已就绪。',
      });
      this.cleanup();
    } else if (this.clock() >= this.state.deadline) {
      if (recovering)
        this.save({ phase: 'failed', message: '原版本已恢复，但服务未全部就绪，请检查部署环境。' });
      else
        this.save({
          active: this.state.previous,
          previous: null,
          epoch: randomUUID(),
          phase: 'recovering',
          deadline: this.clock() + 120000,
          message: '健康检查超时，正在自动恢复原版本。',
        });
    }
  }
}
function serve(dir, file = path.join(dir, 'manager.sock')) {
  const manager = new Manager(dir);
  if (typeof file === 'string') fs.rmSync(file, { force: true });
  const server = net.createServer(async (socket) => {
    socket.on('error', () => {});
    let response;
    try {
      response = { result: await manager.handle(await readFrame(socket, 2048, 3000)) };
    } catch (e) {
      response = {
        error: !e.code && /[\u4e00-\u9fff]/.test(e.message) ? e.message : '更新服务请求失败。',
      };
    }
    socket.end(JSON.stringify(response) + '\n');
  });
  server.maxConnections = 16;
  server.listen(file, () => {
    if (typeof file === 'string') fs.chmodSync(file, 0o666);
  });
  const timer = setInterval(() => manager.tick(), 1000);
  server.on('close', () => clearInterval(timer));
  return { manager, server };
}
if (require.main === module) serve('/releases');
module.exports = { Manager, serve };
