/**
 * Money Rule Test Bench: draft brake state machine (reviewer packet v0.3.1, 2026-12-04).
 * Status: draft for referee review. Not wired into the frozen 0.7.1 engine (src/engine.mjs),
 * whose brakeRule implements the earlier two-reading rule. Expect changes after review.
 *
 * Readings carry the PUBLISHED gap in thousandths of a log point, as an integer:
 * 3.000 log points = 3000, so the brake works on exact integers and never on logarithms.
 * Row numbers match the operative transition table in the reviewer packet, section 2.
 */
import {q} from '../rational.mjs';

export const ENTRY_MILLI = 3000;   // qualifies when the published gap is strictly above 3.000 log points
export const RELEASE_MILLI = 1000; // releases when the published gap is 1.000 log points or less

/**
 * Every state also remembers the last decision date it processed (last). Each step needs a decision
 * date strictly after it, so one reading can never count twice and dates can't run backwards.
 * Dates are ISO 'YYYY-MM-DD' strings, compared as strings.
 */
export const OFF = Object.freeze({state: 'OFF', last: null});
const off = last => Object.freeze({state: 'OFF', last});
/** ARMED remembers the decision date of the qualifying high (d) and skipped dates since (s: 0 or 1). */
export const armed = (d, s = 0, last = d) => Object.freeze({state: 'ARMED', d, s, last});
/** ON remembers the target it must hold on missing, stale or invalid dates. */
export const on = (bstar, last = null) => Object.freeze({state: 'ON', bstar: q(bstar).toString(), last});

const KINDS = new Set(['available', 'stale', 'missing', 'invalid']);

/** Any malformed reading is treated as invalid; for the brake, invalid behaves like missing. */
export function normalizeReading(r) {
  if (!r || !KINDS.has(r.kind)) return {kind: 'invalid', date: r?.date ?? null, reason: 'UNKNOWN_READING_KIND'};
  if (r.kind === 'available' && !Number.isSafeInteger(r.gapMilli)) return {kind: 'invalid', date: r.date ?? null, reason: 'GAP_NOT_A_PUBLISHED_INTEGER'};
  return r;
}

/** Floor stock: 1% of R (READING: targeted whether or not the brake is on). */
export const floorTarget = ({R}) => q(R).mul('1/100');

/**
 * B* = 1% of R + min(lambda x gap x M, 3% of M), with gap as a decimal = gapMilli / 100000.
 * READING: the 3% cap applies to the gap-driven part only. lambda = 1/2 is a candidate value.
 */
export function brakeTarget({R, M, gapMilli, lambda = '1/2'}) {
  const gap = q(gapMilli).div(100000);
  const part = q(lambda).mul(gap).mul(M).max(0).min(q(M).mul('3/100'));
  return floorTarget({R}).add(part);
}

/** Offer = max(0, target - bills still outstanding after this period's maturities). */
export const netOffer = (target, outstandingAfterMaturities = '0') => q(target).sub(outstandingAfterMaturities).max(0);

/**
 * One decision date. ctx = {R, M, lambda, outstandingAfterMaturities}, with R and M taken from the
 * last published daily ledger close before the decision date. Returns the next state, the table row,
 * the offer target and net offer, and whether new brake-component bills may be offered.
 */
export function step(state, reading, ctx) {
  const date = reading?.date;
  const reject = note => ({next: state, row: 0, rejected: true, reading: reading ?? null, offerTarget: null, offer: null, newBrakeComponentBills: false, note});
  if (typeof date !== 'string' || date === '') return reject('DECISION_DATE_REQUIRED');
  if (state?.last != null && !(date > state.last)) return reject('DATE_NOT_AFTER_LAST_DECISION');
  const r = normalizeReading(reading);
  const skipped = r.kind !== 'available';
  const out = (next, row, target, brakeBills, note, extra = {}) => ({
    next, row, reading: r, offerTarget: target.toString(),
    offer: netOffer(target, ctx.outstandingAfterMaturities).toString(),
    newBrakeComponentBills: brakeBills, note: note ?? null, ...extra,
  });
  const floor = floorTarget(ctx);
  switch (state?.state) {
    case 'OFF':
      if (skipped) return out(off(date), 3, floor, false, r.kind === 'invalid' ? 'INVALID_TREATED_AS_MISSING' : 'NEITHER_LOW_NOR_RESET');
      return r.gapMilli > ENTRY_MILLI ? out(armed(date, 0), 1, floor, false, 'FIRST_QUALIFYING_HIGH') : out(off(date), 2, floor, false);
    case 'ARMED':
      if (skipped) return state.s === 0
        ? out(armed(state.d, 1, date), 6, floor, false, 'ONE_SKIPPED_DATE_ALLOWED')
        : out(off(date), 7, floor, false, 'SECOND_CONSECUTIVE_SKIP_EXPIRES_FIRST_HIGH');
      if (r.gapMilli > ENTRY_MILLI) { const t = brakeTarget({...ctx, gapMilli: r.gapMilli}); return out(on(t, date), 4, t, true, 'ENGAGED'); }
      return out(off(date), 5, floor, false, 'LOW_BREAKS_SUCCESSIVE');
    case 'ON':
      if (skipped) { const t = q(state.bstar); return out(on(t, date), 10, t, true, 'B_STAR_HELD_NO_RAISE'); }
      if (r.gapMilli > RELEASE_MILLI) { const t = brakeTarget({...ctx, gapMilli: r.gapMilli}); return out(on(t, date), 8, t, true, 'STAYS_ON'); }
      return out(off(date), 9, floor, false, 'RELEASED', {closeDirectSaleWindow: true, honorReservedAwards: true});
    default:
      throw new TypeError('Unknown brake state');
  }
}

/** Run a sequence of readings from a starting state; returns every step for inspection. */
export function run(start, readings, ctx) {
  const steps = [];
  let s = start;
  for (const rd of readings) { const r = step(s, rd, typeof ctx === 'function' ? ctx(steps.length) : ctx); steps.push(r); s = r.next; }
  return steps;
}
