'use strict';
const fs = require('node:fs');
const { Gateway, State } = require('../src/gateway/control');
const { compile } = require('../src/gateway/spec');
const { report } = require('../src/gateway/report');
const { defaults } = require('../public/relay/hybrid');

function read(file) {
  if (!file || !fs.lstatSync(file).isFile() || fs.statSync(file).size > 32768)
    throw Error('请指定 32 KiB 以内的 JSON 普通文件。');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw Error('无法读取 JSON 文件。');
  }
}

async function execute(g, [cmd, file, acl, ...more]) {
  if (more.length || (!['check', 'up'].includes(cmd) && file)) throw Error('参数过多。');
  switch (cmd) {
    case 'template':
      return { ...defaults };
    case 'check':
    case 'up': {
      const p = compile(read(file), acl ? read(acl) : null);
      return cmd === 'up' ? g.up(p) : g.check(p);
    }
    case 'restore':
      return g.restore();
    case 'down':
      return g.down();
    case 'status':
      return g.status();
    case 'doctor':
      return { health: await g.status(), last15min: await g.host.logs() };
    case 'probe':
    case 'rekey':
      return g.test(cmd);
    case 'psk': {
      if (!process.stdout.isTTY) throw Error('密钥仅可在交互终端显示。');
      const { record } = g.active();
      if (record.phase !== 'ready') throw Error('配置尚未就绪。');
      process.stdout.write(record.secret + '\n');
      return;
    }
    case 'guide': {
      const { p, s } = g.active();
      console.log(
        p.steps
          .map((step, i) =>
            [
              i + 1 + '. ' + step.title,
              ...step.rows.map(
                ([k, v]) =>
                  '  ' +
                  k +
                  '  ' +
                  (k === '策略名称' ? s.child : k === '预共享密钥' ? '单独运行 relayctl psk 查看' : v),
              ),
            ].join('\n'),
          )
          .join('\n\n'),
      );
      return;
    }
    case 'publish': {
      const file = '/run/relay-status/gateway.json';
      try {
        const data = await report(g);
        const tmp = file + '.' + process.pid;
        fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
        fs.chmodSync(tmp, 0o640);
        fs.renameSync(tmp, file);
      } catch (e) {
        fs.rmSync(file, { force: true });
        throw e;
      }
      return;
    }
    default:
      throw Error(
        '使用 relayctl template | check 规划.json [授权.json] | up 规划.json [授权.json] | guide | psk | status | doctor | probe | rekey | down',
      );
  }
}
if (require.main === module) {
  process.umask(0o077);
  const command = process.argv[2];
  execute(new Gateway(new State('/var/lib/relay-gateway')), process.argv.slice(2))
    .then((data) => {
      if (data) console.log(JSON.stringify(data, null, 2));
      if (command === 'probe' && !data.verified) process.exitCode = 2;
    })
    .catch((e) => {
      console.error(e.message);
      process.exitCode = 1;
    });
}
module.exports = { execute };
