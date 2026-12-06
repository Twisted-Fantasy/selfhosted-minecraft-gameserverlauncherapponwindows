'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const providers = require('./providers');
const java = require('./java');
const network = require('./network');
const modrinth = require('./modrinth');
const { requiredJava } = require('./versions');
const { ServerStore } = require('./servers');
const { ServerProcess } = require('./runner');

let win = null;
let store = null;
const processes = new Map(); // id -> ServerProcess
const upnpMapped = new Map(); // id -> port

const userData = () => app.getPath('userData');
const settingsFile = () => path.join(userData(), 'settings.json');
const runtimesDir = () => path.join(userData(), 'runtimes');
const cacheDir = () => path.join(userData(), 'cache');

function loadSettings() {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { /* first run */ }
  if (!s.serversDir) s.serversDir = path.join(app.getPath('documents'), 'MC Server Launcher', 'servers');
  return s;
}

function saveSettings(s) {
  fs.mkdirSync(userData(), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2));
}

let settings;

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function taskReporter(taskId) {
  return {
    onProgress: (p) => send('task:progress', { taskId, ...p }),
    onLog: (line) => send('task:log', { taskId, line }),
  };
}

function proc(id) {
  if (!processes.has(id)) {
    const p = new ServerProcess(id);
    p.on('line', (entry) => send('server:line', { id, entry }));
    p.on('status', (status) => send('server:status', status));
    p.on('exit', () => {
      const port = upnpMapped.get(id);
      if (port) network.upnpUnmap(port).catch(() => {}).finally(() => upnpMapped.delete(id));
    });
    processes.set(id, p);
  }
  return processes.get(id);
}

function withStatus(profile) {
  const p = processes.get(profile.id);
  return { ...profile, status: p ? p.status() : { id: profile.id, state: 'stopped', players: [] } };
}

async function javaFor(profile, reporter) {
  if (profile.javaPath) return profile.javaPath;
  return java.ensureJava(requiredJava(profile.version), runtimesDir(), reporter);
}

async function installJar(id, taskId) {
  const reporter = taskReporter(taskId);
  let profile = store.get(id);
  const javaPath = profile.software === 'spigot' ? await javaFor(profile, reporter) : null;
  const result = await providers.install(profile.software, profile.version, profile.dir, {
    ...reporter, javaPath, cacheDir: cacheDir(),
  });
  // Remove the previous jar when switching version/build.
  if (profile.jar && profile.jar !== result.jar) fs.rmSync(path.join(profile.dir, profile.jar), { force: true });
  profile = store.update(id, { jar: result.jar, build: result.build });
  if (profile.software === 'fabric') {
    reporter.onLog('Installing Fabric API (needed by most Fabric mods)...');
    try { await modrinth.install(profile, 'P7dR8mSH', reporter); } catch (e) { reporter.onLog(`Fabric API not installed: ${e.message}`); }
  }
  // Pre-download Java so the first start is quick.
  await javaFor(profile, reporter);
  return withStatus(store.get(id));
}

