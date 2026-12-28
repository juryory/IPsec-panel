'use strict';
// Exercise the installed release loader. Only writes to a disposable test volume.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { latest } = require('../docker/catalog');
const next = require('../docker/release');
const [stage, action] = process.argv.slice(2);
assert.ok(stage && ['start', 'upgrade'].includes(action));
const base = process.env.RELAY_TEST_BASE;
const original = base ? require(path.resolve(base, 'docker/release.js')) : next;
const state = path.join(stage, 'state.json');
const source = action === 'start' ? original : next;
const bytes = source.pack();
const active = { id: original.sha(bytes), version: source.version };
if (action === 'start') {
  assert.ok(!fs.existsSync(state));
} else {
  const old = JSON.parse(fs.readFileSync(state)).active;
  assert.equal(old.version, original.version);
  assert.deepEqual(
    latest(
      [
        {
          draft: false,
          prerelease: false,
          tag_name: 'relay-v' + active.version,
          assets: [
            {
              name: 'relay-app.json.gz',
              state: 'uploaded',
              digest: 'sha256:' + active.id,
              size: bytes.length,
            },
          ],
        },
      ],
      old.version,
    ),
    active,
  );
  const files = original.unpack(bytes, active);
  assert.match(files['public/relay/console.html'], /workspace\.css/);
  assert.ok(files['public/relay/workspace.css']);
  // A console-only upgrade must leave the traffic-handling code untouched.
  const oldFiles = original.unpack(original.pack(), old);
  const webChanges = new Set([
    'src/auth.js',
    'src/maintenance.js',
    'src/enrollment.js',
    'src/gateway-api.js',
    'src/relay-api.js',
    'src/ov/compose.json',
  ]);
  for (const file of [...webChanges, 'public/relay/maintenance.js']) assert.ok(files[file], file);
  assert.equal(
    files['src/ov/compose.json'],
    oldFiles['src/ov/compose.json'].replace('relay-v' + old.version, 'relay-v' + active.version),
  );
  const dataPlane = (entries) =>
    Object.fromEntries(
      Object.entries(entries).filter(
        ([name]) =>
          (name.startsWith('src/') && !webChanges.has(name)) ||
          name === 'public/relay/hybrid.js',
      ),
    );
  assert.deepEqual(dataPlane(files), dataPlane(oldFiles));
}
original.install(stage, bytes, active);
fs.writeFileSync(state + '.new', JSON.stringify({ active }));
fs.renameSync(state + '.new', state);
console.log(active.id);
