'use strict';
// Small HTTP helpers built on Node's global fetch (available in Electron's main process).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const USER_AGENT = 'MC-Server-Launcher/1.0 (+https://github.com/Twisted-Fantasy/selfhosted-minecraft-gameserverlauncherapponwindows)';

async function request(url, opts = {}) {
  const res = await fetch(url, {
    redirect: 'follow',
    ...opts,
    headers: { 'User-Agent': USER_AGENT, ...(opts.headers || {}) },
    signal: opts.signal || AbortSignal.timeout(opts.timeout || 30000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const err = new Error(`HTTP ${res.status} for ${url}${body ? `: ${body.slice(0, 200)}` : ''}`);
    err.status = res.status;
    throw err;
  }
  return res;
}

async function getJson(url, opts) {
  return (await request(url, opts)).json();
}

async function getText(url, opts) {
  return (await request(url, opts)).text();
}

/**
 * Download a file to disk with progress reporting. Writes to a .part file first so a
 * failed download never leaves a half-written jar behind.
 * @param {string} url
 * @param {string} dest
 * @param {{onProgress?: (done:number,total:number)=>void, sha256?: string, sha1?: string}} [opts]
 */
async function download(url, dest, opts = {}) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const res = await request(url, { timeout: 30 * 60 * 1000 });
  const total = Number(res.headers.get('content-length')) || 0;
  const tmp = `${dest}.part`;
  const hashAlg = opts.sha256 ? 'sha256' : opts.sha1 ? 'sha1' : null;
  const hash = hashAlg ? crypto.createHash(hashAlg) : null;
  let done = 0;
  let lastReport = 0;
  const body = Readable.fromWeb(res.body);
  body.on('data', (chunk) => {
    done += chunk.length;
    if (hash) hash.update(chunk);
    const now = Date.now();
    if (opts.onProgress && (now - lastReport > 150 || done === total)) {
      lastReport = now;
      opts.onProgress(done, total);
    }
  });
  try {
    await pipeline(body, fs.createWriteStream(tmp));
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  if (hash) {
    const digest = hash.digest('hex');
    const expected = (opts.sha256 || opts.sha1).toLowerCase();
    if (digest !== expected) {
      fs.rmSync(tmp, { force: true });
      throw new Error(`Checksum mismatch for ${path.basename(dest)} (expected ${expected}, got ${digest})`);
    }
  }
  if (opts.onProgress) opts.onProgress(done, total || done);
  fs.renameSync(tmp, dest);
  return dest;
}

module.exports = { request, getJson, getText, download, USER_AGENT };
