// Capture one release by hand:  node archive/capture.mjs <spec.json> <archive-root>
// There is no schedule. Someone runs this on purpose; it never edits anything already archived.
import fs from 'node:fs';
import { capture } from './lib.mjs';

const [specPath, root] = process.argv.slice(2);
if (!specPath || !root) {
  console.error('usage: node archive/capture.mjs <spec.json> <archive-root>');
  process.exit(2);
}
const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
const r = await capture({ spec, root });
console.log(spec.release_id, r.outcome, r.capture_id ?? r.found ?? '');
if (r.manifest) {
  const m = r.manifest;
  console.log(`  official release ${m.official_release_time_utc}; fetched ${m.first_fetch_utc} (${m.hours_after_release} h later); recovered_later=${m.recovered_later}`);
  for (const [k, v] of Object.entries(m.extraction.values)) console.log(`  ${k}: ${v.status}${v.value != null ? ' ' + v.value : ''}${v.error ? ' (' + v.error + ')' : ''}`);
  for (const c of m.extraction.cross_checks) console.log(`  check "${c.name}": ${c.result} (${c.a_value} vs ${c.b_value})`);
  console.log(`  admission: ${m.admission.status}`);
  for (const why of m.admission.reasons) console.log(`    - ${why}`);
}
process.exit(r.outcome === 'fetch_failed' ? 1 : 0);
