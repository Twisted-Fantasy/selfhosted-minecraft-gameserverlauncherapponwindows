'use strict';
// Finds or downloads the right Java runtime (Eclipse Temurin JRE from Adoptium) for a server.
const fs = require('fs');
const path = require('path');
const http = require('./http');

const isWin = process.platform === 'win32';
const JAVA_EXE = isWin ? 'java.exe' : 'java';

function findJavaIn(dir, depth = 0) {
  if (!fs.existsSync(dir) || depth > 3) return null;
  const direct = path.join(dir, 'bin', JAVA_EXE);
  if (fs.existsSync(direct)) return direct;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      const found = findJavaIn(path.join(dir, e.name), depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function installedRuntimes(runtimesDir) {
  if (!fs.existsSync(runtimesDir)) return [];
  return fs.readdirSync(runtimesDir)
    .map((n) => /^java-(\d+)$/.exec(n))
    .filter(Boolean)
    .map((m) => ({ feature: Number(m[1]), path: findJavaIn(path.join(runtimesDir, m[0])) }))
    .filter((r) => r.path);
}

/**
 * Returns the path to a java executable for the given feature version, downloading
 * a Temurin JRE into runtimesDir if it is not installed yet.
 */
async function ensureJava(feature, runtimesDir, { onProgress = () => {}, onLog = () => {} } = {}) {
  const target = path.join(runtimesDir, `java-${feature}`);
  const existing = findJavaIn(target);
  if (existing) return existing;

  if (!isWin) {
    // Development on Linux/macOS: use the system java.
    onLog('Non-Windows system: using "java" from PATH.');
    return 'java';
  }

  const arch = process.arch === 'arm64' && feature >= 21 ? 'aarch64' : 'x64';
  const url = `https://api.adoptium.net/v3/binary/latest/${feature}/ga/windows/${arch}/jre/hotspot/normal/eclipse?project=jdk`;
  const zip = path.join(runtimesDir, `java-${feature}.zip`);
  onLog(`Downloading Java ${feature} runtime (Eclipse Temurin)...`);
  await http.download(url, zip, { onProgress: (done, total) => onProgress({ label: `Java ${feature} runtime`, done, total }) });

  onProgress({ label: `Extracting Java ${feature}...`, done: 0, total: 0 });
  const AdmZip = require('adm-zip');
  const tmp = `${target}.extracting`;
  fs.rmSync(tmp, { recursive: true, force: true });
  await new Promise((resolve, reject) => {
    new AdmZip(zip).extractAllToAsync(tmp, true, false, (err) => (err ? reject(err) : resolve()));
  });
  fs.rmSync(target, { recursive: true, force: true });
  fs.renameSync(tmp, target);
  fs.rmSync(zip, { force: true });

  const java = findJavaIn(target);
  if (!java) throw new Error(`Java ${feature} was downloaded but java.exe was not found.`);
  onLog(`Java ${feature} installed.`);
  return java;
}

module.exports = { ensureJava, installedRuntimes, findJavaIn };
