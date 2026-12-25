'use strict';
const { once } = require('node:events');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { fixture } = require('./gateway');
const { respond } = require('../src/gateway/bridge');
const { publish } = require('../src/gateway/operations');

async function web(t) {
  const { dir, g, store, host, live } = await fixture(t);
  const password = crypto.randomBytes(32).toString('hex');
  const file = path.join(dir, 'public-report.json');
  process.argv.push('--observe');
  Object.assign(process.env, {
    MOCK: '0',
    RELAY_DATA_DIR: path.join(dir, 'web'),
    RELAY_ADMIN_FILE: '',
    RELAY_ADMIN_USER: 'operator',
    RELAY_ADMIN_PASSWORD: password,
    RELAY_GATEWAY_FILE: file,
  });
  const config = require('../src/config');
  const { db, q } = require('../src/db');
  const auth = require('../src/auth');
  auth.ensureAdmin();
  const remote = net.createServer(async (socket) => {
    const response = await respond(g, socket, () => publish(g, file));
    socket.end(JSON.stringify(response) + '\n');
  });
  remote.listen(0, '127.0.0.1');
  await once(remote, 'listening');
  config.gatewaySocket = { host: '127.0.0.1', port: remote.address().port };
  const app = express();
  app.use('/api', express.json(), require('../src/api'));
  app.use(express.static(path.resolve(__dirname, '../public')));
  app.use((e, _req, res, _next) => res.status(e.status || 500).json({ error: e.message }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function req(endpoint, body, cookie, method = 'POST', csrf = true) {
    const headers = { 'content-type': 'application/json' };
    if (cookie) headers.cookie = cookie;
    if (csrf) headers['x-requested-with'] = 'ipsec-panel';
    const r = await fetch(origin + '/api/' + endpoint, {
      method,
      headers,
      body: body && JSON.stringify(body),
    });
    const value = await r.json();
    return {
      status: r.status,
      value,
      cookie: r.headers.get('set-cookie')?.split(';')[0],
      cache: r.headers.get('cache-control'),
    };
  }
  const login = (username = 'operator') => req('login', { username, password });
  const { cookie } = await login();
  t.after(() => {
    server.close();
    remote.close();
    db.close();
  });
  return { req, cookie, login, origin, g, live, host, store, password, q, config, auth };
}
module.exports = { web };
