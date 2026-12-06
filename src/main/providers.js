'use strict';
// Server software providers: list available Minecraft versions and download the server jar.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const http = require('./http');
const { sortDesc } = require('./versions');

const SOFTWARE = {
  paper: { name: 'Paper', kind: 'plugins', description: 'Fast, stable and the most popular plugin server. Recommended.' },
  purpur: { name: 'Purpur', kind: 'plugins', description: 'Paper fork with extra gameplay settings. Runs Paper plugins.' },
  spigot: { name: 'Spigot', kind: 'plugins', description: 'The classic plugin server. Built locally with BuildTools (first build takes a few minutes).' },
  fabric: { name: 'Fabric', kind: 'mods', description: 'Lightweight mod loader. Use this for server-side mods.' },
};

const versionCache = new Map();

async function listVersions(type) {
  if (versionCache.has(type)) return versionCache.get(type);
  let versions;
  switch (type) {
    case 'paper': versions = await paperVersions(); break;
    case 'purpur': versions = await purpurVersions(); break;
    case 'spigot': versions = await spigotVersions(); break;
    case 'fabric': versions = await fabricVersions(); break;
    default: throw new Error(`Unknown server software: ${type}`);
  }
  versions = sortDesc(versions);
  if (!versions.length) throw new Error(`No versions found for ${type}`);
  versionCache.set(type, versions);
  return versions;
}

// ---------- Paper (PaperMC Fill API v3; the old v2 API was shut down) ----------
const FILL = 'https://fill.papermc.io/v3/projects/paper';

async function paperVersions() {
  const data = await http.getJson(`${FILL}/versions`);
  const list = Array.isArray(data) ? data : (data.versions || []);
  const ids = list.map((v) => (typeof v === 'string' ? v : (v.version && v.version.id) || v.id)).filter(Boolean);
  if (ids.length) return ids;
  // Older response shape: GET /projects/paper -> { versions: { "1.21": ["1.21.11", ...] } }
  const project = await http.getJson(FILL);
  return Object.values(project.versions || {}).flat();
}

/** Pick the newest STABLE build, or the newest build of any channel if there is no stable one yet. */
function pickPaperBuild(builds) {
  const sorted = [...builds].sort((a, b) => Number(b.id) - Number(a.id));
  return sorted.find((b) => String(b.channel).toUpperCase() === 'STABLE') || sorted[0];
}

async function paperDownload(version) {
  const data = await http.getJson(`${FILL}/versions/${encodeURIComponent(version)}/builds`);
  const builds = Array.isArray(data) ? data : (data.builds || []);
  const build = pickPaperBuild(builds);
  if (!build) throw new Error(`PaperMC has no builds for ${version} yet.`);
  const dl = build.downloads && (build.downloads['server:default'] || Object.values(build.downloads)[0]);
  if (!dl || !dl.url) throw new Error(`PaperMC build ${build.id} for ${version} has no server download.`);
  return {
    url: dl.url,
    name: dl.name || `paper-${version}-${build.id}.jar`,
    sha256: dl.checksums && dl.checksums.sha256,
    build: build.id,
    channel: build.channel,
  };
}

// ---------- Purpur ----------
async function purpurVersions() {
  const data = await http.getJson('https://api.purpurmc.org/v2/purpur');
  return data.versions || [];
}

async function purpurDownload(version) {
  let build = 'latest';
  try {
    const info = await http.getJson(`https://api.purpurmc.org/v2/purpur/${version}/latest`);
    if (info.build) build = info.build;
  } catch { /* ignore, use latest */ }
  return { url: `https://api.purpurmc.org/v2/purpur/${version}/${build}/download`, name: `purpur-${version}-${build}.jar`, build };
}

// ---------- Fabric ----------
async function fabricVersions() {
  const games = await http.getJson('https://meta.fabricmc.net/v2/versions/game');
  return games.filter((g) => g.stable).map((g) => g.version);
}

