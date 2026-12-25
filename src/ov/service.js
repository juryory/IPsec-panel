'use strict';
// Dedicated container. Only the root gateway can access this local control socket.
// No shell, executable, filesystem path or OpenVPN option comes from the request.
const fs = require('node:fs');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { readFrame } = require('../gateway/bridge');
const { run, now, parseCidr, cidrOverlap } = require('../util');
const { readOpenVPN } = require('../openvpn-status');
const { source, channel, checkConfig, guardRules, renderServer } = require('./model');
const { write, read, initialize, add, revoke, download } = require('./identity');
const backend = process.env.RELAY_IPTABLES === 'legacy' ? 'legacy' : 'nft';
const base = '/vpn/identity';
const file = '/vpn/service.json';
const status = () => readOpenVPN(source.statusFile, now(), 15);
async function firewall(c, install) {
  const rules = guardRules(c);
  if (install) rules.reverse();
  for (const [chain, ...args] of rules) {
    const ipt = (verb) => run('/usr/sbin/iptables-' + backend, ['-w', '5', verb, chain, ...args]);
    const exists = await ipt('-C').then(
      () => true,
      (e) => {
        if (e.code !== 1) throw e;
        return false;
      },
    );
    if (install && !exists) await ipt('-I');
    if (!install && exists) await ipt('-D');
  }
}
function killSession(id) {
  if (!/^m[0-9a-f]{32}$/.test(id)) throw Error('无效成员。');
  return new Promise((resolve, reject) => {
    const s = net.createConnection(base + '/admin.sock');
    let reply = '';
    const done = (ok) => {
      s.destroy();
      ok ? resolve() : reject(Error('未能确认断开，请刷新。'));
    };
    s.setTimeout(3000, () => done(false));
    s.on('error', () => done(false));
    s.on('end', () => done(false));
    s.on('connect', () => s.write('kill ' + id + '\n'));
    s.on('data', (buf) => {
      reply += buf;
      if (/(^|\n)SUCCESS:/.test(reply)) done(true);
      else if (/(^|\n)ERROR:/.test(reply) || reply.length > 4096) done(false);
    });
  });
}
class Service {
  constructor() {
    this.state = fs.existsSync(file)
      ? JSON.parse(read(file))
      : { revision: 0, members: [], enabled: false, config: null };
    this.failure = '';
    this.child = null;
  }
  persist() {
    this.state.revision++;
    write(file, JSON.stringify(this.state));
  }
  async inspect() {
    const { revision, members, config, enabled } = this.state;
    const sample = this.child ? await status() : null;
    const running = sample?.state === 'ready';
    return {
      available: true,
      revision,
      config,
      enabled,
      running,
      backend,
      error: this.failure,
      members: members.map(({ id, ip, name, created, revoked }) => {
        const active = sample?.sessions.find((s) => s.name === id && s.ip === ip);
        return {
          id,
          ip,
          name,
          created,
          revoked,
          online: !!active,
          rx: active?.rx || 0,
          tx: active?.tx || 0,
        };
      }),
    };
  }
  async launch() {
    const c = checkConfig(this.state.config);
    if (!fs.existsSync('/dev/net/tun')) throw Error('缺少 TUN 设备，请检查容器设备映射。');
    const routes = JSON.parse(
      (await run('ip', ['-j', '-4', 'route', 'show', 'table', 'all'])).stdout,
    );
    if (
      fs.existsSync('/sys/class/net/' + source.interface) ||
      routes.some((r) => {
        const n = parseCidr(r.dst);
        return n && n.prefix > 0 && cidrOverlap(n, c.pool);
      })
    )
      throw Error('tun66 已被占用或地址池与云端已有路由冲突。');
    const port = require('node:dgram').createSocket('udp4');
    try {
      await new Promise((resolve, reject) => {
        port.once('error', reject);
        port.bind(c.port, '0.0.0.0', resolve);
      });
    } catch {
      throw Error('UDP 端口已被占用，请更改端口。');
    } finally {
      try {
        port.close();
      } catch {}
    }
    await initialize(base);
    for (const m of this.state.members) if (m.revoked) revoke(base, m);
    write(base + '/server.conf', renderServer(c, base));
    fs.rmSync(base + '/admin.sock', { force: true });
    fs.rmSync(source.statusFile, { force: true });
    try {
      await firewall(c, true);
      const child = spawn('openvpn', ['--config', base + '/server.conf'], { stdio: 'ignore' });
      this.child = child;
      const lost = () => {
        if (this.child === child) {
          this.child = null;
          this.failure = '进程退出，请检查端口占用、TUN 及证书。';
        }
      };
      child.once('exit', lost);
      child.once('error', lost);
      for (let i = 0; i < 50 && this.child; i++) {
        await delay(200);
        if (
          this.child &&
          fs.existsSync('/sys/class/net/' + source.interface) &&
          (await status()).state === 'ready'
        ) {
          this.failure = '';
          return;
        }
      }
      throw Error('服务未就绪，请核实 UDP 端口是否空闲、TUN 和证书是否有效。');
    } catch (e) {
      await this.halt();
      throw e;
    }
  }
  async halt(clean = true) {
    const p = this.child;
    this.child = null;
    if (p && p.exitCode === null && p.signalCode === null) {
      const exit = once(p, 'exit');
      const timer = setTimeout(() => p.kill('SIGKILL'), 4000);
      p.kill('SIGTERM');
      try {
        await exit;
      } finally {
        clearTimeout(timer);
      }
    }
    fs.rmSync(source.statusFile, { force: true });
    if (clean && this.state.config) await firewall(this.state.config, false);
  }
  async action({ op, revision, data }) {
    const state = this.state;
    if (op === 'status') return this.inspect();
    if (!Number.isInteger(revision) || revision !== state.revision)
      throw Error('配置已变化，请刷新。');
    if (op === 'studioRoutes') return require('./studio').syncClients(base, state, data);
    if (op === 'configure') {
      if (state.enabled || this.child) throw Error('请先停用新 OpenVPN。');
      const c = checkConfig(data);
      if (state.members.length && state.config.pool !== c.pool)
        throw Error('已签发固定地址，不能直接更换新地址池。');
      state.config = c;
      this.persist();
    } else if (op === 'start') {
      if (!state.config || this.child) throw Error('请检查服务配置及当前状态。');
      await this.launch();
      state.enabled = true;
      this.persist();
    } else if (op === 'stop') {
      state.enabled = false;
      this.persist();
      await this.halt();
      this.failure = '';
    } else if (op === 'add') {
      if (!this.child) throw Error('请先启动 OpenVPN。');
      state.members.push(await add(base, state, data));
      this.persist();
    } else {
      const m = state.members.find((x) => x.id === data?.id);
      if (!m || m.revoked) throw Error('成员不存在或已撤销。');
      if (op === 'profile') return { profile: download(base, state.config, m), id: m.id };
      if (op === 'kick') await killSession(m.id);
      else if (op === 'revoke') {
        revoke(base, m);
        this.persist();
        if (this.child) {
          try {
            await killSession(m.id);
          } catch {
            // A management failure must not leave a revoked session running.
            await this.halt(false);
            await this.launch();
          }
        }
      } else throw Error('无效操作。');
    }
    return this.inspect();
  }
}
async function serve() {
  process.umask(0o077);
  fs.mkdirSync(channel, { recursive: true, mode: 0o700 });
  fs.chmodSync(channel, 0o700);
  fs.chmodSync('/vpn', 0o700);
  fs.rmSync(channel + '/api.sock', { force: true });
  fs.rmSync(source.statusFile, { force: true });
  const vpn = new Service();
  let queue = Promise.resolve(),
    closing = false;
  const serial = (fn) => {
    queue = queue.then(fn).catch(() => {
      vpn.failure = '服务未就绪，请核对 TUN、端口与路由。';
    });
  };
  const server = net.createServer((s) => {
    s.on('error', () => {});
    serial(async () => {
      try {
        const body = await readFrame(s, 4096, 3000);
        if (closing) return s.destroy();
        const result = await vpn.action(body);
        s.end(JSON.stringify({ result }) + '\n');
      } catch (e) {
        s.end(
          JSON.stringify({
            error:
              e.constructor === Error && !e.code && !e.stderr && /[\u4e00-\u9fff]/.test(e.message)
                ? e.message
                : 'OpenVPN 操作失败。请检查设备、网络权限和持久化卷。',
          }) + '\n',
        );
      }
    });
  });
  server.maxConnections = 6;
  server.listen(channel + '/api.sock');
  if (vpn.state.enabled) serial(() => vpn.launch());
  const timer = setInterval(() => {
    if (!vpn.child && vpn.state.enabled && !closing)
      serial(async () => {
        if (!vpn.child && vpn.state.enabled && !closing) await vpn.launch();
      });
  }, 15000);
  const close = () => {
    if (closing) return;
    closing = true;
    clearInterval(timer);
    server.close();
    serial(async () => {
      try {
        await vpn.halt(false);
      } finally {
        process.exit(0);
      }
    });
  };
  process.on('SIGTERM', close);
  process.on('SIGINT', close);
}
if (require.main === module) serve().catch(() => process.exit(1));
module.exports = { Service, firewall };
