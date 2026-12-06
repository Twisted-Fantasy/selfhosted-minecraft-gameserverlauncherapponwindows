// Live smoke test against the real download APIs (run in CI, needs internet).
// Downloads one real server jar per provider and checks the version lists.
const fs = require('fs');
const os = require('os');
const path = require('path');
const providers = require('../src/main/providers');
const modrinth = require('../src/main/modrinth');

(async () => {
  let failed = false;
  for (const type of ['paper', 'purpur', 'fabric', 'spigot']) {
    try {
      const versions = await providers.listVersions(type);
      console.log(`${type}: ${versions.length} versions, newest ${versions.slice(0, 4).join(', ')}`);
      if (type === 'spigot') continue; // building Spigot takes too long for CI
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), `live-${type}-`));
      const r = await providers.install(type, versions[0], dir, { onLog: (l) => console.log(`  ${l}`) });
      const size = fs.statSync(path.join(dir, r.jar)).size;
      if (size < 100000) throw new Error(`jar is suspiciously small (${size} bytes)`);
      console.log(`  OK ${r.jar} (${(size / 1048576).toFixed(1)} MB, build ${r.build})`);
    } catch (e) {
      failed = true;
      console.error(`  FAILED ${type}: ${e.message}`);
    }
  }
  try {
    const res = await modrinth.search({ dir: os.tmpdir(), kind: 'plugins', software: 'paper', version: (await providers.listVersions('paper'))[0] }, 'luckperms');
    console.log(`modrinth: ${res.total} results, first: ${res.hits[0] && res.hits[0].title}`);
  } catch (e) { failed = true; console.error(`  FAILED modrinth: ${e.message}`); }
  process.exit(failed ? 1 : 0);
})();
