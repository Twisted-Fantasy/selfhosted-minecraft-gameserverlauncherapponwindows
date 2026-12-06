'use strict';
// Browse and install plugins/mods from Modrinth (https://modrinth.com), matched to the
// server's software and Minecraft version, including required dependencies.
const fs = require('fs');
const path = require('path');
const http = require('./http');

const API = 'https://api.modrinth.com/v2';
const INDEX_FILE = 'launcher-addons.json';

function loadersFor(software) {
  switch (software) {
    case 'paper': return ['paper', 'spigot', 'bukkit'];
    case 'purpur': return ['purpur', 'paper', 'spigot', 'bukkit'];
    case 'spigot': return ['spigot', 'bukkit'];
    case 'fabric': return ['fabric'];
    default: return [];
  }
}

function readIndex(serverDir) {
  try { return JSON.parse(fs.readFileSync(path.join(serverDir, INDEX_FILE), 'utf8')); } catch { return {}; }
}

function writeIndex(serverDir, index) {
  fs.writeFileSync(path.join(serverDir, INDEX_FILE), JSON.stringify(index, null, 2));
}

/** Project ids whose installed file still exists in the plugins/mods folder. */
function installedIds(profile) {
  const index = readIndex(profile.dir);
  const addonDir = path.join(profile.dir, profile.kind);
  return Object.keys(index).filter((id) => {
    const f = index[id].file;
    return fs.existsSync(path.join(addonDir, f)) || fs.existsSync(path.join(addonDir, `${f}.disabled`));
  });
}

async function search(profile, query = '', offset = 0) {
  const facets = [
    loadersFor(profile.software).map((l) => `categories:${l}`),
    [`versions:${profile.version}`],
  ];
  if (profile.kind === 'mods') {
    facets.push(['project_type:mod']);
    facets.push(['server_side:required', 'server_side:optional']);
  }
  const params = new URLSearchParams({
    query,
    facets: JSON.stringify(facets),
    index: query ? 'relevance' : 'downloads',
    limit: '20',
    offset: String(offset),
  });
  const data = await http.getJson(`${API}/search?${params}`);
  const installed = new Set(installedIds(profile));
  return {
    total: data.total_hits,
    offset: data.offset,
    hits: data.hits.map((h) => ({
      id: h.project_id,
      slug: h.slug,
      title: h.title,
      description: h.description,
      author: h.author,
      downloads: h.downloads,
      icon: h.icon_url,
      clientSide: h.client_side,
      serverSide: h.server_side,
      installed: installed.has(h.project_id),
    })),
  };
}

async function bestVersion(profile, projectId) {
  const params = new URLSearchParams({
    loaders: JSON.stringify(loadersFor(profile.software)),
    game_versions: JSON.stringify([profile.version]),
  });
  const versions = await http.getJson(`${API}/project/${encodeURIComponent(projectId)}/version?${params}`);
  return versions.find((v) => v.version_type === 'release') || versions[0] || null;
}

/** Install a project plus its required dependencies. Returns the list of installed titles/files. */
async function install(profile, projectId, { onLog = () => {}, onProgress = () => {} } = {}, seen = new Set()) {
  if (seen.has(projectId)) return [];
  seen.add(projectId);
  const index = readIndex(profile.dir);
  const addonDir = path.join(profile.dir, profile.kind);
  fs.mkdirSync(addonDir, { recursive: true });

  const version = await bestVersion(profile, projectId);
  if (!version) throw new Error(`No version of this project supports ${profile.software} ${profile.version}.`);
  const file = version.files.find((f) => f.primary) || version.files[0];
  if (!file) throw new Error('This project version has no downloadable file.');

  const results = [];
  const prev = index[projectId];
  if (prev && prev.versionId === version.id && fs.existsSync(path.join(addonDir, prev.file))) {
    onLog(`${file.filename} is already installed.`);
  } else {
    if (prev && prev.file !== file.filename) {
      fs.rmSync(path.join(addonDir, prev.file), { force: true });
      fs.rmSync(path.join(addonDir, `${prev.file}.disabled`), { force: true });
    }
    onLog(`Downloading ${file.filename}...`);
    await http.download(file.url, path.join(addonDir, file.filename), {
      sha1: file.hashes && file.hashes.sha1,
      onProgress: (done, total) => onProgress({ label: file.filename, done, total }),
    });
    index[projectId] = { file: file.filename, versionId: version.id, versionNumber: version.version_number, installedAt: new Date().toISOString() };
    writeIndex(profile.dir, index);
    results.push(file.filename);
  }

  for (const dep of version.dependencies || []) {
    if (dep.dependency_type !== 'required' || !dep.project_id) continue;
    if (installedIds(profile).includes(dep.project_id)) continue;
    onLog('Installing required dependency...');
    try {
      results.push(...await install(profile, dep.project_id, { onLog, onProgress }, seen));
    } catch (e) {
      onLog(`Could not install a dependency: ${e.message}`);
    }
  }
  return results;
}

module.exports = { search, install, loadersFor };
