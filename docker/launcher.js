'use strict';
// Immutable container entrypoint. A release switch reloads Node workers only.
// charon and the kernel SAs are independent of the web process.
const { fork, spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const fs = require('node:fs');
const path = require('node:path');
const { call } = require('../src/gateway/bridge');
const { hints } = require('../src/gateway/health');
const home = path.resolve(__dirname, '..');
function selected(dir) {
  const { active, epoch } = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  if (!active || !(/^[0-9a-f]{64}$/.test(active.id) || active.id === 'base'))
    throw Error('Invalid release');
  return { root: active.id === 'base' ? home : path.join(dir, active.id), epoch };
}
async function stop(child, how = 'switch') {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  if (child.connected) child.send({ stop: how }, () => {});
  else child.kill('SIGTERM');
  const limit = setTimeout(() => child.kill('SIGKILL'), 30000);
  try {
    await exited;
  } finally {
    clearTimeout(limit);
  }
}
async function supervise(role, dir = '/releases', endpoint = path.join(dir, 'manager.sock')) {
  const gateway = role === 'gateway';
  if (!gateway && role !== 'web') throw Error('Invalid role');
  let closing = false,
    worker,
    epoch,
    daemon,
    restart = false,
    readyAt = 0;
  process.on('SIGTERM', () => {
    closing = true;
  });
  process.on('SIGINT', () => {
    closing = true;
  });
  const alerts = new Map();
  const running = (child) => child && child.exitCode === null && child.signalCode === null;
  while (!closing) {
    try {
      if (gateway && (restart || !running(daemon))) {
        await stop(worker);
        await stop(daemon);
        worker = null;
        restart = false;
        readyAt = 0;
        for (const f of ['/run/charon.pid', '/run/charon.vici']) fs.rmSync(f, { force: true });
        daemon = spawn('/usr/lib/ipsec/charon', [], { stdio: ['ignore', 'pipe', 'pipe'] });
        daemon.on('error', () => {
          console.error('charon 启动失败');
          process.exit(1);
        });
        for (const stream of [daemon.stderr, daemon.stdout])
          stream.on('data', (data) => {
            for (const hint of hints(data.toString())) alerts.set(hint, Date.now());
          });
        daemon.on('exit', () => {
          if (!closing) console.error('charon 已停止，正在恢复。');
        });
      }
      const next = selected(dir);
      if (!running(worker) || next.epoch !== epoch) {
        await stop(worker);
        readyAt = 0;
        epoch = next.epoch;
        if (closing) break;
        const env = { ...process.env, RELAY_EPOCH: epoch };
        if (!gateway) env.RELAY_ORIGIN = 'https://' + env.RELAY_HOST;
        const job = fork(
          path.join(next.root, gateway ? 'src/gateway/container.js' : 'src/server.js'),
          gateway ? [] : ['--observe'],
          { env, cwd: next.root },
        );
        worker = job;
        job.on('error', () => {
          console.error('Relay worker IPC unavailable');
        });
        job.on('message', (msg) => {
          if (worker !== job) return;
          if (msg === 'ready') readyAt = Date.now();
          if (gateway && msg === 'restart') restart = true;
          if (gateway && msg === 'logs')
            job.send(
              { logs: [...alerts].filter(([, ts]) => Date.now() - ts < 900000).map(([h]) => h) },
              () => {},
            );
        });
        job.on('exit', () => {
          if (worker === job) readyAt = 0;
        });
      }
      if (running(worker) && Date.now() - readyAt < 32000) {
        await call(endpoint, { action: 'ready', role, epoch });
      }
    } catch {
      console.error('等待版本服务就绪。');
    }
    await delay(2000);
  }
  await stop(worker, 'shutdown');
  await stop(daemon);
}
if (require.main === module) supervise(process.env.RELAY_ROLE).catch(() => process.exit(1));
module.exports = { selected, supervise };
