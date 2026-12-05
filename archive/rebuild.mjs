// Re-read every archived number from its own saved bytes:  node archive/rebuild.mjs [archive-root]
// Checks each file's fingerprint, re-runs the recorded extraction, and compares with the manifest.
import fs from 'node:fs';
import path from 'node:path';
import { rebuild } from './lib.mjs';

const root = process.argv[2] || 'archive/fixtures';
let failures = 0, count = 0;
for (const rel of fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory())) {
  for (const cap of fs.readdirSync(path.join(root, rel.name), { withFileTypes: true }).filter((d) => d.isDirectory())) {
    const dir = path.join(root, rel.name, cap.name);
    if (!fs.existsSync(path.join(dir, 'manifest.json'))) continue;
    count++;
    const r = rebuild(dir);
    console.log(`${r.ok ? 'MATCH ' : 'DIFFERS'} ${rel.name}/${cap.name}${r.extractor_changed ? ' (extractor code changed since capture)' : ''}`);
    for (const p of r.problems) console.log('   ' + p);
    if (!r.ok) failures++;
  }
}
console.log(`${count - failures} of ${count} captures rebuilt to the values in their manifests`);
process.exit(failures || !count ? 1 : 0);
