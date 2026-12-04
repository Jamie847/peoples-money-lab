// Money Rule Test Bench (draft, reviewer packet v0.3.1, 2026-12-04): boundary fixtures as tests.
// These check that the draft reference code does what the packet's tables say. They are not proofs,
// not a historical replay, and say nothing about prices, output, credit or stability.
import test from 'node:test';
import assert from 'node:assert/strict';
import {q} from '../src/rational.mjs';
import {Engine} from '../src/engine.mjs';
import {clearAuction} from '../src/rules.mjs';
import {OFF, armed, on, step, run, brakeTarget} from '../src/testbench/brake.mjs';
import {newAuthorization, AuthorizationBook, floorCents} from '../src/testbench/issuance.mjs';
import {lnEnclosure, publishGapMilli, quarterlyFactor, roundHalfEven, growthEnclosure} from '../src/testbench/numerics.mjs';
import {quarterlySignal} from '../src/testbench/status.mjs';

const ctx = {R: '1000', M: '900', lambda: '1/2', outstandingAfterMaturities: '0'};
const hi = (d, g = 3500) => ({kind: 'available', gapMilli: g, date: d});
const lo = (d, g = 500) => ({kind: 'available', gapMilli: g, date: d});
const miss = d => ({kind: 'missing', date: d});
const rows = steps => steps.map(s => s.row);

// --- Brake transition table (packet section 2) ---
test('Fixture: high, missing, high engages the brake (rows 1, 6, 4)', () => {
  const s = run(OFF, [hi('2027-01-15'), miss('2027-04-15'), hi('2027-07-15')], ctx);
  assert.deepEqual(rows(s), [1, 6, 4]);
  assert.equal(s.at(-1).next.state, 'ON');
});
test('Fixture: high, missing, missing, high only arms afresh (rows 1, 6, 7, 1)', () => {
  const s = run(OFF, [hi('2027-01-15'), miss('2027-04-15'), miss('2027-07-15'), hi('2027-10-15')], ctx);
  assert.deepEqual(rows(s), [1, 6, 7, 1]);
  assert.deepEqual(s.at(-1).next, armed('2027-10-15', 0));
});
test('Fixture: high, low, high leaves the brake ARMED, not ON', () => {
  const s = run(OFF, [hi('a'), lo('b'), hi('c')], ctx);
  assert.deepEqual(rows(s), [1, 5, 1]);
  assert.equal(s.at(-1).next.state, 'ARMED');
});
test('Fixture: a published 3.000 does not qualify; 3.001 does', () => {
  assert.equal(step(OFF, hi('a', 3000), ctx).next.state, 'OFF');
  assert.equal(step(OFF, hi('a', 3001), ctx).next.state, 'ARMED');
});
test('Fixture: while ON, a published 1.000 releases; 1.001 stays on', () => {
  const start = on('20');
  const rel = step(start, lo('a', 1000), ctx);
  assert.equal(rel.row, 9); assert.equal(rel.next.state, 'OFF'); assert.equal(rel.closeDirectSaleWindow, true);
  const stay = step(start, lo('a', 1001), ctx);
  assert.equal(stay.row, 8); assert.equal(stay.next.state, 'ON');
});
test('Fixture: missing or invalid reading while ON holds B*, offers up to it, never raises it', () => {
  const start = on('25');
  for (const r of [miss('a'), {kind: 'stale', date: 'a'}, {kind: 'invalid', date: 'a'}, {kind: 'available', gapMilli: 3.5, date: 'a'}, {kind: 'bogus', date: 'a'}]) {
    const s = step(start, r, {...ctx, outstandingAfterMaturities: '10'});
    assert.equal(s.row, 10); assert.equal(s.next.state, 'ON'); assert.equal(s.next.bstar, '25');
    assert.equal(s.offerTarget, '25'); assert.equal(s.offer, '15');
  }
});
test('Invalid readings behave like missing ones for the brake (rows 3, 6, 7)', () => {
  const bad = d => ({kind: 'available', gapMilli: '3500', date: d}); // not an integer: invalid
  assert.equal(step(OFF, bad('x'), ctx).row, 3);
  assert.deepEqual(rows(run(OFF, [hi('a'), bad('b'), bad('c')], ctx)), [1, 6, 7]);
});
test('B* = 1% of R + min(lambda x gap x M, 3% of M); offers are netted against maturities', () => {
  assert.ok(brakeTarget({R: '1000', M: '900', gapMilli: 5000}).eq('32.5'));   // 10 + 22.5
  assert.ok(brakeTarget({R: '1000', M: '900', gapMilli: 8000}).eq('37'));     // 10 + capped 27
  const s = step(armed('a'), hi('b', 5000), {...ctx, outstandingAfterMaturities: '30'});
  assert.equal(s.row, 4); assert.equal(s.offer, '5/2');                         // 32.5 - 30
});

