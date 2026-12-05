// Release capture-and-rebuild fixture: the committed BEA and BLS captures, plus the failure cases
// (late release, same-day correction, sources that disagree) on a small synthetic release.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { capture, rebuild, listCaptures, writeOnce, easternToUtc, sha256 } from '../archive/lib.mjs';

const FIXTURES = 'archive/fixtures';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pml-archive-'));
const clock = (iso) => { let t = Date.parse(iso); return () => { const d = new Date(t); t += 1000; return d; }; };
const serve = (files, status = 200) => async (f) => ({ status, contentType: 'text/plain', body: files[f.name] });
const lines = (root) => fs.readFileSync(path.join(root, 'attempts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

// ---------- committed captures of real releases ----------

function onlyCapture(releaseId) {
  const caps = listCaptures(FIXTURES, releaseId);
  assert.equal(caps.length, 1, `${releaseId}: expected one committed capture`);
  return caps[0];
}

test('committed BLS and BEA captures rebuild from their own bytes', () => {
  for (const id of ['BLS-CPI-2026-10', 'BEA-PIO-2026-10']) {
    const r = rebuild(onlyCapture(id).dir);
    assert.deepEqual(r.problems, [], id);
    assert.equal(r.ok, true);
  }
});

test('BLS October 2026 CPI: values, release time, and the published gap', () => {
  const m = onlyCapture('BLS-CPI-2026-10');
  const v = m.extraction.values;
  assert.equal(m.official_release_time_utc, '2026-11-10T13:30:00Z');
  assert.equal(v.cpi_u_sa_pct_mom_table_a.value, 0.4);
  assert.equal(v.cpi_u_sa_pct_mom_from_api.value, 0.4);
  assert.equal(v.cpi_u_sa_pct_mom_headline.value, 0.4);
  assert.ok(m.extraction.cross_checks.every((c) => c.result === 'agree'));
  // BLS published no October 2025 index, so the 12-month change is a dash. It must not become zero.
  assert.equal(v.cpi_u_nsa_index_2025_10.status, 'not_published');
  assert.equal(v.cpi_u_nsa_index_2025_10.value, null);
  assert.equal(v.cpi_u_nsa_pct_12mo_table_a.status, 'not_published');
});

test('BEA October 2026 PCE prices: values, release time, and where each came from', () => {
  const m = onlyCapture('BEA-PIO-2026-10');
  const v = m.extraction.values;
  assert.equal(m.official_release_time_utc, '2026-11-25T13:30:00Z');
  assert.equal(v.pce_price_pct_mom_table.value, 0.3);
  assert.equal(v.pce_price_pct_12mo_table.value, 3.8);
  assert.equal(v.core_pce_price_pct_12mo_table.value, 3.3);
  assert.equal(v.pce_price_pct_12mo_table.source.file, 'pi1026-hist.xlsx');
  assert.equal(v.pce_price_pct_12mo_table.source.sheet, 'pi-hist');
  assert.equal(v.pce_price_pct_12mo_table.source.column, 'B');
  assert.equal(typeof v.pce_price_pct_12mo_table.row, 'number');
  assert.ok(v.pce_price_pct_12mo_table.units);
});

test('the committed captures were fetched after release day, so they are marked and held', () => {
  for (const id of ['BLS-CPI-2026-10', 'BEA-PIO-2026-10']) {
    const m = onlyCapture(id);
    assert.equal(m.recovered_later, true, id);
    assert.equal(m.admission.status, 'held_for_human_review', id);
    assert.ok(m.admission.reasons.some((r) => r.startsWith('recovered later')), id);
  }
});

test('a single changed byte in an archived file is caught', () => {
  const src = onlyCapture('BEA-PIO-2026-10').dir;
  const dir = path.join(tmp(), 'copy');
  fs.cpSync(src, dir, { recursive: true });
  const f = path.join(dir, 'pi1026-hist.xlsx');
  const b = fs.readFileSync(f);
  b[b.length - 30] ^= 1;
  fs.writeFileSync(f, b);
  const r = rebuild(dir);
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes('pi1026-hist.xlsx') && p.includes('fingerprint')));
});

// ---------- a small synthetic release for the failure cases ----------

const page = ({ period = 'October 2026', date = 'Wednesday, November 25, 2026', mom = '0.4', text = 'increased 0.4', header = 'Oct. 2026' } = {}) => Buffer.from(
  `<html><body><p>EMBARGOED UNTIL RELEASE AT 8:30 a.m. EST, ${date}</p><h1>Test Index, ${period}</h1>
  <p>The test index ${text} percent in October.</p>
  <table><caption>Table A. Test changes</caption>
  <tr><th></th><th>Sep.<br>2026</th><th>${header.replace(' ', '<br>')}</th></tr>
  <tr><td>All items</td><td>0.2</td><td>${mom}</td></tr></table></body></html>`);
