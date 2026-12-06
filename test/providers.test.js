const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const sha = (alg, s) => crypto.createHash(alg).update(s).digest('hex');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mcsl-p-'));

let routes = {};
const calls = [];
global.fetch = async (url) => {
  calls.push(String(url));
  const key = Object.keys(routes).find((k) => String(url).startsWith(k));
  if (!key) return new Response('not found', { status: 404 });
  const v = routes[key];
  if (v instanceof Error) throw v;
  const body = typeof v === 'string' ? v : JSON.stringify(v);
  return new Response(body, { status: 200, headers: { 'content-length': String(Buffer.byteLength(body)) } });
};

const providers = require('../src/main/providers');
const modrinth = require('../src/main/modrinth');

test('Paper via Fill v3', async () => {
  routes = {
    'https://fill.papermc.io/v3/projects/paper/versions/26.3/builds': [
      { id: 40, channel: 'STABLE', downloads: { 'server:default': { name: 'paper-26.3-40.jar', url: 'https://fill-data.papermc.io/v1/objects/old/paper-26.3-40.jar' } } },
      { id: 43, channel: 'BETA', downloads: { 'server:default': { name: 'paper-26.3-43.jar', url: 'https://fill-data.papermc.io/v1/objects/beta/paper-26.3-43.jar' } } },
      { id: 42, channel: 'STABLE', downloads: { 'server:default': { name: 'paper-26.3-42.jar', checksums: { sha256: sha('sha256', 'PAPERJAR') }, size: 8, url: 'https://fill-data.papermc.io/v1/objects/abc/paper-26.3-42.jar' } } },
    ],
    'https://fill.papermc.io/v3/projects/paper/versions/26.4/builds': [
      { id: 3, channel: 'ALPHA', downloads: { 'server:default': { name: 'paper-26.4-3.jar', url: 'https://fill-data.papermc.io/v1/objects/a/paper-26.4-3.jar' } } },
    ],
    'https://fill.papermc.io/v3/projects/paper/versions': { versions: [
      { version: { id: '26.3' } }, { version: { id: '26.3-rc1' } }, { version: { id: '1.21.11' } }, { version: { id: '1.21.10' } },
    ] },
    'https://fill-data.papermc.io/v1/objects/abc/paper-26.3-42.jar': 'PAPERJAR',
    'https://fill-data.papermc.io/v1/objects/a/paper-26.4-3.jar': 'ALPHAJAR',
  };
  assert.deepStrictEqual(await providers.listVersions('paper'), ['26.3', '1.21.11', '1.21.10']);
  const dir = tmp();
  const progress = [];
  const r = await providers.install('paper', '26.3', dir, { onProgress: (p) => progress.push(p) });
  assert.deepStrictEqual(r, { jar: 'paper-26.3-42.jar', build: 42 });
  assert.strictEqual(fs.readFileSync(path.join(dir, r.jar), 'utf8'), 'PAPERJAR');
  assert.ok(progress.length > 0);
  assert.ok(!calls.some((c) => c.includes('api.papermc.io')), 'must not call the shut-down v2 API');
  // No stable build yet: falls back to the newest build and says so.
  const logs = [];
  const r2 = await providers.install('paper', '26.4', tmp(), { onLog: (l) => logs.push(l) });
  assert.strictEqual(r2.jar, 'paper-26.4-3.jar');
  assert.ok(logs.some((l) => l.includes('alpha build 3')));
});

