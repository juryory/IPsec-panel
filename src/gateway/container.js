'use strict';
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const { Gateway, State } = require('./control');
const { Linux } = require('./linux');
const { respond } = require('./bridge');
const { publish } = require('./operations');

class DockerHost extends Linux {
  constructor(backend) {
    super();
    if (!['legacy', 'nft'].includes(backend)) throw Error('RELAY_IPTABLES 仅支持 nft 或 legacy');
    this.backend = backend;
  }
  cmd(bin, args) {
    return super.cmd(bin === 'iptables' ? '/usr/sbin/iptables-' + this.backend : bin, args);
  }
  async restart() {
    setTimeout(() => process.send?.('restart'), 300);
  }
  async logs() {
    return new Promise((resolve) => {
      function done(hints) {
        clearTimeout(timer);
        process.off('message', receive);
        resolve(hints);
      }
      function receive(message) {
        if (Array.isArray(message?.logs)) done(message.logs);
      }
      const timer = setTimeout(() => done(['无法读取网关日志。']), 2000);
      process.on('message', receive);
      process.send?.('logs');
    });
  }
}

async function serve(g, dir, ready, socket = path.join(dir, 'control.sock')) {
  const file = path.join(dir, 'gateway.json');
  const report = () => publish(g, file);
  let chain = Promise.resolve(),
    stopping = false,
    busy = false,
    restored = false;
  function serialize(fn) {
    const result = chain.then(fn);
    chain = result.catch(() => {});
    return result;
  }
  async function sample() {
    if (busy || stopping) return;
    busy = true;
    try {
      await serialize(async () => {
        await g.request('version');
        if (!restored) {
          await g.restore();
          restored = true;
        }
        await report();
        const state = JSON.parse(fs.readFileSync(file, 'utf8')).health;
        if (state.state === 'idle' || (state.state === 'ready' && state.network && state.loaded))
          ready();
      });
    } catch {
      console.error('等待 VICI 或网关配置恢复。');
    } finally {
      busy = false;
    }
  }
  if (typeof socket === 'string') fs.rmSync(socket, { force: true });
  const server = net.createServer((client) => {
    client.on('error', () => {});
    serialize(async () => {
      if (!stopping) client.end(JSON.stringify(await respond(g, client, report)) + '\n');
      else client.destroy();
    }).catch(() => client.destroy());
  });
  server.maxConnections = 8;
  await new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(socket, () => {
      if (typeof socket === 'string') fs.chmodSync(socket, 0o660);
      else socket.port = server.address().port;
      resolve();
    });
  });
  void sample();
  const timer = setInterval(sample, 10000);
  return async (reason) => {
    stopping = true;
    clearInterval(timer);
    server.close();
    await chain;
    if (reason === 'shutdown' && g.store.read()) {
      const { p, record } = g.active();
      await g.host.remove(p, record.id);
    }
  };
}
if (require.main === module) {
  process.umask(0o077);
  const g = new Gateway(new State('/var/lib/relay-gateway'), new DockerHost(process.env.RELAY_IPTABLES));
  serve(g, '/channel', () => process.send?.('ready'))
    .then((stop) => {
      process.on('message', (msg) => {
        if (msg?.stop)
          stop(msg.stop).then(
            () => process.exit(0),
            () => process.exit(1),
          );
      });
    })
    .catch(() => process.exit(1));
}
module.exports = { DockerHost, serve };
