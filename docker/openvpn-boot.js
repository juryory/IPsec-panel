'use strict';
// The sole executable source is the updater's read-only release slot or the image base.
const fs = require('node:fs'),
  { fork } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
let stop = false,
  worker;
process.on('SIGTERM', () => {
  stop = true;
  worker?.kill();
});
process.on('SIGINT', () => {
  stop = true;
  worker?.kill();
});
(async () => {
  while (!stop) {
    try {
      const { active } = JSON.parse(fs.readFileSync('/releases/state.json', 'utf8'));
      if (!/^(base|[a-f0-9]{64})$/.test(active.id)) throw Error();
      const path =
        (active.id === 'base' ? '/opt/relay' : '/releases/' + active.id) + '/src/ov/service.js';
      if (worker && worker.entry !== path) worker.kill();
      if (!worker && fs.existsSync(path)) {
        worker = fork(path);
        worker.entry = path;
        worker.once('exit', () => {
          worker = null;
        });
      }
    } catch {}
    await delay(2000);
  }
})();