test('Paper checksum mismatch is rejected and leaves no file', async () => {
  routes['https://fill-data.papermc.io/v1/objects/abc/paper-26.3-42.jar'] = 'TAMPERED';
  const dir = tmp();
  await assert.rejects(providers.install('paper', '26.3', dir), /Checksum mismatch/);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test('Paper reports a clear error when a version has no builds', async () => {
  routes = { 'https://fill.papermc.io/v3/projects/paper/versions/9.9/builds': [] };
  await assert.rejects(providers.install('paper', '9.9', tmp()), /no builds for 9\.9/);
});

test('Purpur', async () => {
  routes = {
    'https://api.purpurmc.org/v2/purpur/26.3/latest/download': 'nope',
    'https://api.purpurmc.org/v2/purpur/26.3/2500/download': 'PURPUR',
    'https://api.purpurmc.org/v2/purpur/26.3/latest': { build: '2500' },
    'https://api.purpurmc.org/v2/purpur': { versions: ['1.21.10', '1.21.11', '26.2', '26.3'] },
  };
  assert.deepStrictEqual(await providers.listVersions('purpur'), ['26.3', '26.2', '1.21.11', '1.21.10']);
  const dir = tmp();
  const r = await providers.install('purpur', '26.3', dir);
  assert.strictEqual(r.jar, 'purpur-26.3-2500.jar');
  assert.strictEqual(fs.readFileSync(path.join(dir, r.jar), 'utf8'), 'PURPUR');
});

test('Fabric', async () => {
  routes = {
    'https://meta.fabricmc.net/v2/versions/loader/26.3/0.18.2/1.1.0/server/jar': 'FABRIC',
    'https://meta.fabricmc.net/v2/versions/loader/26.3': [{ loader: { version: '0.18.3-beta', stable: false } }, { loader: { version: '0.18.2', stable: true } }],
    'https://meta.fabricmc.net/v2/versions/installer': [{ version: '1.1.0', stable: true }],
    'https://meta.fabricmc.net/v2/versions/game': [{ version: '26.4-pre1', stable: false }, { version: '26.3', stable: true }, { version: '1.21.11', stable: true }],
  };
  assert.deepStrictEqual(await providers.listVersions('fabric'), ['26.3', '1.21.11']);
  const dir = tmp();
  const r = await providers.install('fabric', '26.3', dir);
  assert.strictEqual(r.jar, 'fabric-server-26.3-loader0.18.2.jar');
});

test('Spigot version list from hub listing', async () => {
  routes = { 'https://hub.spigotmc.org/versions/': '<a href="1.7.10.json">x</a><a href="1.8.8.json">x</a><a href="1.21.11.json">x</a><a href="26.3.json">x</a><a href="latest.json">x</a><a href="3712.json">x</a>' };
  const v = await providers.listVersions('spigot');
  assert.deepStrictEqual(v, ['26.3', '1.21.11', '1.8.8']);
});

test('Modrinth search builds the right facets and install pulls dependencies', async () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'plugins'));
  const profile = { dir, kind: 'plugins', software: 'paper', version: '26.3' };
  routes = {
    'https://api.modrinth.com/v2/search': { total_hits: 1, offset: 0, hits: [{ project_id: 'ESS', slug: 'essentialsx', title: 'EssentialsX', description: 'd', author: 'a', downloads: 5, icon_url: null }] },
    'https://api.modrinth.com/v2/project/ESS/version': [
      { id: 'v2', version_type: 'beta', files: [], dependencies: [] },
      { id: 'v1', version_type: 'release', version_number: '2.21', files: [{ primary: true, filename: 'EssentialsX-2.21.jar', url: 'https://cdn.modrinth.com/ess.jar', hashes: { sha1: sha('sha1', 'ESSJAR') } }],
        dependencies: [{ dependency_type: 'required', project_id: 'VAULT' }, { dependency_type: 'optional', project_id: 'OPT' }] },
    ],
    'https://api.modrinth.com/v2/project/VAULT/version': [
      { id: 'vv', version_type: 'release', files: [{ primary: true, filename: 'Vault.jar', url: 'https://cdn.modrinth.com/vault.jar', hashes: { sha1: sha('sha1', 'VAULTJAR') } }], dependencies: [] },
    ],
    'https://cdn.modrinth.com/ess.jar': 'ESSJAR',
    'https://cdn.modrinth.com/vault.jar': 'VAULTJAR',
  };
  calls.length = 0;
  const res = await modrinth.search(profile, 'ess', 0);
  const url = new URL(calls[0]);
  assert.deepStrictEqual(JSON.parse(url.searchParams.get('facets')), [['categories:paper', 'categories:spigot', 'categories:bukkit'], ['versions:26.3']]);
  assert.strictEqual(res.hits[0].installed, false);

  const installed = await modrinth.install(profile, 'ESS');
  assert.deepStrictEqual(installed, ['EssentialsX-2.21.jar', 'Vault.jar']);
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'plugins')).sort(), ['EssentialsX-2.21.jar', 'Vault.jar']);
  assert.ok(!calls.some((c) => c.includes('/project/OPT/')));
  const res2 = await modrinth.search(profile, 'ess', 0);
  assert.strictEqual(res2.hits[0].installed, true);
  // Reinstalling the same version is a no-op
  assert.deepStrictEqual(await modrinth.install(profile, 'ESS'), []);
});

test('Modrinth facets for Fabric servers require server-side mods', async () => {
  const profile = { dir: tmp(), kind: 'mods', software: 'fabric', version: '1.21.11' };
  routes = { 'https://api.modrinth.com/v2/search': { total_hits: 0, offset: 0, hits: [] } };
  calls.length = 0;
  await modrinth.search(profile, '', 0);
  const u = new URL(calls[0]);
  assert.deepStrictEqual(JSON.parse(u.searchParams.get('facets')), [['categories:fabric'], ['versions:1.21.11'], ['project_type:mod'], ['server_side:required', 'server_side:optional']]);
  assert.strictEqual(u.searchParams.get('index'), 'downloads');
});
