'use strict';
const net = require('node:net');
const { control, publish, mutating } = require('./operations');

// Exactly one newline-terminated JSON frame per connection. Never forward stdin,
// environment variables, argv or a shell command from a browser.
function readFrame(stream, limit, timeout) {
  return new Promise((resolve, reject) => {
    let data = Buffer.alloc(0);
    const timer = setTimeout(() => finish(Error('timeout')), timeout);
    function finish(err, obj) {
      clearTimeout(timer);
      stream.off('data', onData);
      stream.off('end', closed);
      stream.off('close', closed);
      stream.pause();
      if (err) reject(err);
      else resolve(obj);
    }
    function closed() {
      finish(Error('closed'));
    }
    function onData(chunk) {
      if (data.length + chunk.length > limit) return finish(Error('oversized'));
      data = Buffer.concat([data, chunk]);
      const n = data.indexOf(10);
      if (n < 0) return;
      if (n !== data.length - 1) return finish(Error('extra'));
      try {
        finish(null, JSON.parse(data.subarray(0, n).toString('utf8')));
      } catch {
        finish(Error('invalid'));
      }
    }
    stream.once('error', closed);
    stream.once('end', closed);
    stream.once('close', closed);
    stream.on('data', onData);
  });
}
async function respond(g, stream, publisher = publish) {
  let body;
  try {
    body = await readFrame(stream, 32768, 4000);
  } catch {
    return { error: '无法读取网关请求。' };
  }
  try {
    const result = await control(g, body);
    if (body.action !== 'restart' && (mutating.includes(body.action) || body.action === 'probe'))
      await publisher(g).catch(() => {});
    return { result };
  } catch (e) {
    // Suppress subprocess output, stack traces, full local paths and VICI internals.
    const message = e.message || '';
    const safe =
      !(e.code || e.stderr || e instanceof SyntaxError || e instanceof TypeError) &&
      /[\u4e00-\u9fff]/.test(message) &&
      !/[\/\\][a-zA-Z]{2,}\//.test(message) &&
      !/[a-f0-9]{48}/i.test(message);
    return { error: safe ? message.slice(0, 350) : '网关执行失败，请刷新运行状态并查看诊断。' };
  }
}
async function call(socket, body) {
  const client = net.createConnection(socket);
  try {
    const frame = JSON.stringify(body) + '\n';
    if (Buffer.byteLength(frame) > 32768) throw Error('oversized');
    const reply = readFrame(client, 262144, 145000);
    client.write(frame);
    return await reply;
  } finally {
    client.destroy();
  }
}
module.exports = { respond, call, readFrame };
