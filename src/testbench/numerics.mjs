/**
 * Money Rule Test Bench: draft numerical policy (reviewer packet v0.3.1, 2026-12-04).
 * Everything here is exact rational or integer arithmetic. No floating point is used for any
 * quantity that feeds a threshold, a cap or a payment.
 *
 * - lnEnclosure: a certified enclosure [lo, hi] of ln(r) for rational r > 0.
 * - publishGapMilli: the published gap in thousandths of a log point, rounded half to even,
 *   refining precision until the enclosure no longer straddles a rounding boundary.
 * - growthEnclosure: g = min(0.04, max(0, trend - lambda x gap)) over the gap enclosure.
 * - quarterlyFactor: the largest 12-decimal factor F with F^4 <= 1 + g (exact integer check),
 *   i.e. the certified 4th root rounded down, so four steps never compound above 1 + g.
 */
import {q} from '../rational.mjs';

/** ln r = 2 atanh(z), z = (r - 1)/(r + 1). Partial sums bound |atanh| from below; the tail is bounded above. */
export function lnEnclosure(r, terms = 16) {
  r = q(r);
  if (r.cmp(0) <= 0) throw new RangeError('ln needs r > 0');
  const z = r.sub(1).div(r.add(1));
  const negative = z.cmp(0) < 0;
  const a = negative ? z.neg() : z;           // 0 <= a < 1
  const a2 = a.mul(a);
  let t = a, s = q(0);
  for (let k = 0; k < terms; k++) { s = s.add(t.div(2 * k + 1)); t = t.mul(a2); }
  const tail = t.div(q(2 * terms + 1).mul(q(1).sub(a2))); // remainder <= a^(2N+1) / ((2N+1)(1 - a^2))
  let lo = s.mul(2), hi = s.add(tail).mul(2);
  if (negative) [lo, hi] = [hi.neg(), lo.neg()];
  return {lo, hi};
}

/** Round a rational to the nearest integer, ties to even. */
export function roundHalfEven(x) {
  x = q(x);
  const fl = x.n >= 0n ? x.n / x.d : -((-x.n + x.d - 1n) / x.d);
  const rem2 = (x.n - fl * x.d) * 2n; // twice the fractional part, times d
  if (rem2 < x.d) return fl;
  if (rem2 > x.d) return fl + 1n;
  return fl % 2n === 0n ? fl : fl + 1n;
}

const TINY = q('1e-14');

/** Published gap = round_half_even(100000 x ln(P / Pstar)) in thousandths of a log point. */
export function publishGapMilli(P, Pstar = '100') {
  P = q(P); Pstar = q(Pstar);
  if (P.cmp(0) <= 0 || Pstar.cmp(0) <= 0) return {status: 'INVALID_INPUT', reason: 'PRICE_NOT_POSITIVE'};
  const r = P.div(Pstar);
  for (const terms of [8, 16, 32, 64, 128]) {
    const {lo, hi} = lnEnclosure(r, terms);
    const a = roundHalfEven(lo.mul(100000)), b = roundHalfEven(hi.mul(100000));
    if (a === b && hi.sub(lo).cmp(TINY) <= 0) return {status: 'OK', gapMilli: Number(a), gapLo: lo, gapHi: hi, terms};
  }
  return {status: 'NEEDS_PRECISION', reason: 'ENCLOSURE_STRADDLES_ROUNDING_BOUNDARY'};
}

const clampG = g => q(g).max(0).min('4/100');

/** g is decreasing in the gap, so the enclosure endpoints swap. */
export function growthEnclosure({trend, lambda = '1/2', gapLo, gapHi}) {
  return {gLo: clampG(q(trend).sub(q(lambda).mul(gapHi))), gHi: clampG(q(trend).sub(q(lambda).mul(gapLo)))};
}

function iroot4(x) { // floor(x^(1/4)) for BigInt x >= 0
  if (x < 2n) return x;
  let lo = 0n, hi = 1n;
  while (hi ** 4n <= x) hi *= 2n;
  while (lo < hi - 1n) { const mid = (lo + hi) / 2n; if (mid ** 4n <= x) lo = mid; else hi = mid; }
  return lo;
}

export const FACTOR_DECIMALS = 12;

/** Largest F = k / 10^12 with F^4 <= 1 + g, checked exactly. Use the lower end of g's enclosure. */
export function quarterlyFactor(g) {
  g = q(g);
  if (g.cmp(0) < 0 || g.cmp('4/100') > 0) throw new RangeError('g must lie in [0, 0.04]');
  const S = 10n ** BigInt(FACTOR_DECIMALS);
  const onePlusG = q(1).add(g);
  const k = iroot4((onePlusG.n * S ** 4n) / onePlusG.d);
  return q(k).div(S);
}
