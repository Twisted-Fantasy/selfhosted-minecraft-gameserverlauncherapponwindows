'use strict';
// Server profiles. Every server lives in its own folder under the servers directory and
// keeps its launcher settings in launcher.json next to the Minecraft files.
const fs = require('fs');
const path = require('path');
const properties = require('./properties');
const { SOFTWARE } = require('./providers');

const CONFIG_FILE = 'launcher.json';

const DEFAULTS = {
  memoryMinMB: 1024,
  memoryMaxMB: 4096,
  cpuPriority: 'normal', // low | belowNormal | normal | aboveNormal | high
  cpuCores: 0, // 0 = all cores
  jvmPreset: 'aikar', // aikar | none
  extraJvmArgs: '',
  javaPath: '', // empty = automatic
  upnp: true,
  autoRestart: false,
};

function sanitizeFolderName(name) {
  const cleaned = String(name).trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/[. ]+$/g, '').slice(0, 60);
  return cleaned || 'server';
}

class ServerStore {
  constructor(serversDir) {
    this.serversDir = serversDir;
    fs.mkdirSync(serversDir, { recursive: true });
  }

  dir(id) {
    const d = path.resolve(this.serversDir, id);
    if (path.dirname(d) !== path.resolve(this.serversDir)) throw new Error('Invalid server id');
    return d;
  }

  list() {
    return fs.readdirSync(this.serversDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && fs.existsSync(path.join(this.serversDir, e.name, CONFIG_FILE)))
      .map((e) => this.get(e.name))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  get(id) {
    const dir = this.dir(id);
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, CONFIG_FILE), 'utf8'));
    const props = properties.read(path.join(dir, 'server.properties'));
    return {
      ...DEFAULTS,
      ...cfg,
      id,
      dir,
      kind: (SOFTWARE[cfg.software] || {}).kind || 'plugins',
      port: Number(props['server-port'] || cfg.port || 25565),
      eulaAccepted: this.eulaAccepted(id),
    };
  }

  /** Create a new server folder. Returns the profile (jar not yet downloaded). */
  create({ name, software, version, port = 25565, ...rest }) {
    if (!SOFTWARE[software]) throw new Error(`Unknown server software: ${software}`);
    if (!version) throw new Error('Pick a Minecraft version');
    let id = sanitizeFolderName(name);
    let n = 2;
    while (fs.existsSync(path.join(this.serversDir, id))) id = `${sanitizeFolderName(name)} (${n++})`;
    const dir = path.join(this.serversDir, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(path.join(dir, SOFTWARE[software].kind), { recursive: true });
    const cfg = { ...DEFAULTS, ...pick(rest, Object.keys(DEFAULTS)), name: String(name).trim() || id, software, version, jar: null, createdAt: new Date().toISOString() };
    fs.writeFileSync(path.join(dir, CONFIG_FILE), JSON.stringify(cfg, null, 2));
    properties.update(path.join(dir, 'server.properties'), {
      'server-port': port,
      motd: `${cfg.name} - hosted with MC Server Launcher`,
    });
    return this.get(id);
  }

  update(id, changes) {
    const dir = this.dir(id);
    const file = path.join(dir, CONFIG_FILE);
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
    const allowed = [...Object.keys(DEFAULTS), 'name', 'jar', 'build', 'version', 'software'];
    Object.assign(cfg, pick(changes, allowed));
    if (cfg.memoryMinMB > cfg.memoryMaxMB) cfg.memoryMinMB = cfg.memoryMaxMB;
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
    if (changes.port) properties.update(path.join(dir, 'server.properties'), { 'server-port': changes.port });
    return this.get(id);
  }

  delete(id) {
    fs.rmSync(this.dir(id), { recursive: true, force: true });
  }

  eulaAccepted(id) {
    const f = path.join(this.dir(id), 'eula.txt');
    return fs.existsSync(f) && /eula\s*=\s*true/i.test(fs.readFileSync(f, 'utf8'));
  }

  acceptEula(id) {
    fs.writeFileSync(path.join(this.dir(id), 'eula.txt'),
      `# Accepted via MC Server Launcher on ${new Date().toISOString()}\n# https://aka.ms/MinecraftEULA\neula=true\n`);
  }

  getProperties(id) {
    return properties.read(path.join(this.dir(id), 'server.properties'));
  }

  setProperties(id, updates) {
    properties.update(path.join(this.dir(id), 'server.properties'), updates);
    return this.getProperties(id);
  }

  // ---------- plugins / mods ----------
  addonDir(id) {
    const s = this.get(id);
    const d = path.join(s.dir, s.kind);
    fs.mkdirSync(d, { recursive: true });
    return d;
  }

  listAddons(id) {
    const d = this.addonDir(id);
    return fs.readdirSync(d)
      .filter((f) => /\.jar(\.disabled)?$/i.test(f))
      .map((f) => {
        const st = fs.statSync(path.join(d, f));
        return { file: f, name: f.replace(/\.disabled$/i, ''), enabled: !/\.disabled$/i.test(f), size: st.size, modified: st.mtimeMs };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  addAddonFiles(id, filePaths) {
    const d = this.addonDir(id);
    const added = [];
    for (const src of filePaths) {
      if (!/\.jar$/i.test(src)) continue;
      const dest = path.join(d, path.basename(src));
      fs.copyFileSync(src, dest);
      added.push(path.basename(src));
    }
    return added;
  }

  toggleAddon(id, file) {
    const d = this.addonDir(id);
    const src = path.join(d, path.basename(file));
    const dest = /\.disabled$/i.test(file) ? src.replace(/\.disabled$/i, '') : `${src}.disabled`;
    fs.renameSync(src, dest);
  }

  removeAddon(id, file) {
    fs.rmSync(path.join(this.addonDir(id), path.basename(file)), { force: true });
  }
}

function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
}

module.exports = { ServerStore, DEFAULTS, sanitizeFolderName };
