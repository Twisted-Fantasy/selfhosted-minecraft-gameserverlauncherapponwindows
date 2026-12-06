'use strict';
// Helpers for comparing Minecraft version strings ("1.21.11", "26.3", "26.1.2").

function parse(v) {
  const m = String(v).match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)];
}

function compare(a, b) {
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

/** Release versions only: no snapshots, pre-releases or release candidates. */
function isRelease(v) {
  return /^\d+\.\d+(\.\d+)?$/.test(String(v));
}

function sortDesc(list) {
  return [...new Set(list)].filter(isRelease).sort((a, b) => compare(b, a));
}

/**
 * Java feature version needed to run a given Minecraft server version.
 *   26.x            -> Java 25
 *   1.20.5 - 1.21.x -> Java 21
 *   1.18 - 1.20.4   -> Java 17
 *   1.17.x          -> Java 17 (needs 16+)
 *   1.12 - 1.16.5   -> Java 11
 *   older           -> Java 8
 */
function requiredJava(v) {
  const [maj, min, patch] = parse(v);
  if (maj >= 26) return 25;
  if (maj !== 1) return 25;
  if (min > 20 || (min === 20 && patch >= 5)) return 21;
  if (min >= 17) return 17;
  if (min >= 12) return 11;
  return 8;
}

module.exports = { parse, compare, isRelease, sortDesc, requiredJava };