async function fabricDownload(version) {
  const [loaders, installers] = await Promise.all([
    http.getJson(`https://meta.fabricmc.net/v2/versions/loader/${version}`),
    http.getJson('https://meta.fabricmc.net/v2/versions/installer'),
  ]);
  const loader = (loaders.find((l) => l.loader && l.loader.stable) || loaders[0]);
  const installer = installers.find((i) => i.stable) || installers[0];
  if (!loader || !installer) throw new Error(`Fabric does not support ${version} yet`);
  const lv = loader.loader.version;
  return {
    url: `https://meta.fabricmc.net/v2/versions/loader/${version}/${lv}/${installer.version}/server/jar`,
    name: `fabric-server-${version}-loader${lv}.jar`, build: lv,
  };
}

// ---------- Spigot (BuildTools) ----------
async function spigotVersions() {
  const html = await http.getText('https://hub.spigotmc.org/versions/');
  const out = [];
  const re = /href="(\d+\.\d+(?:\.\d+)?)\.json"/g;
  let m;
  while ((m = re.exec(html))) out.push(m[1]);
  // BuildTools only supports 1.8 and newer.
  return out.filter((v) => !/^1\.[0-7](\.|$)/.test(v));
}

function runBuildTools({ javaPath, version, cacheDir, onLog }) {
  return new Promise((resolve, reject) => {
    const outDir = path.join(cacheDir, 'jars');
    fs.mkdirSync(outDir, { recursive: true });
    const args = ['-jar', 'BuildTools.jar', '--nogui', '--rev', version, '--compile', 'spigot', '--output-dir', outDir];
    onLog(`> java ${args.join(' ')}`);
    const child = spawn(javaPath, args, { cwd: cacheDir, windowsHide: true });
    const relay = (d) => d.toString().split(/\r?\n/).filter(Boolean).forEach((l) => onLog(l));
    child.stdout.on('data', relay);
    child.stderr.on('data', relay);
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code !== 0) return reject(new Error(`BuildTools exited with code ${code}. See the log above.`));
      const jar = path.join(outDir, `spigot-${version}.jar`);
      if (!fs.existsSync(jar)) return reject(new Error('BuildTools finished but spigot jar was not found.'));
      resolve(jar);
    });
  });
}

/**
 * Download (or build) the server jar into serverDir.
 * @returns {Promise<{jar:string, build:string|number}>} jar file name relative to serverDir
 */
async function install(type, version, serverDir, { onProgress = () => {}, onLog = () => {}, javaPath, cacheDir } = {}) {
  fs.mkdirSync(serverDir, { recursive: true });
  const progress = (label) => (done, total) => onProgress({ label, done, total });

  if (type === 'spigot') {
    if (!javaPath) throw new Error('Java is required to build Spigot');
    const btDir = path.join(cacheDir, 'buildtools');
    const cached = path.join(btDir, 'jars', `spigot-${version}.jar`);
    if (!fs.existsSync(cached)) {
      onLog('Downloading BuildTools...');
      await http.download(
        'https://hub.spigotmc.org/jenkins/job/BuildTools/lastSuccessfulBuild/artifact/target/BuildTools.jar',
        path.join(btDir, 'BuildTools.jar'), { onProgress: progress('BuildTools') });
      onProgress({ label: `Building Spigot ${version} (this can take 5-10 minutes)...`, done: 0, total: 0 });
      await runBuildTools({ javaPath, version, cacheDir: btDir, onLog });
    } else {
      onLog(`Using cached Spigot ${version} build.`);
    }
    const name = `spigot-${version}.jar`;
    fs.copyFileSync(cached, path.join(serverDir, name));
    return { jar: name, build: 'BuildTools' };
  }

  const info = type === 'paper' ? await paperDownload(version)
    : type === 'purpur' ? await purpurDownload(version)
      : type === 'fabric' ? await fabricDownload(version)
        : null;
  if (!info) throw new Error(`Unknown server software: ${type}`);
  if (info.channel && String(info.channel).toUpperCase() !== 'STABLE') onLog(`Note: no stable ${type} build for ${version} yet, using ${String(info.channel).toLowerCase()} build ${info.build}.`);
  onLog(`Downloading ${info.name}...`);
  await http.download(info.url, path.join(serverDir, info.name), { onProgress: progress(info.name), sha256: info.sha256 });
  return { jar: info.name, build: info.build };
}

module.exports = { SOFTWARE, listVersions, install };
