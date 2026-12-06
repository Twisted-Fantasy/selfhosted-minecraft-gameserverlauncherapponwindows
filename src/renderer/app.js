'use strict';
/* global api */
const $ = (id) => document.getElementById(id);
const qsa = (sel, root = document) => [...root.querySelectorAll(sel)];

/** Tiny element builder: h('div', {class:'x', onclick}, 'text', child) */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

const state = {
  info: null,
  software: {},
  servers: [],
  selected: null,
  tab: 'console',
  versionCache: {},
  netInfo: null,
  mr: { query: '', offset: 0, total: 0 },
};

let taskSeq = 0;
const taskHandlers = new Map();
const newTaskId = () => `t${Date.now()}-${++taskSeq}`;

function toast(msg, type = '') {
  const el = h('div', { class: `toast ${type}` }, msg);
  $('toast').append(el);
  setTimeout(() => el.remove(), type === 'error' ? 6000 : 3000);
}

const fmtMB = (mb) => (mb >= 1024 ? `${(mb / 1024).toFixed(mb % 1024 ? 1 : 0)} GB` : `${mb} MB`);
const fmtBytes = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const fmtNum = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));
const current = () => state.servers.find((s) => s.id === state.selected);
const addr = (ip, port) => (ip ? (Number(port) === 25565 ? ip : `${ip}:${port}`) : '—');

// ------------------------------------------------------------------ tasks (progress dialogs)
function runTask(title, fn) {
  const taskId = newTaskId();
  const dlg = $('dlg-task');
  $('task-title').textContent = title;
  $('task-label').textContent = 'Starting…';
  $('task-log').textContent = '';
  $('task-error').textContent = '';
  $('task-close').disabled = true;
  setBar($('task-bar'), 0, 0);
  dlg.showModal();
  taskHandlers.set(taskId, {
    progress: (p) => { $('task-label').textContent = progressText(p); setBar($('task-bar'), p.done, p.total); },
    log: (line) => appendTaskLog($('task-log'), line),
  });
  return fn(taskId)
    .then((r) => { dlg.close(); return r; })
    .catch((e) => {
      $('task-error').textContent = e.message;
      $('task-close').disabled = false;
      setBar($('task-bar'), 0, 1);
      throw e;
    })
    .finally(() => taskHandlers.delete(taskId));
}
$('task-close').onclick = () => $('dlg-task').close();

function progressText(p) {
  if (!p.total) return p.label;
  return `${p.label} — ${fmtBytes(p.done)} / ${fmtBytes(p.total)}`;
}
function setBar(bar, done, total) {
  bar.classList.toggle('indeterminate', !total);
  bar.style.width = total ? `${Math.round((done / total) * 100)}%` : '';
}
function appendTaskLog(pre, line) {
  pre.textContent += `${line}\n`;
  if (pre.textContent.length > 20000) pre.textContent = pre.textContent.slice(-15000);
  pre.scrollTop = pre.scrollHeight;
}

api.onTaskProgress((p) => { const t = taskHandlers.get(p.taskId); if (t) t.progress(p); });
api.onTaskLog((p) => { const t = taskHandlers.get(p.taskId); if (t) t.log(p.line); });

// ------------------------------------------------------------------ init
async function init() {
  state.info = await api.invoke('app:info');
  state.software = await api.invoke('software:list');
  $('sys-info').textContent = `${fmtMB(state.info.totalMemMB)} RAM · ${state.info.cpuThreads} CPU threads`;
  await refreshServers();
  if (state.servers[0]) select(state.servers[0].id);
}

async function refreshServers() {
  state.servers = await api.invoke('servers:list');
  renderSidebar();
  if (state.selected && !current()) { state.selected = null; }
  $('empty-state').hidden = !!state.selected;
  $('server-view').hidden = !state.selected;
}

function renderSidebar() {
  const list = $('server-list');
  list.replaceChildren(...state.servers.map((s) => h('div', {
    class: `server-item ${s.id === state.selected ? 'active' : ''}`,
    onclick: () => select(s.id),
  },
  h('span', { class: `sdot ${s.status.state}` }),
  h('div', { class: 'meta' },
    h('div', { class: 'title' }, s.name),
    h('div', { class: 'sub' }, `${(state.software[s.software] || {}).name || s.software} ${s.version}${s.status.state === 'running' ? ` · ${s.status.players.length} online` : ''}`)))));
  if (!state.servers.length) list.append(h('div', { class: 'hint', style: 'padding:8px' }, 'No servers yet.'));
}

