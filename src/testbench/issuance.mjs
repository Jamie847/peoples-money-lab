/**
 * Money Rule Test Bench: draft issuance authorization (reviewer packet v0.3.1, 2026-12-04).
 * Draft for referee review; not wired into the frozen 0.7.1 engine.
 *
 * Pending credits are not money: settled R is never changed by an authorization. A new
 * authorization is max(0, target - settled R - pending authorized credits), rounded down to the cent.
 * Each scheduled installment has its own ID under its parent authorization and can be credited once.
 */
import {q, sum} from '../rational.mjs';

/** Round down (toward minus infinity) to whole cents. */
export function floorCents(x) {
  const v = q(x).mul(100);
  const whole = v.n >= 0n ? v.n / v.d : -((-v.n + v.d - 1n) / v.d);
  return q(whole).div(100);
}

export function newAuthorization({target, settledR, pending = '0'}) {
  const shortfall = q(target).sub(settledR).sub(pending);
  return {amount: floorCents(shortfall.max(0)).toString(), shortfall: shortfall.toString(), settledR: q(settledR).toString()};
}

/**
 * Installment convention used for testing: equal thirds rounded down to the cent, remainder in the last.
 * The Design Paper's tranche rule (remittance as first tranche) is not modeled here.
 */
export class AuthorizationBook {
  constructor() { this.parents = new Map(); this.installments = new Map(); }

  authorize(id, amount, count = 3) {
    if (typeof id !== 'string' || !id) return {status: 'FAIL', code: 'AUTHORIZATION_ID'};
    if (this.parents.has(id)) return {status: 'FAIL', code: 'DUPLICATE_AUTHORIZATION'};
    const total = floorCents(amount);
    if (total.cmp(0) < 0 || !Number.isInteger(count) || count < 1) return {status: 'FAIL', code: 'INVALID_AUTHORIZATION'};
    const part = floorCents(total.div(count));
    const ids = [];
    let used = q(0);
    for (let i = 1; i <= count; i++) {
      const amt = i < count ? part : total.sub(used);
      used = used.add(amt);
      const iid = `${id}/${i}`;
      this.installments.set(iid, {parent: id, amount: amt, credited: false});
      ids.push(iid);
    }
    this.parents.set(id, {total, ids});
    return {status: 'PASS', total: total.toString(), installments: ids.map(x => ({id: x, amount: this.installments.get(x).amount.toString()}))};
  }

  credit(installmentId) {
    const x = this.installments.get(installmentId);
    if (!x) return {status: 'FAIL', code: 'UNKNOWN_INSTALLMENT'};
    if (x.credited) return {status: 'FAIL', code: 'DUPLICATE_INSTALLMENT'};
    const parent = this.parents.get(x.parent);
    const creditedSoFar = sum(parent.ids.map(i => this.installments.get(i)).filter(y => y.credited).map(y => y.amount));
    if (creditedSoFar.add(x.amount).cmp(parent.total) > 0) return {status: 'FAIL', code: 'AUTHORIZATION_CEILING'};
    x.credited = true;
    return {status: 'PASS', amount: x.amount.toString()};
  }

  /** Authorized but not yet credited: subtracted from the next authorization, never added to R. */
  pending() { return sum([...this.installments.values()].filter(x => !x.credited).map(x => x.amount)).toString(); }
}