// --- Issuance authorization (packet section 3) ---
test('Fixture: target 100, settled R 90, 6 pending gives a new authorization of 4; R stays 90', () => {
  const a = newAuthorization({target: '100', settledR: '90', pending: '6'});
  assert.equal(a.amount, '4'); assert.equal(a.settledR, '90');
});
test('Fixture: a duplicate first installment is rejected and the second installment is untouched', () => {
  const book = new AuthorizationBook();
  const auth = book.authorize('2027Q1', '10');
  assert.deepEqual(auth.installments.map(x => x.amount), ['333/100', '333/100', '167/50']); // 3.33, 3.33, 3.34
  assert.equal(book.credit('2027Q1/1').status, 'PASS');
  assert.equal(book.credit('2027Q1/1').code, 'DUPLICATE_INSTALLMENT');
  assert.equal(book.credit('2027Q1/2').status, 'PASS');
  assert.equal(book.pending(), '167/50');
  assert.equal(book.credit('nope').code, 'UNKNOWN_INSTALLMENT');
  assert.equal(book.authorize('2027Q1', '5').code, 'DUPLICATE_AUTHORIZATION');
});
test('Fixture: from R on target with nothing pending, repayment X plus path growth Y gives I = X + Y', () => {
  const X = '10', Y = '2';
  assert.equal(newAuthorization({target: q(100).add(Y), settledR: q(100).sub(X)}).amount, '12');
});
test('Fixture: target 100, R 108, repayment 10, path growth 2 gives I = 4, not 12', () => {
  assert.equal(newAuthorization({target: '102', settledR: '98'}).amount, '4');
});
test('Authorizations round down to the cent and are never negative', () => {
  assert.equal(newAuthorization({target: '100', settledR: '99.999'}).amount, '0');
  assert.equal(newAuthorization({target: '100', settledR: '120'}).amount, '0');
  assert.ok(floorCents('1.239').eq('1.23')); assert.ok(floorCents('-1.231').eq('-1.24'));
});

// --- Ledger fixtures, using the frozen 0.7.1 accounting engine ---
test('Fixture: a Treasury payment larger than available T is rejected with no overdraft', () => {
  const e = new Engine();
  e.execute({id: 'start', date: e.date, type: 'begin_quarter', path: e.snapshot().R});
  const before = e.snapshot();
  const r = e.execute({id: 'big', date: e.date, type: 'spend', amount: q(before.T).add(1).toString()});
  assert.equal(r.status, 'FAIL'); assert.equal(r.applied, false); assert.deepEqual(e.snapshot(), before);
});
test('Fixture: zero bids leave the whole offer unfilled; maturing bills move B to M with R and T unchanged', () => {
  const zero = clearAuction('5', []);
  assert.equal(zero.filled, '0'); assert.equal(zero.unfilled, '5'); assert.equal(zero.cleared, false);
  const e = new Engine();
  e.execute({id: 'start', date: e.date, type: 'begin_quarter', path: e.snapshot().R});
  const sale = e.execute({id: 'sale', date: e.date, type: 'auction', amount: '2', billId: 'b', maturity: '2027-02-01', convention: 'par-principal-coupon', bids: [{amount: '2', rate: .01}]});
  assert.equal(sale.status, 'PASS');
  const s0 = e.snapshot();
  const m = e.execute({id: 'mat', date: '2027-02-01', type: 'maturity', amount: '2', billId: 'b'});
  assert.equal(m.status, 'PASS');
  const s1 = e.snapshot();
  assert.equal(s1.R, s0.R); assert.equal(s1.T, s0.T); assert.ok(q(s1.B).eq(q(s0.B).sub(2))); assert.ok(q(s1.M).eq(q(s0.M).add(2)));
  // Note: the frozen 0.7.1 engine still treats a short auction as POLICY_UNDEFINED; settling it as a published
  // shortfall (0.7.2 section 11a.2) is not yet implemented there.
});