async function select(id) {
  state.selected = id;
  state.netInfo = null;
  state.mr = { query: '', offset: 0, total: 0 };
  $('mr-query').value = '';
  $('mr-results').replaceChildren();
  $('empty-state').hidden = true;
  $('server-view').hidden = false;
  renderSidebar();
  renderHeader();
  const log = await api.invoke('servers:log', id);
  const c = $('console');
  c.replaceChildren();
  if (!log.length) c.append(h('div', { class: 'sys' }, 'Server is not running. Press Start to launch it.'));
  log.forEach(appendLine);
  c.scrollTop = c.scrollHeight;
  loadTab();
  loadNetInfo();
}

// ------------------------------------------------------------------ header
function renderHeader() {
  const s = current();
  if (!s) return;
  const st = s.status;
  $('sv-name').textContent = s.name;
  $('sv-software').textContent = (state.software[s.software] || {}).name || s.software;
  $('sv-version').textContent = `Minecraft ${s.version}`;
  const pill = $('sv-state');
  pill.className = `pill ${st.state}`;
  pill.textContent = { stopped: 'Stopped', starting: 'Starting…', running: 'Running', stopping: 'Stopping…' }[st.state];
  const busy = st.state !== 'stopped';
  $('btn-start').disabled = busy;
  $('btn-stop').disabled = !busy;
  $('btn-restart').disabled = st.state !== 'running';
  $('btn-stop').textContent = st.state === 'stopping' ? '✖ Force stop' : '■ Stop';
  $('st-cpu').textContent = st.stats ? `${st.stats.cpu}%` : '–';
  $('st-ram').textContent = st.stats ? `${fmtMB(st.stats.memoryMB)} / ${fmtMB(s.memoryMaxMB)}` : `– / ${fmtMB(s.memoryMaxMB)}`;
  $('st-players').textContent = st.players.length;
  $('tab-addons-btn').textContent = s.kind === 'mods' ? 'Mods' : 'Plugins';
  $('players-row').replaceChildren(...st.players.map((p) => h('span', { class: 'player' }, p,
    h('button', { class: 'icon-btn', title: `Kick ${p}`, onclick: () => sendCommand(`kick ${p}`) }, '✕'))));
  renderAddress();
}

function renderAddress() {
  const s = current();
  const n = state.netInfo;
  const port = s ? s.port : 25565;
  const local = n && n.local[0] ? n.local[0].address : null;
  $('ip-public').textContent = n ? addr(n.publicIp, port) || 'unavailable' : 'detecting…';
  $('ip-local').textContent = n ? addr(local, port) : '…';
  $('ip-self').textContent = addr('localhost', port);
  $('net-public').textContent = n ? (n.publicIp ? `${n.publicIp}:${port}` : 'Could not detect (offline?)') : '…';
  $('net-local').textContent = local ? `${local}:${port}` : '…';
  $('net-port').textContent = port;
  qsa('.port-ref').forEach((e) => { e.textContent = port; });
  qsa('.lan-ref').forEach((e) => { e.textContent = local || "this PC's LAN IP"; });
  $('net-other-ips').textContent = n && n.local.length > 1 ? `Other adapters: ${n.local.slice(1).map((l) => `${l.address} (${l.name})`).join(', ')}` : '';
}

async function loadNetInfo() {
  const id = state.selected;
  try {
    const info = await api.invoke('net:info', id);
    if (state.selected !== id) return;
    state.netInfo = info;
    renderAddress();
    $('dot-fw').className = `dot ${info.firewall ? 'ok' : 'warn'}`;
    $('btn-fw').textContent = info.firewall ? 'Allowed ✓' : 'Allow';
    $('btn-fw').disabled = info.firewall;
    $('dot-upnp').className = `dot ${info.upnpMapped ? 'ok' : ''}`;
  } catch (e) { toast(e.message, 'error'); }
}