const api = ({ oct = '101.400', sep = '101.000' } = {}) => Buffer.from(JSON.stringify({
  status: 'REQUEST_SUCCEEDED', responseTime: 7,
  Results: { series: [{ seriesID: 'TEST', data: [{ year: '2026', period: 'M10', value: oct }, { year: '2026', period: 'M09', value: sep }] }] },
}));
const release = (p = {}, a = {}) => ({ 'page.html': page(p), 'api.json': api(a) });

const SPEC = {
  release_id: 'TEST-IDX-2026-10', agency: 'TEST', release: 'Test Index, October 2026',
  scheduled_release_time_utc: '2026-11-25T13:30:00Z', release_day_window_hours: 6,
  files: [{ name: 'page.html', url: 'https://example.invalid/page' }, { name: 'api.json', url: 'https://example.invalid/api' }],
  reference_period: { type: 'text_match', file: 'page.html', pattern: 'Test Index, ([A-Z][a-z]+ \\d{4})', expect: 'October 2026' },
  release_time: { type: 'release_time_eastern', file: 'page.html',
    pattern: 'EMBARGOED UNTIL RELEASE AT (?<time>\\d{1,2}:\\d{2} [ap]\\.m\\.) E[SD]T, [A-Za-z]+, (?<date>[A-Za-z]+ \\d{1,2}, \\d{4})' },
  measures: {
    level_oct: { type: 'bls_api_value', file: 'api.json', series: 'TEST', period: '2026-M10', units: 'index' },
    level_sep: { type: 'bls_api_value', file: 'api.json', series: 'TEST', period: '2026-M09', units: 'index' },
    mom_table: { type: 'html_table_cell', file: 'page.html', caption_starts: 'Table A.', row: 'All items', col: 2,
      header: { row: 0, col: 2, text: 'Oct. 2026' }, units: 'percent change from preceding month' },
    mom_text: { type: 'text_number', file: 'page.html',
      pattern: 'The test index (?<verb>increased|decreased|was unchanged) ?(?<num>\\d+\\.\\d+)? ?percent in October', units: 'percent change from preceding month' },
  },
  derived: { mom_api: { type: 'pct_change', current: 'level_oct', prior: 'level_sep', decimals: 1, units: 'percent change from preceding month' } },
  cross_checks: [
    { name: 'API levels vs table', a: 'mom_api', b: 'mom_table', tolerance: 0 },
    { name: 'release text vs table', a: 'mom_text', b: 'mom_table', tolerance: 0 },
  ],
};

test('a release-day capture whose sources agree is admitted by the documented rule', async () => {
  const root = tmp();
  const r = await capture({ spec: SPEC, root, fetcher: serve(release()), now: clock('2026-11-25T13:35:00Z') });
  assert.equal(r.outcome, 'captured');
  const m = r.manifest;
  assert.equal(m.official_release_time_utc, '2026-11-25T13:30:00Z');
  assert.equal(m.schedule_slip_minutes, 0);
  assert.equal(m.recovered_later, false);
  assert.equal(m.extraction.values.mom_api.value, 0.4);
  assert.equal(m.admission.status, 'admitted_by_rule');
  assert.equal(rebuild(r.dir).ok, true);
});

test('late release: capture fetched after the release-day window is marked recovered_later and held', async () => {
  const root = tmp();
  const r = await capture({ spec: SPEC, root, fetcher: serve(release()), now: clock('2026-11-26T19:30:00Z') });
  assert.equal(r.manifest.hours_after_release, 30);
  assert.equal(r.manifest.recovered_later, true);
  assert.equal(r.manifest.admission.status, 'held_for_human_review');
});

test('late release: the agency publishes two days after schedule', async () => {
  const root = tmp();
  // At the scheduled time the page still shows the previous month. Nothing is recorded as a release.
  const early = await capture({ spec: SPEC, root, fetcher: serve(release({ period: 'September 2026' })), now: clock('2026-11-25T13:31:00Z') });
  assert.equal(early.outcome, 'not_yet_published');
  assert.equal(early.found, 'September 2026');
  assert.equal(listCaptures(root, SPEC.release_id).length, 0);
  assert.equal(lines(root)[0].outcome, 'not_yet_published');
  // Two days later it appears. The official time is read from the release, and the slip is recorded.
  const late = await capture({ spec: SPEC, root, fetcher: serve(release({ date: 'Friday, November 27, 2026' })), now: clock('2026-11-27T13:40:00Z') });
  assert.equal(late.outcome, 'captured');
  assert.equal(late.manifest.official_release_time_utc, '2026-11-27T13:30:00Z');
  assert.equal(late.manifest.schedule_slip_minutes, 2 * 24 * 60);
  assert.equal(late.manifest.recovered_later, false);
  assert.equal(late.manifest.admission.status, 'admitted_by_rule');
  assert.deepEqual(lines(root).map((l) => l.outcome), ['not_yet_published', 'captured']);
});