// --- Numbers (packet section 5) ---
test('ln enclosures are certified: lo <= ln r <= hi, and they tighten with more terms', () => {
  const a = lnEnclosure('1.05', 8), b = lnEnclosure('1.05', 16);
  const ref = Math.log(1.05);
  assert.ok(a.lo.number() <= ref + 1e-15 && ref - 1e-15 <= a.hi.number());
  assert.ok(b.hi.sub(b.lo).cmp(a.hi.sub(a.lo)) < 0);
  const c = lnEnclosure('0.9', 12); assert.ok(c.lo.cmp(c.hi) <= 0 && c.hi.number() < 0);
});
test('Published gap: thousandths of a log point, half to even, invalid for non-positive prices', () => {
  assert.equal(publishGapMilli('105', '100').gapMilli, 4879);                // ln 1.05 = 0.048790...
  assert.equal(publishGapMilli('100', '100').gapMilli, 0);
  assert.equal(publishGapMilli('0', '100').status, 'INVALID_INPUT');
  assert.equal(roundHalfEven(q('5/2')), 2n); assert.equal(roundHalfEven(q('7/2')), 4n); assert.equal(roundHalfEven(q('-5/2')), -2n);
});
test('Quarterly factor is the 12-decimal 4th root rounded down: four steps never exceed 1 + g', () => {
  for (const g of ['0', '0.04', '0.022296', '1/30']) {
    const f = quarterlyFactor(g), next = f.add(q(1).div(10n ** 12n));
    const pow4 = x => x.mul(x).mul(x).mul(x);
    assert.ok(pow4(f).cmp(q(1).add(g)) <= 0, `F^4 <= 1+g for g=${g}`);
    assert.ok(pow4(next).cmp(q(1).add(g)) > 0, `largest such F for g=${g}`);
  }
  assert.ok(quarterlyFactor('0.022296').sub(1).mul(100).round(4).eq('0.5528')); // matches the People's Watch Q3 2026 step
  assert.throws(() => quarterlyFactor('0.05'));
});
test('Growth enclosure clamps to [0, 4%] and swaps ends because g falls as the gap rises', () => {
  const {gLo, gHi} = growthEnclosure({trend: '0.025', gapLo: q('0.01'), gapHi: q('0.0100001')});
  assert.ok(gLo.cmp(gHi) <= 0 && gHi.eq('0.02'));
  assert.ok(growthEnclosure({trend: '0.1', gapLo: q(0), gapHi: q(0)}).gHi.eq('0.04'));
  assert.ok(growthEnclosure({trend: '0', gapLo: q('0.05'), gapHi: q('0.05')}).gLo.eq(0));
});

