'use strict';
// This tool never imports the production server, reads .env, or applies routes.
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { plan } = require('../public/relay/hybrid');

function prepare(raw, target) {
  const p = plan(raw);
  if (p.blocks.length) throw new Error(p.blocks.join('\n'));
  if (!target || process.platform === 'win32') throw new Error('请在私有的 Linux 目录中生成文件。');
  // Never overwrite the previous working configuration or reuse a test secret.
  fs.mkdirSync(target, { mode: 0o700 });
  const write = (name, text) => fs.writeFileSync(path.join(target, name), text, {flag:'wx',mode:0o600});
  const key = randomBytes(32).toString('hex');
  const secrets = [
    'secrets {', '  ike-' + p.site.name + ' {',
    '    id-hub = @' + p.site.hubId, '    id-peer = @' + p.site.siteId,
    '    secret = "' + key + '"', '  }', '}', ''
  ].join('\n');
  const notes = p.steps.map(step => [
    '【' + step.title + '】',
    ...step.rows.map(([k,v]) => k+'  '+(k==='预共享密钥'?'请从同目录 swanctl.conf 的 secret 字段取值':v))
  ].join('\n')).join('\n\n');
  write('gateway.txt', notes+'\n');
  write('routes.json', JSON.stringify(p.paths, null, 2)+'\n');
  write('swanctl.conf', p.draft+'\n'+secrets);
}

function main(args) {
  const [file,action,out] = args;
  if (!file || (action && (action!=='--prepare' || !out || args.length!==3))) {
    throw new Error('node scripts/relay.js relay-plan.json [--prepare 新目录]');
  }
  const v = JSON.parse(fs.readFileSync(file,'utf8'));
  if (action) {
    prepare(v,out);
    console.log('本地草案已生成。swanctl.conf 含私密 PSK，请勿提交。未下发任何配置。');
  } else {
    const p = plan(v);
    console.log(JSON.stringify({steps:p.steps,paths:p.paths,blocks:p.blocks},null,2));
    if (p.blocks.length) process.exitCode=2;
  }
}
if (require.main===module) {
  try { main(process.argv.slice(2)); }
  catch (e) { console.error(e instanceof SyntaxError?'规划文件必须是有效 JSON。':e.message); process.exitCode=1; }
}
module.exports={prepare};
