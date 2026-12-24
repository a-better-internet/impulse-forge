// Runs all automated acceptance tests: engine [N] in Node, then browser [P] in headless Chromium.
import { spawnSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
const dir = path.dirname(fileURLToPath(import.meta.url));
let failed = 0;
for (const f of ['engine.test.mjs', 'browser.test.mjs']) {
  console.log(`\n=== ${f} ===`);
  const r = spawnSync(process.execPath, [path.join(dir, f)], { stdio: 'inherit' });
  if (r.status !== 0) failed++;
}
process.exit(failed ? 1 : 0);