// --- Explicit status (G11) ---
const base = {cpi: '300', pce: '120'};
const win = (months, cpi = ['303', '303', '303'], pce = ['121.2', '121.2', '121.2']) => ({months, cpi, pce, date: '2027-04-15'});
test('Status: every input pattern returns exactly one explicit status', () => {
  const ok = quarterlySignal({window: win(['2027-01', '2027-02', '2027-03']), base, trend: '0.02'});
  assert.equal(ok.status, 'OK'); assert.equal(ok.gapMilli, 995); assert.equal(ok.reading.kind, 'available'); // ln 1.01 = 0.00995
  assert.equal(quarterlySignal({window: null, base, trend: '0.02'}).status, 'MISSING');
  assert.equal(quarterlySignal({window: win(['2027-01', '2027-03', '2027-04']), base, trend: '0.02'}).reason, 'MONTHS_NOT_THREE_CONSECUTIVE');
  assert.equal(quarterlySignal({window: win(['2027-01', '2027-02', '2027-03'], ['303', '0', '303']), base, trend: '0.02'}).reason, 'PRICE_NOT_POSITIVE');
  assert.equal(quarterlySignal({window: win(['2027-01', '2027-02', '2027-03']), previousWindowKey: '2027-01,2027-02,2027-03', base, trend: '0.02'}).status, 'STALE');
  assert.equal(quarterlySignal({window: win(['2027-01', '2027-02', '2027-03']), base: null, trend: '0.02'}).reason, 'PRICE_ANCHOR_UNDECIDED');
  assert.equal(quarterlySignal({window: win(['2027-01', '2027-02', '2027-03']), base, trend: 'abc'}).reason, 'TREND_INVALID');
});
test('Fixture: bad data keeps the last verified target and honors payments already authorized, but authorizes no new money', () => {
  const first = quarterlySignal({window: null, base, trend: '0.02'});
  assert.equal(first.carriesTarget, false); assert.equal(first.newAuthorization, 'NOT_ALLOWED');
  for (const input of [
    {window: null},
    {window: win(['2027-01', '2027-02', '2027-03']), previousWindowKey: '2027-01,2027-02,2027-03'},
    {window: win(['2027-01', '2027-03', '2027-04'])},
    {window: win(['2027-01', '2027-02', '2027-03']), base: null},
  ]) {
    const r = quarterlySignal({base, trend: '0.02', lastVerified: {target: '100'}, ...input});
    assert.notEqual(r.status, 'OK');
    assert.equal(r.carriesTarget, true); assert.deepEqual(r.carried, {target: '100'});
    assert.equal(r.newAuthorization, 'NOT_ALLOWED'); assert.equal(r.honorsAuthorizedPayments, true);
  }
  const ok = quarterlySignal({window: win(['2027-01', '2027-02', '2027-03']), base, trend: '0.02', lastVerified: {target: '100'}});
  assert.equal(ok.newAuthorization, 'ALLOWED');
});
test('Fixture: malformed inputs return a status instead of throwing (G11 is total)', () => {
  const w = win(['2027-01', '2027-02', '2027-03']);
  assert.equal(quarterlySignal({window: w, base, trend: '0.02', lambda: 'abc'}).reason, 'LAMBDA_INVALID');
  assert.equal(quarterlySignal({window: w, base, trend: '0.02', lambda: '0'}).reason, 'LAMBDA_INVALID');
  assert.equal(quarterlySignal({window: {months: [1, 2, 3], cpi: [1, 1, 1], pce: [1, 1, 1]}, base, trend: '0.02'}).status, 'INVALID_INPUT');
  assert.equal(quarterlySignal({window: {months: ['2027-01', '2027-02', '2027-03'], cpi: [{}, [], null], pce: ['1', '1', '1']}, base, trend: '0.02'}).status, 'INVALID_INPUT');
  assert.equal(quarterlySignal().status, 'POLICY_UNDEFINED');
  assert.equal(quarterlySignal(null).status, 'POLICY_UNDEFINED');
  assert.equal(quarterlySignal(42).status, 'POLICY_UNDEFINED');
  const getterBomb = {get base() { throw new Error('boom'); }};
  assert.equal(quarterlySignal(getterBomb).status, 'INVALID_INPUT');
});
test('Status feeds the brake: a stale window is not a new brake reading', () => {
  const st = quarterlySignal({window: win(['2027-01', '2027-02', '2027-03']), previousWindowKey: '2027-01,2027-02,2027-03', base, trend: '0.02'});
  assert.equal(step(armed('2027-01-15', 0), st.reading, ctx).row, 6);
});
test('Fixture: one high reading can never count twice (repeated or earlier dates are rejected)', () => {
  const s = run(OFF, [hi('2027-01-15'), hi('2027-01-15')], ctx);
  assert.deepEqual(rows(s), [1, 0]); assert.equal(s[1].rejected, true); assert.equal(s[1].note, 'DATE_NOT_AFTER_LAST_DECISION');
  assert.equal(s.at(-1).next.state, 'ARMED');
  const back = run(OFF, [hi('2027-04-15'), hi('2027-01-15')], ctx);
  assert.equal(back[1].rejected, true); assert.equal(back.at(-1).next.state, 'ARMED');
  assert.equal(step(OFF, {kind: 'available', gapMilli: 3500}, ctx).note, 'DECISION_DATE_REQUIRED');
  assert.equal(step(on('20', '2027-04-15'), miss('2027-04-15'), ctx).rejected, true);
});