qsa('[data-copy]').forEach((b) => {
  b.addEventListener('click', () => {
    const text = $(b.dataset.copy).textContent;
    navigator.clipboard.writeText(text).then(() => toast(`Copied ${text}`));
  });
});

// ------------------------------------------------------------------ events from main
api.onStatus((status) => {
  const s = state.servers.find((x) => x.id === status.id);
  if (!s) return;
  const changed = s.status.state !== status.state || s.status.players.length !== status.players.length;
  s.status = status;
  if (changed) renderSidebar();
  if (status.id === state.selected) renderHeader();
});

api.onLine(({ id, entry }) => { if (id === state.selected) appendLine(entry); });

function appendLine(entry) {
  const c = $('console');
  const nearBottom = c.scrollHeight - c.scrollTop - c.clientHeight < 60;
  let cls = entry.stream === 'sys' ? 'sys' : entry.stream === 'cmd' ? 'cmd' : '';
  if (!cls && /\b(ERROR|SEVERE|FATAL)\b|Exception/.test(entry.line)) cls = 'err';
  else if (!cls && /\bWARN(ING)?\b/.test(entry.line)) cls = 'warn';
  c.append(h('div', { class: cls }, entry.line));
  while (c.childElementCount > 2000) c.firstChild.remove();
  if (nearBottom) c.scrollTop = c.scrollHeight;
}

// ------------------------------------------------------------------ controls
$('btn-start').onclick = () => startServer();
async function startServer() {
  const s = current();
  if (!s) return;
  const taskId = newTaskId();
  let dialogOpen = false;
  taskHandlers.set(taskId, {
    progress: (p) => {
      if (!dialogOpen) {
        dialogOpen = true;
        $('task-title').textContent = 'Preparing Java…';
        $('task-log').textContent = ''; $('task-error').textContent = ''; $('task-close').disabled = true;
        $('dlg-task').showModal();
      }
      $('task-label').textContent = progressText(p); setBar($('task-bar'), p.done, p.total);
    },
    log: (line) => appendTaskLog($('task-log'), line),
  });
  try {
    await api.invoke('servers:start', s.id, taskId);
    if (dialogOpen) $('dlg-task').close();
    switchTab('console');
  } catch (e) {
    if (dialogOpen) $('dlg-task').close();
    if (e.message === 'EULA_REQUIRED') {
      if (confirm('To run a Minecraft server you must accept the Minecraft EULA (https://aka.ms/MinecraftEULA).\n\nDo you accept it?')) {
        await api.invoke('servers:acceptEula', s.id);
        return startServer();
      }
    } else toast(e.message, 'error');
  } finally { taskHandlers.delete(taskId); }
}

$('btn-stop').onclick = async () => {
  const s = current();
  try { await api.invoke(s.status.state === 'stopping' ? 'servers:kill' : 'servers:stop', s.id); } catch (e) { toast(e.message, 'error'); }
};
$('btn-restart').onclick = async () => {
  try { await api.invoke('servers:restart', current().id, newTaskId()); } catch (e) { toast(e.message, 'error'); }
};
$('btn-folder').onclick = () => api.invoke('servers:openFolder', current().id);

