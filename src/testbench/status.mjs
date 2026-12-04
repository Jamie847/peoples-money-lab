/**
 * Money Rule Test Bench: draft quarterly signal with an explicit status (G11, reviewer packet v0.3.1).
 * Total: every input, including malformed values, returns exactly one status:
 * OK, STALE, MISSING, INVALID_INPUT or POLICY_UNDEFINED. Nothing throws.
 *
 * Bad data involves three separate decisions, reported in separate fields:
 *   carriesTarget            hold the last verified target (settled, section 11a.8)
 *   newAuthorization         may fresh money be authorized? Working choice (Dec 4, for referee review):
 *                            NOT_ALLOWED on any status other than OK. Bad data can't create new money.
 *   honorsAuthorizedPayments installments already authorized continue (settled; the book's late-data rule)
 * No issuance occurs before a first verified target.
 *
 * Price window (settled working decision): three consecutive calendar months for which both CPI-U and
 * the PCE price index have been published, first-release values. A repeated window is STALE and is not
 * a new brake reading.
 */
import {q, sum} from '../rational.mjs';
import {publishGapMilli, growthEnclosure, quarterlyFactor} from './numerics.mjs';

const monthIndex = m => { const x = typeof m === 'string' && /^(\d{4})-(0[1-9]|1[0-2])$/.exec(m); return x ? Number(x[1]) * 12 + Number(x[2]) - 1 : null; };
const parse = v => { try { return v === null || v === undefined ? null : q(v); } catch { return null; } };
const positive = v => { const x = parse(v); return x !== null && x.cmp(0) > 0; };

function decisions(lastVerified, ok) {
  return ok
    ? {carriesTarget: false, carried: null, newAuthorization: 'ALLOWED', honorsAuthorizedPayments: true}
    : {carriesTarget: lastVerified != null, carried: lastVerified ?? null, newAuthorization: 'NOT_ALLOWED', honorsAuthorizedPayments: true};
}

function signal({window, previousWindowKey = null, base, trend, lambda = '1/2', lastVerified = null} = {}) {
  const fail = (status, reason, kind = 'invalid', extra = {}) => ({status, reason, reading: {kind, date: window?.date ?? null, reason}, ...extra, ...decisions(lastVerified, false)});
  if (!base || !positive(base.cpi) || !positive(base.pce)) return fail('POLICY_UNDEFINED', 'PRICE_ANCHOR_UNDECIDED');
  if (!positive(lambda)) return fail('INVALID_INPUT', 'LAMBDA_INVALID');
  if (parse(trend) === null) return fail('INVALID_INPUT', 'TREND_INVALID');
  if (!window) return fail('MISSING', 'NO_COMPLETE_WINDOW', 'missing');
  const {months, cpi, pce, date = null} = window;
  if (!Array.isArray(months) || months.length !== 3 || !Array.isArray(cpi) || cpi.length !== 3 || !Array.isArray(pce) || pce.length !== 3) return fail('INVALID_INPUT', 'WINDOW_SHAPE');
  const idx = months.map(monthIndex);
  if (idx.some(i => i === null) || idx[1] !== idx[0] + 1 || idx[2] !== idx[1] + 1) return fail('INVALID_INPUT', 'MONTHS_NOT_THREE_CONSECUTIVE');
  if (![...cpi, ...pce].every(positive)) return fail('INVALID_INPUT', 'PRICE_NOT_POSITIVE');
  const key = months.join(',');
  if (key === previousWindowKey) return fail('STALE', 'REPEATED_WINDOW', 'stale', {windowKey: key});

  const avg = xs => sum(xs.map(q)).div(3);
  const P = avg(cpi).div(base.cpi).mul(100).add(avg(pce).div(base.pce).mul(100)).div(2);
  const gap = publishGapMilli(P, 100);
  if (gap.status !== 'OK') return fail('POLICY_UNDEFINED', gap.reason ?? gap.status);
  // Two different numbers, on purpose: the ROUNDED published gap drives the brake;
  // the certified LOWER bound on growth drives the quarterly factor.
  const {gLo, gHi} = growthEnclosure({trend, lambda, gapLo: gap.gapLo, gapHi: gap.gapHi});
  return {
    status: 'OK', reason: null, windowKey: key, reading: {kind: 'available', gapMilli: gap.gapMilli, date},
    priceLevel: P.toString(), gapMilli: gap.gapMilli, growthLo: gLo.toString(), growthHi: gHi.toString(),
    quarterlyFactor: quarterlyFactor(gLo).toString(), ...decisions(lastVerified, true),
  };
}

export function quarterlySignal(input) {
  try { return signal(input ?? {}); }
  catch { return {status: 'INVALID_INPUT', reason: 'UNPARSEABLE_INPUT', reading: {kind: 'invalid', date: null, reason: 'UNPARSEABLE_INPUT'}, ...decisions(input?.lastVerified ?? null, false)}; }
}
