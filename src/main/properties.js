'use strict';
// Read and update server.properties while keeping comments and key order intact.
const fs = require('fs');

function unescape(v) {
  return v.replace(/\\(.)/g, (_, c) => ({ n: '\n', t: '\t', r: '\r' }[c] ?? c));
}

function escapeValue(v) {
  return String(v).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/:/g, '\\:').replace(/=/g, '\\=');
}

function parse(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const m = line.match(/^((?:\\.|[^=:\s])+)\s*[=:]?\s*(.*)$/);
    if (m) out[unescape(m[1])] = unescape(m[2]);
  }
  return out;
}

function read(file) {
  if (!fs.existsSync(file)) return {};
  return parse(fs.readFileSync(file, 'utf8'));
}

/** Merge `updates` into the file, editing existing lines in place and appending new keys. */
function update(file, updates) {
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : [];
  const pending = { ...updates };
  const result = lines.map((raw) => {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) return raw;
    const m = line.match(/^((?:\\.|[^=:\s])+)/);
    if (!m) return raw;
    const key = unescape(m[1]);
    if (!(key in pending)) return raw;
    const v = pending[key];
    delete pending[key];
    return `${m[1]}=${escapeValue(v)}`;
  });
  while (result.length && result[result.length - 1] === '') result.pop();
  for (const [k, v] of Object.entries(pending)) result.push(`${k}=${escapeValue(v)}`);
  fs.writeFileSync(file, result.join('\n') + '\n');
}

module.exports = { parse, read, update };