const history = [];
let histPos = 0;
$('console-form').onsubmit = (e) => {
  e.preventDefault();
  const cmd = $('console-cmd').value.trim().replace(/^\//, '');
  if (!cmd) return;
  history.push(cmd); histPos = history.length;
  $('console-cmd').value = '';
  sendCommand(cmd);
};
$('console-cmd').onkeydown = (e) => {
  if (e.key === 'ArrowUp' && histPos > 0) { $('console-cmd').value = history[--histPos]; e.preventDefault(); }
  if (e.key === 'ArrowDown') { histPos = Math.min(history.length, histPos + 1); $('console-cmd').value = history[histPos] || ''; e.preventDefault(); }
};
async function sendCommand(cmd) {
  try { await api.invoke('servers:command', current().id, cmd); } catch (e) { toast(e.message, 'error'); }
}

// ------------------------------------------------------------------ tabs
qsa('#tabs button').forEach((b) => { b.onclick = () => switchTab(b.dataset.tab); });
function switchTab(tab) {
  state.tab = tab;
  qsa('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  qsa('.tab').forEach((t) => { t.hidden = t.dataset.tab !== tab; });
  loadTab();
}
function loadTab() {
  if (!current()) return;
  if (state.tab === 'addons') loadAddons();
  if (state.tab === 'resources') loadResources();
  if (state.tab === 'settings') loadSettings();
  if (state.tab === 'network') { renderNetworkTab(); loadNetInfo(); }
}

// ------------------------------------------------------------------ plugins / mods
async function loadAddons() {
  const s = current();
  const word = s.kind === 'mods' ? 'mods' : 'plugins';
  $('addons-installed-title').textContent = `Installed ${word}`;
  $('mr-filter').textContent = `${state.software[s.software].name} · ${s.version}`;
  $('mr-query').placeholder = s.kind === 'mods' ? 'Search mods (e.g. Lithium, Chunky, Simple Voice Chat)…' : 'Search plugins (e.g. EssentialsX, LuckPerms, WorldEdit)…';
  const addons = await api.invoke('addons:list', s.id);
  $('addon-list').replaceChildren(...addons.map((a) => h('div', { class: `addon ${a.enabled ? '' : 'disabled'}` },
    h('input', { type: 'checkbox', checked: a.enabled, title: a.enabled ? 'Disable' : 'Enable', onchange: () => addonAction('addons:toggle', a.file) }),
    h('span', { class: 'name', title: a.name }, a.name),
    h('span', { class: 'hint' }, fmtBytes(a.size)),
    h('button', { class: 'icon-btn', title: 'Remove', onclick: () => { if (confirm(`Remove ${a.name}?`)) addonAction('addons:remove', a.file); } }, '🗑'))));
  if (!addons.length) $('addon-list').append(h('div', { class: 'hint' }, `No ${word} installed yet. Search Modrinth on the right, or drop .jar files above.`));
  $('addons-hint').textContent = s.status.state === 'stopped' ? `Start the server to load your ${word}.` : `Restart the server to apply ${word} changes.`;
  if (!$('mr-results').childElementCount) searchModrinth(true);
}
async function addonAction(ch, file) {
  try { await api.invoke(ch, current().id, file); } catch (e) { toast(e.message, 'error'); }
  loadAddons();
}
$('btn-addon-add').onclick = async () => {
  const added = await api.invoke('addons:pick', current().id);
  if (added.length) { toast(`Added ${added.length} file(s)`); loadAddons(); }
};
$('btn-addon-folder').onclick = () => api.invoke('addons:openFolder', current().id);

const dz = $('dropzone');
['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, () => dz.classList.remove('over')));
dz.addEventListener('drop', async (e) => {
  e.preventDefault();
  const paths = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter((p) => /\.jar$/i.test(p));
  if (!paths.length) return toast('Only .jar files can be added', 'error');
  const added = await api.invoke('addons:add', current().id, paths);
  toast(`Added ${added.length} file(s)`);
  loadAddons();
});
// Prevent the window from navigating when files are dropped elsewhere.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

$('mr-form').onsubmit = (e) => { e.preventDefault(); searchModrinth(true); };
$('mr-more').onclick = () => searchModrinth(false);

async function searchModrinth(reset) {
  const s = current();
  if (reset) { state.mr = { query: $('mr-query').value.trim(), offset: 0, total: 0 }; $('mr-results').replaceChildren(h('div', { class: 'hint' }, 'Searching…')); }
  try {
    const r = await api.invoke('modrinth:search', s.id, state.mr.query, state.mr.offset);
    if (reset) $('mr-results').replaceChildren();
    state.mr.offset += r.hits.length;
    state.mr.total = r.total;
    $('mr-more').hidden = state.mr.offset >= r.total;
    if (!r.hits.length && reset) $('mr-results').append(h('div', { class: 'hint' }, `Nothing found for ${state.software[s.software].name} ${s.version}.`));
    for (const hit of r.hits) {
      const btn = h('button', { class: `btn small ${hit.installed ? '' : 'primary'}`, disabled: hit.installed }, hit.installed ? 'Installed' : 'Install');
      btn.onclick = async () => {
        try {
          const files = await runTask(`Installing ${hit.title}`, (taskId) => api.invoke('modrinth:install', s.id, hit.id, taskId));
          toast(files.length ? `Installed ${files.join(', ')}` : `${hit.title} is already installed`);
          btn.textContent = 'Installed'; btn.disabled = true; btn.classList.remove('primary');
          loadAddons();
        } catch { /* shown in dialog */ }
      };
      $('mr-results').append(h('div', { class: 'mr-item' },
        hit.icon ? h('img', { src: hit.icon, alt: '' }) : h('div', { class: 'noicon' }),
        h('div', { class: 'info' },
          h('div', { class: 't' }, hit.title, h('span', { class: 'hint' }, `  by ${hit.author} · ${fmtNum(hit.downloads)} downloads`)),
          h('div', { class: 'd' }, hit.description)),
        btn));
    }
  } catch (e) {
    $('mr-results').replaceChildren(h('div', { class: 'error' }, `Could not reach Modrinth: ${e.message}`));
  }
}

// ------------------------------------------------------------------ resources
function loadResources() {
  const s = current();
  const total = state.info.totalMemMB;
  const maxAllowed = Math.max(1024, Math.floor((total - 1536) / 256) * 256);
  const ramMax = $('ram-max');
  ramMax.max = maxAllowed;
  ramMax.value = Math.min(s.memoryMaxMB, maxAllowed);
  $('ram-min').max = ramMax.value;
  $('ram-min').value = Math.min(s.memoryMinMB, ramMax.value);
  $('cpu-cores').max = state.info.cpuThreads;
  $('cpu-cores').value = s.cpuCores || 0;
  $('cpu-priority').value = s.cpuPriority;
  $('jvm-preset').value = s.jvmPreset;
  $('jvm-extra').value = s.extraJvmArgs || '';
  $('java-path').value = s.javaPath || '';
  $('auto-restart').checked = !!s.autoRestart;
  $('res-saved').textContent = '';
  updateResLabels();
}
function updateResLabels() {
  const max = Number($('ram-max').value);
  $('ram-min').max = max;
  if (Number($('ram-min').value) > max) $('ram-min').value = max;
  $('ram-max-label').textContent = fmtMB(max);
  $('ram-min-label').textContent = fmtMB(Number($('ram-min').value));
  const total = state.info.totalMemMB;
  const left = total - max;
  $('ram-hint').textContent = `Your PC has ${fmtMB(total)}. ${fmtMB(Math.max(0, left))} stays free for Windows and other apps.` +
    (left < 3072 ? ' ⚠ Leaving less than 3 GB free can make your PC slow.' : '') +
    ' Tip: 2–4 GB for a few friends, 6–10 GB for modded or 10+ players.';
  const cores = Number($('cpu-cores').value);
  $('cpu-label').textContent = cores === 0 ? `All (${state.info.cpuThreads})` : `${cores} of ${state.info.cpuThreads}`;
}
['ram-max', 'ram-min', 'cpu-cores'].forEach((id) => $(id).addEventListener('input', updateResLabels));
$('btn-res-save').onclick = async () => {
  const s = current();
  try {
    const { profile } = await api.invoke('servers:update', s.id, {
      memoryMaxMB: Number($('ram-max').value),
      memoryMinMB: Number($('ram-min').value),
      cpuCores: Number($('cpu-cores').value),
      cpuPriority: $('cpu-priority').value,
      jvmPreset: $('jvm-preset').value,
      extraJvmArgs: $('jvm-extra').value.trim(),
      javaPath: $('java-path').value.trim(),
      autoRestart: $('auto-restart').checked,
    });
    Object.assign(s, profile);
    renderHeader();
    $('res-saved').textContent = s.status.state === 'stopped' ? 'Saved.' : 'Saved. Restart the server to apply.';
  } catch (e) { toast(e.message, 'error'); }
};

// ------------------------------------------------------------------ settings (server.properties)
const COMMON_PROPS = [
  { key: 'motd', label: 'Server description (MOTD)', wide: true },
  { key: 'max-players', label: 'Max players', type: 'number' },
  { key: 'server-port', label: 'Port', type: 'number' },
  { key: 'gamemode', label: 'Game mode', options: ['survival', 'creative', 'adventure', 'spectator'] },
  { key: 'difficulty', label: 'Difficulty', options: ['peaceful', 'easy', 'normal', 'hard'] },
  { key: 'view-distance', label: 'View distance (chunks)', type: 'number' },
  { key: 'simulation-distance', label: 'Simulation distance', type: 'number' },
  { key: 'level-seed', label: 'World seed (new worlds only)' },
  { key: 'spawn-protection', label: 'Spawn protection radius', type: 'number' },
  { key: 'pvp', label: 'PvP', bool: true },
  { key: 'white-list', label: 'Whitelist only', bool: true },
  { key: 'online-mode', label: 'Online mode (verify accounts)', bool: true },
  { key: 'hardcore', label: 'Hardcore', bool: true },
  { key: 'allow-flight', label: 'Allow flight', bool: true },
  { key: 'enable-command-block', label: 'Command blocks', bool: true },
];
const PROP_DEFAULTS = { 'max-players': '20', gamemode: 'survival', difficulty: 'easy', 'view-distance': '10', 'simulation-distance': '10', 'spawn-protection': '16', pvp: 'true', 'white-list': 'false', 'online-mode': 'true', hardcore: 'false', 'allow-flight': 'false', 'enable-command-block': 'false' };

async function loadSettings() {
  const s = current();
  const props = await api.invoke('props:get', s.id);
  const v = (k) => props[k] ?? PROP_DEFAULTS[k] ?? '';
  $('props-common').replaceChildren(...COMMON_PROPS.map((p) => {
    let input;
    if (p.bool) input = h('select', { 'data-prop': p.key }, h('option', { value: 'true' }, 'On'), h('option', { value: 'false' }, 'Off'));
    else if (p.options) input = h('select', { 'data-prop': p.key }, ...p.options.map((o) => h('option', { value: o }, o)));
    else input = h('input', { 'data-prop': p.key, type: p.type || 'text' });
    input.value = v(p.key);
    return h('div', { class: `field ${p.wide ? 'wide' : ''}` }, h('label', {}, p.label), input);
  }));
  const commonKeys = new Set(COMMON_PROPS.map((p) => p.key));
  const rest = Object.keys(props).filter((k) => !commonKeys.has(k)).sort();
  $('props-all').replaceChildren(...rest.flatMap((k) => [h('label', { title: k }, k), h('input', { 'data-prop': k, value: props[k] })]));
  if (!rest.length) $('props-all').append(h('span', { class: 'hint' }, 'More settings appear here after the server has started once.'));
  $('props-saved').textContent = '';

  $('set-name').value = s.name;
  const sel = $('set-version');
  sel.replaceChildren(h('option', { value: s.version }, s.version));
  try {
    const versions = await getVersions(s.software);
    sel.replaceChildren(...versions.map((x) => h('option', { value: x }, x)));
    sel.value = s.version;
  } catch { /* keep current only */ }
}

$('btn-props-save').onclick = async () => {
  const s = current();
  const updates = {};
  qsa('[data-prop]').forEach((el) => { updates[el.dataset.prop] = el.value; });
  try {
    await api.invoke('props:set', s.id, updates);
    if (updates['server-port']) {
      s.port = Number(updates['server-port']);
      renderAddress();
    }
    $('props-saved').textContent = s.status.state === 'stopped' ? 'Saved.' : 'Saved. Restart the server to apply.';
  } catch (e) { toast(e.message, 'error'); }
};

$('btn-save-name').onclick = async () => {
  const s = current();
  const { profile } = await api.invoke('servers:update', s.id, { name: $('set-name').value.trim() || s.name });
  Object.assign(s, profile); renderSidebar(); renderHeader(); toast('Name saved');
};

$('btn-change-version').onclick = async () => {
  const s = current();
  const version = $('set-version').value;
  if (version === s.version) return toast('That is already the current version');
  if (s.status.state !== 'stopped') return toast('Stop the server first', 'error');
  if (!confirm(`Switch ${s.name} from ${s.version} to ${version}?\n\nBack up your world first. Minecraft cannot downgrade worlds.`)) return;
  await api.invoke('servers:update', s.id, { version });
  await reinstall(`Installing ${state.software[s.software].name} ${version}`);
};
$('btn-reinstall').onclick = () => {
  if (current().status.state !== 'stopped') return toast('Stop the server first', 'error');
  reinstall('Updating server jar');
};
async function reinstall(title) {
  const s = current();
  try {
    await runTask(title, (taskId) => api.invoke('servers:installJar', s.id, taskId));
    toast('Server jar installed');
  } catch { /* shown */ }
  await refreshServers(); renderHeader(); loadSettings();
}

$('btn-delete').onclick = async () => {
  const s = current();
  if (s.status.state !== 'stopped') return toast('Stop the server first', 'error');
  if (!confirm(`Delete "${s.name}"?\n\nThis permanently deletes its folder, including the world, plugins and settings.`)) return;
  if (!confirm('Are you absolutely sure? This cannot be undone.')) return;
  try {
    await api.invoke('servers:delete', s.id);
    state.selected = null;
    await refreshServers();
    if (state.servers[0]) select(state.servers[0].id);
    toast('Server deleted');
  } catch (e) { toast(e.message, 'error'); }
};

// ------------------------------------------------------------------ network
function renderNetworkTab() {
  const s = current();
  $('upnp-auto').checked = !!s.upnp;
  renderAddress();
}
$('upnp-auto').onchange = async () => {
  const s = current();
  const { profile } = await api.invoke('servers:update', s.id, { upnp: $('upnp-auto').checked });
  Object.assign(s, profile);
};
$('btn-fw').onclick = async () => {
  const s = current();
  $('btn-fw').disabled = true;
  const r = await api.invoke('net:firewall', s.port);
  if (!r.ok) { toast(r.error, 'error'); $('btn-fw').disabled = false; }
  loadNetInfo();
};
$('btn-upnp').onclick = async () => {
  const s = current();
  $('btn-upnp').disabled = true;
  $('upnp-hint').textContent = 'Looking for your router…';
  try {
    const r = await api.invoke('net:upnp', s.id);
    $('dot-upnp').className = `dot ${r.cgnat ? 'warn' : 'ok'}`;
    $('upnp-hint').textContent = r.cgnat
      ? `Port opened on the router, but its internet address (${r.externalIp}) is private (CGNAT). Use playit.gg to host publicly.`
      : `Port ${s.port} forwarded to ${r.localIp}${r.externalIp ? `. Router public IP: ${r.externalIp}` : ''}.`;
  } catch (e) {
    $('dot-upnp').className = 'dot bad';
    $('upnp-hint').textContent = `${e.message} See "Friends still can't join?" below for manual steps.`;
  } finally { $('btn-upnp').disabled = false; }
};
$('btn-reach').onclick = async () => {
  const s = current();
  if (s.status.state !== 'running') { $('reach-hint').textContent = 'Start the server first (wait until it shows Running).'; return; }
  $('btn-reach').disabled = true;
  $('reach-hint').textContent = 'Testing from the internet…';
  const r = await api.invoke('net:check', s.port);
  $('btn-reach').disabled = false;
  if (!r.checked) { $('dot-reach').className = 'dot warn'; $('reach-hint').textContent = `Could not run the test (${r.error}). Ask a friend to try joining instead.`; return; }
  $('dot-reach').className = `dot ${r.reachable ? 'ok' : 'bad'}`;
  $('reach-hint').textContent = r.reachable
    ? `Yes! Friends can join at ${addr(r.ip, s.port)}.`
    : `Port ${s.port} is not reachable from the internet. Check the firewall and router steps.`;
};

// ------------------------------------------------------------------ new server dialog
const newState = { software: 'paper' };
async function getVersions(type) {
  if (!state.versionCache[type]) state.versionCache[type] = await api.invoke('versions:list', type);
  return state.versionCache[type];
}

function openNewDialog() {
  const dlg = $('dlg-new');
  $('new-form').reset();
  $('new-error').textContent = '';
  $('new-task').hidden = true;
  $('new-task-log').textContent = '';
  setFormBusy(false);
  const total = state.info.totalMemMB;
  const max = Math.max(1024, Math.floor((total - 1536) / 512) * 512);
  $('new-ram').max = max;
  $('new-ram').value = Math.min(4096, Math.max(1024, Math.floor(total / 2 / 512) * 512), max);
  $('new-ram-label').textContent = fmtMB(Number($('new-ram').value));
  const usedPorts = new Set(state.servers.map((s) => s.port));
  let port = 25565; while (usedPorts.has(port)) port++;
  $('new-port').value = port;
  renderSoftwareCards();
  loadNewVersions();
  dlg.showModal();
  $('new-name').focus();
}
$('btn-new').onclick = openNewDialog;
$('btn-new-empty').onclick = openNewDialog;
$('new-ram').oninput = () => { $('new-ram-label').textContent = fmtMB(Number($('new-ram').value)); };
$('new-cancel').onclick = (e) => { e.preventDefault(); if (!$('new-cancel').disabled) $('dlg-new').close(); };

function renderSoftwareCards() {
  $('new-software').replaceChildren(...Object.entries(state.software).map(([key, sw]) => h('button', {
    type: 'button',
    class: `sw ${newState.software === key ? 'active' : ''}`,
    onclick: () => { newState.software = key; renderSoftwareCards(); loadNewVersions(); },
  }, h('em', {}, sw.kind === 'mods' ? 'Mods' : 'Plugins'), h('b', {}, sw.name), h('span', {}, sw.description))));
}

async function loadNewVersions() {
  const sel = $('new-version');
  const type = newState.software;
  sel.replaceChildren(h('option', { value: '' }, 'Loading versions…'));
  sel.disabled = true;
  try {
    const versions = await getVersions(type);
    if (newState.software !== type) return;
    sel.replaceChildren(...versions.map((v) => h('option', { value: v }, v)));
    sel.disabled = false;
    $('new-error').textContent = '';
  } catch (e) {
    sel.replaceChildren(h('option', { value: '' }, 'Could not load versions'));
    $('new-error').textContent = `Could not load versions: ${e.message}. Check your internet connection.`;
  }
}

function setFormBusy(busy) {
  qsa('#new-form input, #new-form select, #new-form button').forEach((el) => { el.disabled = busy; });
}

$('new-form').onsubmit = async (e) => {
  e.preventDefault();
  const name = $('new-name').value.trim();
  const version = $('new-version').value;
  if (!name || !version) return;
  if (!$('new-eula').checked) { $('new-error').textContent = 'You must accept the Minecraft EULA to run a server.'; return; }
  const taskId = newTaskId();
  $('new-task').hidden = false;
  $('new-error').textContent = '';
  setFormBusy(true);
  setBar($('new-bar'), 0, 0);
  taskHandlers.set(taskId, {
    progress: (p) => { $('new-task-label').textContent = progressText(p); setBar($('new-bar'), p.done, p.total); },
    log: (line) => appendTaskLog($('new-task-log'), line),
  });
  try {
    const maxMB = Number($('new-ram').value);
    const profile = await api.invoke('servers:create', {
      name, software: newState.software, version,
      port: Number($('new-port').value) || 25565,
      memoryMaxMB: maxMB,
      memoryMinMB: Math.min(maxMB, Math.max(1024, Math.floor(maxMB / 2 / 256) * 256)),
      acceptEula: true,
    }, taskId);
    $('dlg-new').close();
    await refreshServers();
    select(profile.id);
    toast(`${profile.name} is ready. Press Start!`);
  } catch (err) {
    $('new-error').textContent = err.message;
    setFormBusy(false);
    await refreshServers();
  } finally { taskHandlers.delete(taskId); }
};

$('btn-servers-dir').onclick = async () => {
  try {
    const dir = await api.invoke('app:chooseServersDir');
    state.info.serversDir = dir;
    state.selected = null;
    await refreshServers();
    if (state.servers[0]) select(state.servers[0].id);
    toast(`Servers folder: ${dir}`);
  } catch (e) { toast(e.message, 'error'); }
};

setInterval(() => { if (state.selected && state.tab === 'network') loadNetInfo(); }, 60000);
init().catch((e) => toast(e.message, 'error'));

// Don't let Escape close dialogs while work is in progress.
$('dlg-new').addEventListener('cancel', (e) => { if ($('new-create').disabled) e.preventDefault(); });
$('dlg-task').addEventListener('cancel', (e) => { if ($('task-close').disabled) e.preventDefault(); });
