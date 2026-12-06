const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const versions = require('../src/main/versions');
const properties = require('../src/main/properties');
const { ServerStore, sanitizeFolderName } = require('../src/main/servers');
const { ServerProcess, buildArgs } = require('../src/main/runner');
const network = require('../src/main/network');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mcsl-'));

test('version sorting and Java requirements', () => {
  assert.deepStrictEqual(versions.sortDesc(['1.21.11', '26.1.2', '1.8.9', '26.3', '26.4-pre1', '1.21', '26.2', '24w14a']),
    ['26.3', '26.2', '26.1.2', '1.21.11', '1.21', '1.8.9']);
  assert.strictEqual(versions.requiredJava('26.3'), 25);
  assert.strictEqual(versions.requiredJava('1.21.11'), 21);
  assert.strictEqual(versions.requiredJava('1.20.5'), 21);
  assert.strictEqual(versions.requiredJava('1.20.4'), 17);
  assert.strictEqual(versions.requiredJava('1.18.2'), 17);
  assert.strictEqual(versions.requiredJava('1.16.5'), 11);
  assert.strictEqual(versions.requiredJava('1.8.8'), 8);
});

test('server.properties keeps comments and order', () => {
  const dir = tmp();
  const f = path.join(dir, 'server.properties');
  fs.writeFileSync(f, '#Minecraft server properties\nmotd=Hello\nmax-players=20\nserver-port=25565\n');
  properties.update(f, { 'max-players': 50, 'white-list': true, motd: 'A: B' });
  const text = fs.readFileSync(f, 'utf8');
  assert.match(text, /^#Minecraft server properties\nmotd=A\\: B\nmax-players=50\nserver-port=25565\nwhite-list=true\n$/);
  assert.deepStrictEqual(properties.read(f), { motd: 'A: B', 'max-players': '50', 'server-port': '25565', 'white-list': 'true' });
});

test('server store: folders, config, eula, addons', () => {
  const root = tmp();
  const store = new ServerStore(root);
  assert.strictEqual(sanitizeFolderName('My: Server?'), 'My Server');
  const a = store.create({ name: 'Survival', software: 'paper', version: '26.3', port: 25570, memoryMaxMB: 6144 });
  const b = store.create({ name: 'Survival', software: 'fabric', version: '1.21.11' });
  assert.strictEqual(a.id, 'Survival');
  assert.strictEqual(b.id, 'Survival (2)');
  assert.ok(fs.existsSync(path.join(a.dir, 'plugins')));
  assert.ok(fs.existsSync(path.join(b.dir, 'mods')));
  assert.strictEqual(a.port, 25570);
  assert.strictEqual(a.memoryMaxMB, 6144);
  assert.strictEqual(b.kind, 'mods');
  assert.strictEqual(store.list().length, 2);
  assert.strictEqual(a.eulaAccepted, false);
  store.acceptEula(a.id);
  assert.strictEqual(store.get(a.id).eulaAccepted, true);

  const upd = store.update(a.id, { memoryMaxMB: 2048, memoryMinMB: 4096, port: 25580, evil: 'x' });
  assert.strictEqual(upd.memoryMinMB, 2048);
  assert.strictEqual(upd.port, 25580);
  assert.strictEqual(upd.evil, undefined);

  const jar = path.join(root, 'EssentialsX.jar');
  fs.writeFileSync(jar, 'x');
  fs.writeFileSync(path.join(root, 'readme.txt'), 'x');
  assert.deepStrictEqual(store.addAddonFiles(a.id, [jar, path.join(root, 'readme.txt')]), ['EssentialsX.jar']);
  store.toggleAddon(a.id, 'EssentialsX.jar');
  assert.deepStrictEqual(store.listAddons(a.id).map((x) => [x.name, x.enabled]), [['EssentialsX.jar', false]]);
  store.toggleAddon(a.id, 'EssentialsX.jar.disabled');
  assert.strictEqual(store.listAddons(a.id)[0].enabled, true);
  store.removeAddon(a.id, 'EssentialsX.jar');
  assert.strictEqual(store.listAddons(a.id).length, 0);

  assert.throws(() => store.dir('../outside'), /Invalid server id/);
  store.delete(b.id);
  assert.strictEqual(store.list().length, 1);
});

test('JVM args include memory, flags and nogui', () => {
  const args = buildArgs({ memoryMinMB: 1024, memoryMaxMB: 4096, jvmPreset: 'aikar', extraJvmArgs: '-Dfoo=1', jar: 'paper.jar' });
  assert.deepStrictEqual(args.slice(0, 2), ['-Xms1024M', '-Xmx4096M']);
  assert.ok(args.includes('-XX:+UseG1GC'));
  assert.ok(args.includes('-Dfoo=1'));
  assert.deepStrictEqual(args.slice(-3), ['-jar', 'paper.jar', 'nogui']);
  const plain = buildArgs({ memoryMinMB: 8000, memoryMaxMB: 2048, jvmPreset: 'none', jar: 's.jar' });
  assert.deepStrictEqual(plain, ['-Xms2048M', '-Xmx2048M', '-jar', 's.jar', 'nogui']);
});

test('runner: start, ready detection, players, commands, stop, crash restart', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp();
  // A fake "java" executable that ignores JVM flags and runs the fake server script.
  const fakeJava = path.join(dir, 'fakejava');
  fs.writeFileSync(fakeJava, `#!/bin/sh\necho "ARGS $*"\nexec "${process.execPath}" "${path.join(__dirname, 'fake-server.js')}"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'server.jar'), 'jar');
  const profile = { name: 'T', dir, jar: 'server.jar', memoryMinMB: 512, memoryMaxMB: 1024, jvmPreset: 'none', cpuPriority: 'normal', cpuCores: 0, autoRestart: false };
  const p = new ServerProcess('T');
  const lines = [];
  p.on('line', (e) => lines.push(e.line));
  const waitRunning = () => new Promise((r) => { const iv = setInterval(() => { if (p.state === 'running') { clearInterval(iv); r(); } }, 20); });

  p.start(profile, fakeJava);
  assert.strictEqual(p.state, 'starting');
  await waitRunning();
  p.command('join Steve');
  p.command('join Alex');
  p.command('leave Steve');
  await new Promise((r) => setTimeout(r, 300));
  assert.deepStrictEqual(p.status().players, ['Alex']);
  assert.ok(lines.some((l) => l.startsWith('ARGS') && l.includes('-Xmx1024M') && l.includes('-jar server.jar nogui')));
  p.stop();
  const exit = await p.waitForExit();
  assert.strictEqual(exit.crashed, false);
  assert.strictEqual(p.state, 'stopped');
  assert.deepStrictEqual(p.status().players, []);

  profile.autoRestart = true;
  p.start(profile, fakeJava);
  await waitRunning();
  p.command('crash');
  const e2 = await p.waitForExit();
  assert.strictEqual(e2.crashed, true);
  assert.ok(lines.some((l) => l.includes('Auto-restart is on')));
  p.stop(); // cancels the scheduled restart
  assert.throws(() => p.start({ ...profile, jar: 'missing.jar' }, fakeJava), /jar is missing/);
});

test('network helpers', () => {
  const ips = network.localAddresses();
  assert.ok(Array.isArray(ips));
  assert.strictEqual(network.isCgnat('100.72.1.2'), true);
  assert.strictEqual(network.isCgnat('81.2.3.4'), false);
});