test('same-day correction: both versions are kept, linked, and never overwritten', async () => {
  const root = tmp();
  const first = await capture({ spec: SPEC, root, fetcher: serve(release()), now: clock('2026-11-25T13:35:00Z') });
  const before = fs.readdirSync(first.dir).map((f) => [f, sha256(fs.readFileSync(path.join(first.dir, f)))]);

  const corrected = release({ mom: '0.5', text: 'increased 0.5' }, { oct: '101.500' });
  const second = await capture({ spec: SPEC, root, fetcher: serve(corrected), now: clock('2026-11-25T15:00:00Z') });
  assert.equal(second.outcome, 'captured');
  assert.notEqual(second.dir, first.dir);
  assert.equal(second.manifest.relation.kind, 'correction');
  assert.equal(second.manifest.relation.supersedes, first.capture_id);
  assert.deepEqual([...second.manifest.relation.changed_values].sort(), ['level_oct', 'mom_api', 'mom_table', 'mom_text']);
  assert.equal(second.manifest.admission.status, 'held_for_human_review');

  // The first capture is untouched and still rebuilds to its own values.
  assert.deepEqual(fs.readdirSync(first.dir).map((f) => [f, sha256(fs.readFileSync(path.join(first.dir, f)))]), before);
  assert.equal(rebuild(first.dir).ok, true);
  assert.equal(rebuild(second.dir).ok, true);
  assert.equal(rebuild(first.dir).values.mom_table.value, 0.4);
  assert.equal(rebuild(second.dir).values.mom_table.value, 0.5);

  // Fetching the corrected version again adds a log line, not a third folder.
  const again = await capture({ spec: SPEC, root, fetcher: serve(corrected), now: clock('2026-11-25T16:00:00Z') });
  assert.equal(again.outcome, 'unchanged');
  assert.equal(listCaptures(root, SPEC.release_id).length, 2);
  assert.deepEqual(lines(root).map((l) => l.outcome), ['captured', 'captured', 'unchanged']);
});

test('feed disagreement: the API and the release table differ, both are kept, and the record is held', async () => {
  const root = tmp();
  const r = await capture({ spec: SPEC, root, fetcher: serve(release({}, { oct: '101.500' })), now: clock('2026-11-25T13:35:00Z') });
  const m = r.manifest;
  const check = m.extraction.cross_checks.find((c) => c.name === 'API levels vs table');
  assert.equal(check.result, 'disagree');
  assert.equal(check.a_value, 0.5);
  assert.equal(check.b_value, 0.4);
  assert.equal(m.extraction.values.mom_api.value, 0.5);
  assert.equal(m.extraction.values.mom_table.value, 0.4);
  assert.equal(m.admission.status, 'held_for_human_review');
  assert.ok(m.admission.reasons.some((x) => x.startsWith('sources disagree: API levels vs table')));
  assert.ok(fs.existsSync(path.join(r.dir, 'page.html')) && fs.existsSync(path.join(r.dir, 'api.json')));
});

test('a value published as a dash is recorded as not published, never as zero', async () => {
  const root = tmp();
  const r = await capture({ spec: SPEC, root, fetcher: serve(release({ mom: '-' }, { sep: '-' })), now: clock('2026-11-25T13:35:00Z') });
  const v = r.manifest.extraction.values;
  assert.equal(v.mom_table.status, 'not_published');
  assert.equal(v.mom_table.value, null);
  assert.equal(v.level_sep.status, 'not_published');
  assert.equal(v.mom_api.status, 'not_computable');
  assert.ok(r.manifest.extraction.cross_checks.every((c) => c.result === 'not_comparable'));
  assert.equal(r.manifest.admission.status, 'held_for_human_review');
});

test('if the table layout moves, extraction fails loudly and the files are still archived', async () => {
  const root = tmp();
  const r = await capture({ spec: SPEC, root, fetcher: serve(release({ header: 'Nov. 2026' })), now: clock('2026-11-25T13:35:00Z') });
  const v = r.manifest.extraction.values.mom_table;
  assert.equal(v.status, 'error');
  assert.match(v.error, /column header is "Nov\. 2026"/);
  assert.equal(r.manifest.admission.status, 'held_for_human_review');
  assert.ok(fs.existsSync(path.join(r.dir, 'page.html')));
});

test('a failed download creates no capture and is logged', async () => {
  const root = tmp();
  const r = await capture({ spec: SPEC, root, fetcher: serve(release(), 404), now: clock('2026-11-25T13:35:00Z') });
  assert.equal(r.outcome, 'fetch_failed');
  assert.equal(listCaptures(root, SPEC.release_id).length, 0);
  assert.equal(lines(root)[0].outcome, 'fetch_failed');
});

test('a capture folder or file that already exists is never overwritten', () => {
  const dir = path.join(tmp(), 'REL', 'cap');
  writeOnce(dir, [['a.txt', 'first']]);
  assert.throws(() => writeOnce(dir, [['b.txt', 'second']]), /EEXIST/);
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'first');
});

test('US Eastern release times convert correctly in winter and summer', () => {
  assert.equal(easternToUtc('8:30 a.m.', 'November 25, 2026'), '2026-11-25T13:30:00Z');
  assert.equal(easternToUtc('8:30 a.m.', 'July 30, 2026'), '2026-07-30T12:30:00Z');
  assert.equal(easternToUtc('10:00 a.m.', 'March 9, 2026'), '2026-03-09T14:00:00Z');
});