function registerIpc() {
  const handle = (ch, fn) => ipcMain.handle(ch, async (_e, ...args) => {
    try { return { ok: true, data: await fn(...args) }; } catch (err) { return { ok: false, error: err.message || String(err) }; }
  });

  handle('app:info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    totalMemMB: Math.floor(os.totalmem() / 1048576),
    freeMemMB: Math.floor(os.freemem() / 1048576),
    cpuThreads: os.cpus().length,
    cpuModel: (os.cpus()[0] || {}).model,
    serversDir: settings.serversDir,
    runtimes: java.installedRuntimes(runtimesDir()).map((r) => r.feature),
  }));

  handle('app:chooseServersDir', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose where to keep your servers', properties: ['openDirectory', 'createDirectory'], defaultPath: settings.serversDir });
    if (r.canceled || !r.filePaths[0]) return settings.serversDir;
    if ([...processes.values()].some((p) => p.child)) throw new Error('Stop all servers before changing the servers folder.');
    settings.serversDir = r.filePaths[0];
    saveSettings(settings);
    store = new ServerStore(settings.serversDir);
    processes.clear();
    return settings.serversDir;
  });

  handle('app:openUrl', (url) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
  });

  handle('software:list', () => providers.SOFTWARE);
  handle('versions:list', (type) => providers.listVersions(type));

  handle('servers:list', () => store.list().map(withStatus));
  handle('servers:get', (id) => withStatus(store.get(id)));

  handle('servers:create', async (opts, taskId) => {
    const profile = store.create(opts);
    if (opts.acceptEula) store.acceptEula(profile.id);
    try {
      return await installJar(profile.id, taskId);
    } catch (e) {
      // Keep the folder so the user can retry with "Reinstall server jar".
      throw new Error(`Server folder created, but setup failed: ${e.message}`);
    }
  });

  handle('servers:installJar', (id, taskId) => installJar(id, taskId));

  handle('servers:update', (id, changes) => {
    const before = store.get(id);
    const after = store.update(id, changes);
    return { profile: withStatus(after), needsReinstall: before.version !== after.version || before.software !== after.software };
  });

  handle('servers:delete', (id) => {
    const p = processes.get(id);
    if (p && p.child) throw new Error('Stop the server before deleting it.');
    store.delete(id);
    processes.delete(id);
  });

  handle('servers:openFolder', (id) => shell.openPath(store.dir(id)));
  handle('servers:acceptEula', (id) => store.acceptEula(id));

  handle('servers:start', async (id, taskId) => {
    const profile = store.get(id);
    if (!profile.eulaAccepted) throw new Error('EULA_REQUIRED');
    const reporter = taskReporter(taskId);
    const javaPath = await javaFor(profile, reporter);
    const p = proc(id);
    p.start(profile, javaPath);
    if (profile.upnp) {
      network.upnpMap(profile.port, `Minecraft - ${profile.name}`)
        .then((r) => {
          upnpMapped.set(id, profile.port);
          p.pushLine(`[Launcher] Router port ${profile.port} opened automatically (UPnP)${r.externalIp ? `. Public IP: ${r.externalIp}` : ''}.`, 'sys');
          if (network.isCgnat(r.externalIp)) p.pushLine('[Launcher] Warning: your router has a private WAN address (CGNAT). Friends outside your network may not be able to join; see the Network tab.', 'sys');
        })
        .catch((e) => p.pushLine(`[Launcher] Automatic port forwarding failed: ${e.message}`, 'sys'));
    }
    return p.status();
  });

  handle('servers:stop', (id) => proc(id).stop());
  handle('servers:kill', (id) => proc(id).kill());
  handle('servers:restart', async (id, taskId) => {
    const p = proc(id);
    if (p.child) { p.stop(); await p.waitForExit(); }
    const profile = store.get(id);
    p.start(profile, await javaFor(profile, taskReporter(taskId)));
    return p.status();
  });
  handle('servers:command', (id, cmd) => proc(id).command(cmd));
  handle('servers:log', (id) => (processes.get(id) ? processes.get(id).log : []));

  handle('props:get', (id) => store.getProperties(id));
  handle('props:set', (id, updates) => store.setProperties(id, updates));

  handle('addons:list', (id) => store.listAddons(id));
  handle('addons:add', (id, paths) => store.addAddonFiles(id, paths));
  handle('addons:pick', async (id) => {
    const profile = store.get(id);
    const r = await dialog.showOpenDialog(win, {
      title: `Add ${profile.kind === 'mods' ? 'mods' : 'plugins'} (.jar)`,
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Java archives', extensions: ['jar'] }],
    });
    return r.canceled ? [] : store.addAddonFiles(id, r.filePaths);
  });
  handle('addons:toggle', (id, file) => store.toggleAddon(id, file));
  handle('addons:remove', (id, file) => store.removeAddon(id, file));
  handle('addons:openFolder', (id) => shell.openPath(store.addonDir(id)));

  handle('modrinth:search', (id, query, offset) => modrinth.search(store.get(id), query, offset));
  handle('modrinth:install', (id, projectId, taskId) => modrinth.install(store.get(id), projectId, taskReporter(taskId)));

  handle('net:info', async (id) => {
    const profile = store.get(id);
    return {
      port: profile.port,
      local: network.localAddresses(),
      publicIp: await network.publicIp(),
      upnpMapped: upnpMapped.has(id),
      firewall: await network.firewallRuleExists(profile.port),
    };
  });
  handle('net:upnp', async (id) => {
    const profile = store.get(id);
    const r = await network.upnpMap(profile.port, `Minecraft - ${profile.name}`);
    upnpMapped.set(id, profile.port);
    return { ...r, cgnat: network.isCgnat(r.externalIp) };
  });
  handle('net:firewall', (port) => network.addFirewallRule(port));
  handle('net:check', (port) => network.checkPort(port));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 980,
    minHeight: 640,
    title: 'MC Server Launcher',
    backgroundColor: '#14171c',
    icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  win.on('close', async (e) => {
    const running = [...processes.values()].filter((p) => p.child);
    if (!running.length || win.forceClose) return;
    e.preventDefault();
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      buttons: ['Stop servers and quit', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      message: `${running.length} server(s) still running.`,
      detail: 'They will be stopped safely (worlds are saved) before the launcher closes.',
    });
    if (response !== 0) return;
    running.forEach((p) => p.stop());
    await Promise.race([Promise.all(running.map((p) => p.waitForExit())), new Promise((r) => setTimeout(r, 70000))]);
    await Promise.all([...upnpMapped.values()].map((port) => network.upnpUnmap(port).catch(() => {})));
    win.forceClose = true;
    win.close();
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    settings = loadSettings();
    saveSettings(settings);
    store = new ServerStore(settings.serversDir);
    registerIpc();
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
}
