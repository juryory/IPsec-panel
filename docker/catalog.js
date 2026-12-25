'use strict';
const { compare, semver } = require('./release');
const repo = 'juryory/IPsec-panel';
const catalog = 'https://api.github.com/repos/' + repo + '/releases?per_page=50';
async function read(url, max, timeout) {
  const r = await fetch(url, {
    signal: AbortSignal.timeout(timeout),
    headers: { 'User-Agent': 'Relay-Console' },
  });
  if (!r.ok || Number(r.headers.get('content-length')) > max) throw Error('download');
  const chunks = [];
  let length = 0;
  for await (const b of r.body) {
    length += b.length;
    if (length > max) throw Error('download');
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}
function latest(rows, current) {
  const releases = rows.filter(
    (r) =>
      !r.draft &&
      !r.prerelease &&
      typeof r.tag_name === 'string' &&
      r.tag_name.startsWith('relay-v') &&
      semver.test(r.tag_name.slice(7)) &&
      compare(r.tag_name.slice(7), current) > 0,
  );
  const first = releases.sort((a, b) => compare(b.tag_name.slice(7), a.tag_name.slice(7)))[0];
  if (!first) return null;
  const asset = first.assets.find((a) => a.name === 'relay-app.json.gz' && a.state === 'uploaded');
  if (
    !asset ||
    !/^sha256:[0-9a-f]{64}$/.test(asset.digest) ||
    !(asset.size > 0 && asset.size <= 4194304)
  )
    throw Error('asset');
  return { version: first.tag_name.slice(7), id: asset.digest.slice(7) };
}
async function check(current) {
  return latest(JSON.parse((await read(catalog, 4 * 1024 * 1024, 18000)).toString()), current);
}
async function download(target) {
  if (!semver.test(target.version)) throw Error('version');
  return read(
    'https://github.com/' + repo + '/releases/download/relay-v' + target.version + '/relay-app.json.gz',
    4194304,
    90000,
  );
}
module.exports = { check, latest, download };
