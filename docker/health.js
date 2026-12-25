'use strict';
const { call } = require('../src/gateway/bridge');
async function main() {
  const status = (await call('/releases/manager.sock', { action: 'status' })).result;
  const role = process.env.RELAY_ROLE;
  if (!status || (role !== 'updater' && !status[role])) process.exitCode = 1;
}
main().catch(() => {
  process.exitCode = 1;
});
