// Release capture-and-rebuild fixture (People's Money Lab, private prototype).
//
// Saves an official release exactly as the agency served it, fingerprints every file, reads the
// official release time and the needed numbers out of those saved bytes, and records where each
// number came from (file, table or sheet, row, column, units). Anyone can later re-read the same
// numbers from the same bytes with rebuild(). Nothing here uses AI, Lean or a blockchain.
//
// Rules this file enforces:
//   - A capture folder is written once. Nothing already archived is edited or deleted.
//   - A later capture that differs from an earlier one is kept beside it and linked (supersedes).
//   - A capture taken too long after the official release time is marked recovered_later.
//   - A value published as a dash or "n.a." is recorded as not published, never as zero.
//   - When two sources inside a release disagree, both are kept and the record is held for a
//     recorded human decision. Nothing picks a winner silently.
//   - Records are admitted only by the documented rule in admission(); everything else is held.
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCHEMA = 'pml-release-capture/0.1';
export const UA = 'Mozilla/5.0 (compatible; PeoplesMoneyLab/1.0; hello@peoplesmoneyproject.org)';
export const ADMISSION_RULE = 'A1: admit only a release-day capture whose required values were all read, whose cross-checks all agree, and which is the first capture of its release. Hold everything else for a recorded human decision.';
export const LIMITS = [
  'A SHA-256 fingerprint shows these bytes have not changed since the fingerprint was recorded. It does not show they are what the agency served.',
  'A Bitcoin timestamp, if added, shows the manifest existed no later than its block. It does not show the manifest existed earlier, or that the files are genuine.',
  'Showing the files are genuine needs an independent witness: a second archive, the agency\'s own later record, or another party\'s capture of the same release.',
  'recovered_later means the files were fetched after the release-day window. They may differ from what was first published.',
];

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
export const extractorSha256 = () => sha256(fs.readFileSync(fileURLToPath(import.meta.url)));

export function roundTo(v, d) {
  const f = 10 ** d;
  return Number((Math.round((v + Math.sign(v) * Number.EPSILON) * f) / f).toFixed(d));
}

// ---------- text, HTML and XLSX readers (standard library only) ----------

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENT[e.toLowerCase()] ?? m;
  }).replace(/ /g, ' ');
}

