/**
 * Money Rule Test Bench: draft quarterly signal with an explicit status (G11, reviewer packet v0.3.1).
 * Every input pattern returns exactly one status: OK, STALE, MISSING, INVALID_INPUT or POLICY_UNDEFINED.
 * A signal status never cancels settlement obligations: installments already fixed continue,
 * an active brake holds B*, and maturing bills are repaid. Those live outside this function.
 *
 * Price window (settled working decision): three consecutive calendar months for which both CPI-U and
 * the PCE price index have been published, first-release values. A repeated window is STALE: the last
 * verified target carries forward and it is not a new brake reading. No issuance before a first verified target.
 */
import {q, sum} from '../rational.mjs';
import {publishGapMilli, growthEnclosure, quarterlyFactor} from './numerics.mjs';

const monthIndex = m => { const x = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(m); return x ? Number(x[1]) * 12 + Number(x[2]) - 1 : null; };
const positive = v => { try { return q(v).cmp(0) > 0; } catch { return false; } };

export function quarterlySignal({window, previousWindowKey = null, base, trend, lambda = '1/2', lastVerified = null}) {
  const hold = {carried: lastVerified, issuanceAllowed: lastVerified !== null};
  if (!base || !positive(base.cpi) || !positive(base.pce)) {
    return {status: 'POLICY_UNDEFINED', reason: 'PRICE_ANCHOR_UNDECIDED', reading: {kind: 'invalid', reason: 'PRICE_ANCHOR_UNDECIDED'}, ...hold};
  }
  if (!window) return {status: 'MISSING', reason: 'NO_COMPLETE_WINDOW', reading: {kind: 'missing'}, ...hold};
  const {months, cpi, pce, date = null} = window;
  if (!Array.isArray(months) || months.length !== 3 || !Array.isArray(cpi) || cpi.length !== 3 || !Array.isArray(pce) || pce.length !== 3) {
    return {status: 'INVALID_INPUT', reason: 'WINDOW_SHAPE', reading: {kind: 'invalid', date}, ...hold};
  }
  const idx = months.map(monthIndex);
  if (idx.some(i => i === null) || idx[1] !== idx[0] + 1 || idx[2] !== idx[1] + 1) {
    return {status: 'INVALID_INPUT', reason: 'MONTHS_NOT_THREE_CONSECUTIVE', reading: {kind: 'invalid', date}, ...hold};
  }
  if (![...cpi, ...pce].every(positive)) return {status: 'INVALID_INPUT', reason: 'PRICE_NOT_POSITIVE', reading: {kind: 'invalid', date}, ...hold};
  const key = months.join(',');
  if (key === previousWindowKey) return {status: 'STALE', reason: 'REPEATED_WINDOW', reading: {kind: 'stale', date}, windowKey: key, ...hold};
  try { q(trend); } catch { return {status: 'INVALID_INPUT', reason: 'TREND_INVALID', reading: {kind: 'invalid', date}, ...hold}; }

  const avg = xs => sum(xs.map(q)).div(3);
  const P = avg(cpi).div(base.cpi).mul(100).add(avg(pce).div(base.pce).mul(100)).div(2);
  const gap = publishGapMilli(P, 100);
  if (gap.status !== 'OK') return {status: 'POLICY_UNDEFINED', reason: gap.reason ?? gap.status, reading: {kind: 'invalid', date}, ...hold};
  const {gLo, gHi} = growthEnclosure({trend, lambda, gapLo: gap.gapLo, gapHi: gap.gapHi});
  const factor = quarterlyFactor(gLo);
  return {
    status: 'OK', windowKey: key, reading: {kind: 'available', gapMilli: gap.gapMilli, date},
    priceLevel: P.toString(), gapMilli: gap.gapMilli, growthLo: gLo.toString(), growthHi: gHi.toString(),
    quarterlyFactor: factor.toString(), issuanceAllowed: true,
  };
}
