'use strict';
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const net = require('node:net');
const { once } = require('node:events');
const { Gateway, State } = require('../src/gateway/control');
const { encodePacket, decodePacket, encodeMessage, PKT } = require('../src/vici');
// Real framed VICI over a test-only loopback socket, emulated charon responses and no host mutations.
async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-vici-'));
  const socket = { host: '127.0.0.1', port: 0 };
  const live = { conns: [], keys: [], sas: [], calls: [], network: false };
  const server = net.createServer((client) => {
    let buf = Buffer.alloc(0);
    client.on('error', () => {});
    client.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 4 && buf.length >= buf.readUInt32BE(0) + 4) {
        const end = 4 + buf.readUInt32BE(0);
        const { name, type, message: m } = decodePacket(buf.subarray(4, end));
        buf = buf.subarray(end);
        if (type === PKT.EVENT_REGISTER) {
          client.write(encodePacket(PKT.EVENT_CONFIRM));
          continue;
        }
        live.calls.push(name);
        let out = { success: 'yes' };
        if (live.fail === name) out = { success: 'no', errmsg: 'sensitive error' };
        else
          switch (name) {
            case 'version':
              out = { version: '5.9.8' };
              break;
            case 'get-conns':
              out = { conns: live.conns };
              break;
            case 'get-shared':
              out = { keys: live.keys };
              break;
            case 'list-sas':
              for (const sa of live.sas)
                client.write(encodePacket(PKT.EVENT, 'list-sa', encodeMessage(sa)));
              out = {};
              break;
            case 'load-shared':
              live.keys.push(m.id);
              live.secret = m.data;
              break;
            case 'load-conn':
              live.conns.push(Object.keys(m)[0]);
              break;
            case 'unload-conn':
              live.conns = live.conns.filter((x) => x !== m.name);
              break;
            case 'unload-shared':
              live.keys = live.keys.filter((x) => x !== m.id);
              break;
            case 'terminate':
              live.sas = live.sas.filter((s) => !Object.hasOwn(s, m.ike));
              break;
            case 'rekey':
              break;
            default:
              throw Error(name);
          }
        const packet = encodePacket(PKT.CMD_RESPONSE, null, encodeMessage(out));
        client.write(packet.subarray(0, 3));
        client.write(packet.subarray(3));
      }
    });
  });
  server.listen(socket);
  await once(server, 'listening');
  socket.port = server.address().port;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { force: true, recursive: true });
  });
  const store = new State(dir);
  const host = {
    preflight: async () => {},
    configure: async () => {
      live.network = true;
    },
    verify: async () => live.network,
    remove: async () => {
      live.network = false;
    },
    probe: async () => true,
  };
  const g = new Gateway(store, host, socket);
  return { dir, live, g, host, store };
}
module.exports = { fixture };
