'use strict';
// Only application files may be replaced. The image, boot supervisor, dependencies
// and volume layout are fixed for the lifetime of this compatibility series.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { gunzipSync, gzipSync } = require('node:zlib');
const root = path.resolve(__dirname, '..');
const version = require('../package.json').version;
const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
const semver = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
function compare(a, b) {
  if (!semver.test(a) || !semver.test(b)) throw Error('Invalid version');
  const parts = b.split('.');
  for (const [i, n] of a.split('.').entries()) if (+n !== +parts[i]) return +n - Number(parts[i]);
  return 0;
}
function runtime() {
  const { packages } = require('../package-lock.json');
  const { '': app, ...dependencies } = packages;
  const boot = [
    'launcher.js',
    'updater.js',
    'catalog.js',
    'release.js',
    'health.js',
    'Relay.Dockerfile',
  ].map((file) => sha(fs.readFileSync(path.join(__dirname, file), 'utf8').replace(/\r\n/g, '\n')));
  return sha(JSON.stringify(['relay-runtime-v1', boot, app.dependencies, dependencies]));
}
function safe(name) {
  return (
    /^(src|public)\/(?:[\w-]+\/)*[\w.-]+\.(?:js|html|css|svg|json)$/.test(name) && name.length < 200
  );
}
function pack(v = version) {
  if (!semver.test(v)) throw Error('Invalid release version');
  const files = {};
  function visit(dir) {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const name = dir + '/' + entry.name;
      if (entry.isDirectory()) visit(name);
      else if (entry.isFile() && safe(name))
        files[name] = fs.readFileSync(path.join(root, name), 'utf8');
      else throw Error('Unexpected application file ' + name);
    }
  }
  visit('src');
  visit('public');
  return gzipSync(JSON.stringify({ version: v, runtime: runtime(), files }), { level: 9 });
}
function unpack(bytes, release) {
  if (bytes.length > 4 * 1024 * 1024 || sha(bytes) !== release.id) throw Error('digest');
  const data = JSON.parse(gunzipSync(bytes, { maxOutputLength: 16 * 1024 * 1024 }));
  if (data.version !== release.version || !semver.test(data.version) || data.runtime !== runtime())
    throw Error('runtime');
  const files = data.files;
  if (
    !files ||
    typeof files !== 'object' ||
    Array.isArray(files) ||
    Object.keys(files).length > 600 ||
    ![
      'src/server.js',
      'src/gateway/container.js',
      'public/index.html',
      'public/relay/console.html',
    ].every((f) => files[f])
  )
    throw Error('layout');
  for (const [k, v] of Object.entries(files))
    if (!safe(k) || typeof v !== 'string') throw Error('layout');
  return files;
}
function install(dir, bytes, release) {
  const files = unpack(bytes, release);
  const temp = fs.mkdtempSync(path.join(dir, 'stage-'));
  try {
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(temp, name);
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o755 });
      fs.writeFileSync(file, text, { flag: 'wx', mode: 0o644 });
    }
    fs.chmodSync(temp, 0o755);
    fs.renameSync(temp, path.join(dir, release.id));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
if (require.main === module) {
  const bytes = pack();
  unpack(bytes, { id: sha(bytes), version });
  fs.writeFileSync('relay-app.json.gz', bytes);
  console.log('relay-v' + version, 'relay-app.json.gz', 'sha256:' + sha(bytes));
}
module.exports = { version, pack, unpack, compare, install, semver, sha };
