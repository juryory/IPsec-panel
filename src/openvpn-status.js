'use strict';
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { isAbsolute } = require('node:path');
const { isIPv4, parseCidr } = require('./util');

const MAX_BYTES = 2 * 1024 * 1024;

// Accept only a complete, freshly written OpenVPN server status v2/v3.
// Use column names, never expose the raw file, real peer endpoints or usernames.
function parseStatus(text, now, maxAge) {
  const lines = text.trimEnd().split(/\r?\n/);
  if (lines.pop() !== 'END') throw Error('Incomplete status');
  const delimiter = lines.some((l) => l.startsWith('HEADER\tCLIENT_LIST\t')) ? '\t' : ',';
  const header = new Map();
  const sessions = [],
    routes = [];
  let ts;
  for (const line of lines) {
    const [type, ...fields] = line.split(delimiter);
    if (type === 'TIME') ts = Number(fields[1]);
    if (type === 'HEADER') {
      const section = fields.shift();
      header.set(section, fields);
    }
    if (!['CLIENT_LIST', 'ROUTING_TABLE'].includes(type)) continue;
    const keys = header.get(type);
    if (!keys || fields.length !== keys.length) throw Error('Bad status row');
    const field = (k) => fields[keys.indexOf(k)];
    const name = field('Common Name');
    const addr = field('Virtual Address');
    if (!name || addr === undefined) throw Error('No client identity');
    if (type === 'CLIENT_LIST') {
      const rx = Number(field('Bytes Received')),
        tx = Number(field('Bytes Sent'));
      if (![rx, tx].every((n) => Number.isSafeInteger(n) && n >= 0)) throw Error('Bad counters');
      sessions.push({ name, ip: isIPv4(addr) ? addr : null, rx, tx });
    } else {
      const net = parseCidr(addr);
      if (net) routes.push({ name, cidr: net.cidr });
    }
  }
  if (
    !header.get('CLIENT_LIST')?.includes('Common Name') ||
    !header.get('ROUTING_TABLE')?.includes('Virtual Address') ||
    !Number.isSafeInteger(ts) ||
    ts <= 0 ||
    ts > now + 30
  )
    throw Error('Invalid metadata');
  if (now - ts > maxAge) return { state: 'stale', ts, sessions: [], routes: [] };
  return { state: 'ready', ts, sessions, routes };
}

async function readOpenVPN(file, now, maxAge = 180) {
  const unavailable = (state) => ({ state, ts: null, sessions: [], routes: [] });
  if (!file) return unavailable('disabled');
  if (!isAbsolute(file)) return unavailable('unavailable');
  let handle;
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = await handle.stat();
    if (!st.isFile() || st.size > MAX_BYTES || !st.size) return unavailable('unavailable');
    const buffer = Buffer.alloc(st.size + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== st.size) return unavailable('unavailable');
    return parseStatus(buffer.toString('utf8', 0, bytesRead), now, maxAge);
  } catch {
    return unavailable('unavailable');
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

module.exports = { parseStatus, readOpenVPN };