export function htmlToText(html) {
  return decodeEntities(html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

const cellText = (h) => decodeEntities(h.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

export function htmlTables(html) {
  return [...html.matchAll(/<table\b[\s\S]*?<\/table>/gi)].map((tm) => {
    const t = tm[0];
    const cap = t.match(/<caption\b[^>]*>([\s\S]*?)<\/caption>/i);
    const rows = [...t.matchAll(/<tr\b[\s\S]*?<\/tr>/gi)]
      .map((r) => [...r[0].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => cellText(c[1])));
    return { caption: cap ? cellText(cap[1]) : '', rows };
  });
}

function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip (xlsx) file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('damaged zip directory');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + csize);
    out.set(name, method === 0 ? data : method === 8 ? inflateRawSync(data) : null);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const attr = (tag, name) => {
  const m = tag.match(new RegExp('\\s' + name.replace(':', '\\:') + '="([^"]*)"'));
  return m ? m[1] : null;
};

function parseSheet(xml, shared) {
  const rows = [];
  for (const rm of xml.replace(/<row\b[^>]*\/>/g, '').matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const cells = {};
    for (const cm of rm[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const head = '<c' + cm[1] + '>';
      const col = attr(head, 'r').replace(/\d+/g, '');
      const t = attr(head, 't');
      const inner = cm[2] || '';
      let v = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      if (t === 's') v = shared[Number(v)];
      else if (t === 'inlineStr') v = decodeEntities((inner.match(/<t[^>]*>([\s\S]*?)<\/t>/) || [])[1] ?? '');
      else if (t === 'str' || t === 'e') v = v == null ? null : decodeEntities(v);
      else if (t === 'b') v = v === '1';
      else v = v == null ? null : Number(v);
      cells[col] = v;
    }
    rows.push({ r: Number(attr('<row' + rm[1] + '>', 'r')), cells });
  }
  return rows;
}

export function readXlsx(buf) {
  const z = unzip(buf);
  const txt = (n) => { const b = z.get(n); return b ? b.toString('utf8') : null; };
  const shared = [];
  const ss = txt('xl/sharedStrings.xml');
  if (ss) {
    for (const si of ss.match(/<si>[\s\S]*?<\/si>/g) || []) {
      shared.push(decodeEntities((si.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').match(/<t[^>]*>[\s\S]*?<\/t>/g) || [])
        .map((t) => t.replace(/<[^>]+>/g, '')).join('')));
    }
  }
  const rel = {};
  for (const m of (txt('xl/_rels/workbook.xml.rels') || '').matchAll(/<Relationship\b[^>]*>/g)) rel[attr(m[0], 'Id')] = attr(m[0], 'Target');
  const sheets = {};
  for (const m of txt('xl/workbook.xml').matchAll(/<sheet\b[^>]*>/g)) {
    const target = rel[attr(m[0], 'r:id')];
    sheets[decodeEntities(attr(m[0], 'name'))] = parseSheet(txt(target.startsWith('/') ? target.slice(1) : 'xl/' + target), shared);
  }
  return sheets;
}

// ---------- values ----------

const MISSING = new Set(['', '-', '–', '—', '...', '....', '(NA)', 'NA', 'n.a.', '(D)', '(X)']);

function toValue(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return { status: 'ok', value: raw };
  if (raw == null) return { status: 'not_published', value: null, raw: null };
  const s = String(raw).trim();
  if (MISSING.has(s)) return { status: 'not_published', value: null, raw: s };
  const clean = s.replace(/,/g, '');
  if (/^-?\d+(\.\d+)?$/.test(clean)) return { status: 'ok', value: Number(clean), raw: s };
  return { status: 'error', value: null, raw: s, error: `not a number: "${s}"` };
}

function publish(result, loc) {
  if (result.status === 'ok' && typeof result.value === 'number' && Number.isInteger(loc.decimals)) {
    result.value = roundTo(result.value, loc.decimals);
  }
  return { ...result, units: loc.units ?? null, source: describe(loc) };
}

function describe(loc) {
  const { units, decimals, required, note, ...where } = loc;
  return where;
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

// "8:30 a.m." + "November 25, 2026", US Eastern time -> UTC ISO string. Handles EST and EDT.
export function easternToUtc(timeText, dateText) {
  const tm = timeText.match(/(\d{1,2}):(\d{2})\s*([ap])\.?\s*m\.?/i);
  const dm = dateText.match(/([A-Za-z]+)\.?\s+(\d{1,2}),\s*(\d{4})/);
  if (!tm || !dm) throw new Error(`cannot read a date and time from "${timeText}" "${dateText}"`);
  const h = (Number(tm[1]) % 12) + (tm[3].toLowerCase() === 'p' ? 12 : 0), mi = Number(tm[2]);
  const mo = MONTHS.findIndex((m) => m.startsWith(dm[1].toLowerCase().slice(0, 3))) + 1;
  const y = Number(dm[3]), day = Number(dm[2]);
  if (mo < 1) throw new Error(`unknown month "${dm[1]}"`);
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
  for (const off of [5, 4]) {
    const d = new Date(Date.UTC(y, mo - 1, day, h + off, mi));
    const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
    if (+p.year === y && +p.month === mo && +p.day === day && +p.hour % 24 === h && +p.minute === mi) return d.toISOString().replace('.000Z', 'Z');
  }
  throw new Error('time does not exist in US Eastern time');
}

// ---------- locators: how a number is found inside an archived file ----------

function need(files, name) {
  if (!files[name]) throw new Error(`file "${name}" is not in the capture`);
  return files[name];
}

function cached(ctx, key, make) {
  if (!(key in ctx.cache)) ctx.cache[key] = make();
  return ctx.cache[key];
}

const VERB_SIGN = { increased: 1, rose: 1, advanced: 1, decreased: -1, fell: -1, declined: -1, 'was unchanged': 0 };

export function runLocator(loc, ctx) {
  try {
    const { files } = ctx;
    switch (loc.type) {
      case 'bls_api_value': {
        const data = cached(ctx, 'json:' + loc.file, () => JSON.parse(need(files, loc.file).toString('utf8')));
        if (data.status !== 'REQUEST_SUCCEEDED') throw new Error(`BLS API status ${data.status}`);
        const series = data.Results.series.find((s) => s.seriesID === loc.series);
        if (!series) throw new Error(`series ${loc.series} not in the response`);
        const row = series.data.find((d) => `${d.year}-${d.period}` === loc.period);
        if (!row) throw new Error(`period ${loc.period} not in the response`);
        return publish(toValue(row.value), loc);
      }
      case 'xlsx_label_path': {
        const sheets = cached(ctx, 'xlsx:' + loc.file, () => readXlsx(need(files, loc.file)));
        const rows = sheets[loc.sheet];
        if (!rows) throw new Error(`sheet "${loc.sheet}" not found`);
        let i = 0;
        for (const row of rows) {
          if (String(row.cells.A ?? '').trim() === loc.labels[i]) i++;
          if (i === loc.labels.length) return publish({ ...toValue(row.cells[loc.column]), row: row.r }, loc);
        }
        throw new Error(`row path ${loc.labels.join(' > ')} not found`);
      }
      case 'xlsx_cell': {
        const sheets = cached(ctx, 'xlsx:' + loc.file, () => readXlsx(need(files, loc.file)));
        const col = loc.cell.replace(/\d+/g, ''), r = Number(loc.cell.replace(/\D+/g, ''));
        const row = (sheets[loc.sheet] || []).find((x) => x.r === r);
        const v = row ? row.cells[col] : undefined;
        return publish(typeof v === 'string' ? { status: 'ok', value: v } : toValue(v), loc);
      }
      case 'html_table_cell': {
        const tables = cached(ctx, 'tables:' + loc.file, () => htmlTables(need(files, loc.file).toString('utf8')));
        const hits = tables.filter((t) => t.caption.startsWith(loc.caption_starts));
        if (hits.length !== 1) throw new Error(`expected one table starting "${loc.caption_starts}", found ${hits.length}`);
        const t = hits[0];
        if (loc.header) {
          const h = (t.rows[loc.header.row] || [])[loc.header.col];
          if (h !== loc.header.text) throw new Error(`column header is "${h}", expected "${loc.header.text}" (the table layout may have moved)`);
        }
        const rows = t.rows.filter((r) => r[0] === loc.row);
        if (rows.length !== 1) throw new Error(`expected one row "${loc.row}", found ${rows.length}`);
        return publish(toValue(rows[0][loc.col]), loc);
      }
      case 'text_number': {
        const text = cached(ctx, 'text:' + loc.file, () => htmlToText(need(files, loc.file).toString('utf8')));
        const m = text.match(new RegExp(loc.pattern));
        if (!m) throw new Error(`text pattern not found: ${loc.pattern}`);
        if (m.groups?.verb) {
          const sign = VERB_SIGN[m.groups.verb.toLowerCase()];
          if (sign === undefined) throw new Error(`unknown verb "${m.groups.verb}"`);
          return publish({ status: 'ok', value: sign === 0 ? 0 : sign * Number(m.groups.num), raw: m[0] }, loc);
        }
        return publish({ ...toValue(m[1]), raw: m[0] }, loc);
      }
      case 'text_match': {
        const text = cached(ctx, 'text:' + loc.file, () => htmlToText(need(files, loc.file).toString('utf8')));
        const m = text.match(new RegExp(loc.pattern));
        if (!m) throw new Error(`text pattern not found: ${loc.pattern}`);
        return publish({ status: 'ok', value: m[1], raw: m[0] }, loc);
      }
      case 'release_time_eastern': {
        const text = cached(ctx, 'text:' + loc.file, () => htmlToText(need(files, loc.file).toString('utf8')));
        const m = text.match(new RegExp(loc.pattern));
        if (!m) throw new Error(`release time not found: ${loc.pattern}`);
        return publish({ status: 'ok', value: easternToUtc(m.groups.time, m.groups.date), raw: m[0] }, loc);
      }
      default:
        throw new Error(`unknown locator type "${loc.type}"`);
    }
  } catch (e) {
    return { status: 'error', value: null, error: e.message, units: loc.units ?? null, source: describe(loc) };
  }
}

function runDerived(d, values) {
  const src = { type: d.type, from: [d.current, d.prior], decimals: d.decimals };
  if (d.type !== 'pct_change') return { status: 'error', value: null, error: `unknown derived type "${d.type}"`, source: src };
  const c = values[d.current], p = values[d.prior];
  if (c?.status !== 'ok' || p?.status !== 'ok') return { status: 'not_computable', value: null, units: d.units ?? null, source: src };
  return { status: 'ok', value: roundTo((c.value / p.value - 1) * 100, d.decimals), units: d.units ?? null, source: src };
}

export function extractAll(spec, files) {
  const ctx = { files, cache: {} };
  const values = {};
  for (const [id, loc] of Object.entries(spec.measures)) values[id] = runLocator(loc, ctx);
  for (const [id, d] of Object.entries(spec.derived || {})) values[id] = runDerived(d, values);
  const release_time = runLocator(spec.release_time, ctx);
  const reference = runLocator(spec.reference_period, ctx);
  return { values, release_time, reference };
}

export function crossCheck(spec, values) {
  return (spec.cross_checks || []).map((c) => {
    const a = values[c.a], b = values[c.b];
    if (a?.status !== 'ok' || b?.status !== 'ok') return { ...c, a_value: a?.value ?? null, b_value: b?.value ?? null, result: 'not_comparable' };
    const gap = roundTo(Math.abs(a.value - b.value), 6);
    return { ...c, a_value: a.value, b_value: b.value, gap, result: gap <= c.tolerance ? 'agree' : 'disagree' };
  });
}

export function admission({ spec, values, checks, release_time, recovered_later, relation }) {
  const reasons = [];
  if (release_time.status !== 'ok') reasons.push('official release time could not be read from the archived files');
  if (recovered_later) reasons.push(`recovered later: fetched more than ${spec.release_day_window_hours} hours after the official release time, so this capture cannot show what was published on release day`);
  for (const [id, v] of Object.entries(values)) {
    const required = (spec.measures[id] ?? spec.derived?.[id])?.required !== false;
    if (required && v.status !== 'ok') reasons.push(`required value ${id} is ${v.status}${v.error ? ': ' + v.error : ''}`);
  }
  for (const c of checks) {
    if (c.result === 'disagree') reasons.push(`sources disagree: ${c.name} (${c.a_value} vs ${c.b_value}); both are kept`);
    if (c.result === 'not_comparable') reasons.push(`cross-check could not run: ${c.name}`);
  }
  if (relation.kind !== 'first_capture') reasons.push(`later capture of a release already archived (${relation.kind}); the earlier capture stays on record`);
  return reasons.length
    ? { status: 'held_for_human_review', reasons, rule: ADMISSION_RULE }
    : { status: 'admitted_by_rule', reasons: [], rule: ADMISSION_RULE };
}

// ---------- archive on disk ----------

export function listCaptures(root, releaseId) {
  const dir = path.join(root, releaseId);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(dir, d.name, 'manifest.json')))
    .map((d) => ({ dir: path.join(dir, d.name), ...JSON.parse(fs.readFileSync(path.join(dir, d.name, 'manifest.json'), 'utf8')) }))
    .sort((a, b) => a.first_fetch_utc.localeCompare(b.first_fetch_utc) || a.capture_id.localeCompare(b.capture_id));
}

export function appendLog(root, entry) {
  fs.mkdirSync(root, { recursive: true });
  fs.appendFileSync(path.join(root, 'attempts.jsonl'), JSON.stringify(entry) + '\n');
}

// Write a new capture folder. Fails if the folder or any file already exists: nothing is overwritten.
export function writeOnce(dir, entries) {
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.mkdirSync(dir);
  for (const [name, body] of entries) fs.writeFileSync(path.join(dir, name), body, { flag: 'wx' });
}

function sameValue(a, b) {
  return !!a && !!b && a.status === b.status && a.value === b.value;
}

export async function httpFetch(f) {
  const init = { method: f.method || 'GET', headers: { 'User-Agent': UA } };
  if (f.json_body) { init.body = JSON.stringify(f.json_body); init.headers['Content-Type'] = 'application/json'; }
  const r = await fetch(f.url, init);
  return { status: r.status, contentType: r.headers.get('content-type'), body: Buffer.from(await r.arrayBuffer()) };
}

// Capture one release described by `spec` into `root`. `fetcher` and `now` can be replaced in tests.
export async function capture({ spec, root, fetcher = httpFetch, now = () => new Date() }) {
  const fetched = [];
  for (const f of spec.files) {
    const at = now().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const r = await fetcher(f);
    fetched.push({ spec: f, at, ...r });
  }
  const fileRecords = fetched.map((f) => ({
    file: f.spec.name, url: f.spec.url, method: f.spec.method || 'GET', http_status: f.status,
    content_type: f.contentType ?? null, bytes: f.body.length, sha256: sha256(f.body), fetched_at_utc: f.at,
  }));
  const first = fetched[0].at, last = fetched.at(-1).at;
  const log = { release_id: spec.release_id, attempted_at_utc: first };

  const failed = fileRecords.filter((f) => f.http_status !== 200);
  if (failed.length) {
    appendLog(root, { ...log, outcome: 'fetch_failed', files: failed.map((f) => ({ file: f.file, http_status: f.http_status })) });
    return { outcome: 'fetch_failed' };
  }

  const files = Object.fromEntries(fetched.map((f) => [f.spec.name, f.body]));
  const { values, release_time, reference } = extractAll(spec, files);

  // Has the release we expect actually appeared? If not (a late release), log the attempt only.
  if (reference.status !== 'ok' || reference.value !== spec.reference_period.expect) {
    appendLog(root, { ...log, outcome: 'not_yet_published', expected: spec.reference_period.expect, found: reference.value ?? reference.error, sha256: fileRecords.map((f) => f.sha256) });
    return { outcome: 'not_yet_published', found: reference.value ?? null };
  }

  const prior = listCaptures(root, spec.release_id).at(-1);
  let relation = { kind: 'first_capture' };
  if (prior) {
    const sameBytes = prior.files.length === fileRecords.length && fileRecords.every((fr) => prior.files.find((p) => p.file === fr.file)?.sha256 === fr.sha256);
    if (sameBytes) {
      appendLog(root, { ...log, outcome: 'unchanged', matches_capture: prior.capture_id });
      return { outcome: 'unchanged', capture_id: prior.capture_id };
    }
    const changed = Object.keys(values).filter((k) => !sameValue(values[k], prior.extraction.values[k]));
    const changedFiles = fileRecords.filter((fr) => prior.files.find((p) => p.file === fr.file)?.sha256 !== fr.sha256).map((f) => f.file);
    relation = changed.length
      ? { kind: 'correction', supersedes: prior.capture_id, changed_values: changed, changed_files: changedFiles }
      : { kind: 'republished_same_values', supersedes: prior.capture_id, changed_files: changedFiles };
  }

  const official = release_time.status === 'ok' ? release_time.value : null;
  const hoursAfter = official ? roundTo((Date.parse(first) - Date.parse(official)) / 3.6e6, 2) : null;
  const recovered_later = hoursAfter == null || hoursAfter > spec.release_day_window_hours;
  const slip = official && spec.scheduled_release_time_utc ? Math.round((Date.parse(official) - Date.parse(spec.scheduled_release_time_utc)) / 60000) : null;
  const checks = crossCheck(spec, values);
  const adm = admission({ spec, values, checks, release_time, recovered_later, relation });

  const capture_id = `${first.replace(/[-:]/g, '')}-${sha256(fileRecords.map((f) => f.sha256).join('\n')).slice(0, 8)}`;
  const manifest = {
    schema: SCHEMA,
    release_id: spec.release_id,
    agency: spec.agency,
    release: spec.release,
    reference_period: spec.reference_period.expect,
    capture_id,
    official_release_time_utc: official,
    official_release_time_source: release_time,
    scheduled_release_time_utc: spec.scheduled_release_time_utc ?? null,
    schedule_slip_minutes: slip,
    first_fetch_utc: first,
    last_fetch_utc: last,
    hours_after_release: hoursAfter,
    release_day_window_hours: spec.release_day_window_hours,
    recovered_later,
    relation,
    files: fileRecords,
    extraction: { extractor: 'archive/lib.mjs', extractor_sha256: extractorSha256(), spec, reference, values, cross_checks: checks },
    admission: adm,
    limits: LIMITS,
  };
  const dir = path.join(root, spec.release_id, capture_id);
  writeOnce(dir, [...fetched.map((f) => [f.spec.name, f.body]), ['manifest.json', JSON.stringify(manifest, null, 1) + '\n']]);
  appendLog(root, { ...log, outcome: 'captured', capture_id, relation: relation.kind, admission: adm.status });
  return { outcome: 'captured', capture_id, dir, manifest };
}

// Re-read every number from a capture's own bytes and compare with what its manifest recorded.
export function rebuild(dir) {
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const problems = [];
  const files = {};
  for (const f of m.files) {
    const p = path.join(dir, f.file);
    if (!fs.existsSync(p)) { problems.push(`${f.file}: missing`); continue; }
    const b = fs.readFileSync(p);
    if (b.length !== f.bytes || sha256(b) !== f.sha256) problems.push(`${f.file}: fingerprint does not match the manifest`);
    files[f.file] = b;
  }
  if (problems.length) return { ok: false, problems, manifest: m };
  const { values, release_time, reference } = extractAll(m.extraction.spec, files);
  const show = (v) => (v ? `${v.status}${v.value != null ? ' ' + v.value : ''}` : 'absent');
  for (const [k, v] of Object.entries(m.extraction.values)) {
    if (!sameValue(v, values[k])) problems.push(`${k}: manifest has ${show(v)}, rebuild gives ${show(values[k])}`);
  }
  for (const k of Object.keys(values)) if (!(k in m.extraction.values)) problems.push(`${k}: not in the manifest`);
  if (!sameValue(m.official_release_time_source, release_time)) problems.push(`official release time: manifest has ${show(m.official_release_time_source)}, rebuild gives ${show(release_time)}`);
  if (!sameValue(m.extraction.reference, reference)) problems.push(`reference period: manifest has ${show(m.extraction.reference)}, rebuild gives ${show(reference)}`);
  const checks = crossCheck(m.extraction.spec, values);
  checks.forEach((c, i) => { if (c.result !== m.extraction.cross_checks[i]?.result) problems.push(`cross-check ${c.name}: manifest has ${m.extraction.cross_checks[i]?.result}, rebuild gives ${c.result}`); });
  return { ok: problems.length === 0, problems, manifest: m, values, extractor_changed: extractorSha256() !== m.extraction.extractor_sha256 };
}
