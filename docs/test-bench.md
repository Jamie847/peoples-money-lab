# Money Rule Test Bench (draft v0.3.1, December 4, 2026)

**What a proof here means:** these checks establish only that the written rule keeps its own stated promises. They say nothing about prices, output, credit or stability.

**Status: a draft for referee review.** These synthetic tests check selected examples against the draft rule. No formal proofs or historical replays have been run. The code will change after referee feedback.

The code lives in `src/testbench/`, with tests in `test/testbench.test.mjs`. It is kept separate from the frozen 0.7.1 accounting engine (`src/engine.mjs`) and does not change it. A few fixtures use that engine for ledger behavior it already implements.

## What is here

| File | What it does |
|---|---|
| `brake.mjs` | The brake as a state machine: OFF; ARMED, which remembers the date of the first qualifying high and how many dates were skipped since; and ON, which remembers the target it must hold. Readings use the *published* gap in thousandths of a log point, so the brake works on exact integers. |
| `issuance.mjs` | New authorizations = max(0, target − settled R − pending credits), rounded down to the cent. Pending credits are not money, so settled R never changes. Each installment has its own ID and can be credited only once. |
| `numerics.mjs` | Exact arithmetic only. Gives a certified enclosure of ln(P/P★), publishes the gap rounded half to even (refining precision until rounding is unambiguous), and gives the quarterly factor as the largest 12-decimal number whose fourth power is at most 1 + g. |
| `status.mjs` | Each quarter returns exactly one status: OK, STALE, MISSING, INVALID_INPUT or POLICY_UNDEFINED. Malformed input returns a status and never throws. It uses three consecutive months of CPI-U and PCE, and reports the three bad-data decisions separately (see below). |

## Brake transition table (as coded)

Thresholds apply to the published gap: a reading qualifies strictly above 3.000 and releases at 1.000 or less. Invalid readings behave like missing ones. Each step needs a decision date strictly after the last one processed. A repeated or earlier date is rejected and leaves the state unchanged, so one high reading can never count twice.

| Row | State now | Reading | Next state |
|---|---|---|---|
| 1 | OFF | above 3.000 | ARMED(date, 0) |
| 2 | OFF | 3.000 or less | OFF |
| 3 | OFF | stale, missing or invalid | OFF |
| 4 | ARMED | above 3.000 | ON, with B★ computed |
| 5 | ARMED | 3.000 or less | OFF |
| 6 | ARMED(d, 0) | stale, missing or invalid | ARMED(d, 1) |
| 7 | ARMED(d, 1) | stale, missing or invalid | OFF (reason recorded) |
| 8 | ON | above 1.000 | ON, with B★ recomputed |
| 9 | ON | 1.000 or less | OFF: released; an open direct-sale window closes |
| 10 | ON | stale, missing or invalid | ON, holding B★ (offers up to it, never a raise) |

B★ = 1% of R + min(½ × gap × M, 3% of M). Offer = max(0, B★ − bills still outstanding after the period's maturities).

Two different numbers drive two different things: the **rounded published gap** drives the brake, and the **certified lower bound on growth** drives the quarterly factor.

## What bad data can and can't do

| Status | Keeps the last verified target? | Authorizes new money? | Honors payments already authorized? |
|---|---|---|---|
| OK | (new target) | Yes | Yes |
| STALE, MISSING, INVALID_INPUT, POLICY_UNDEFINED | Yes, if one exists | **No** (working choice) | Yes |
| Before any verified target | No | No | Nothing to honor |

## Boundary fixtures checked

- High → missing → high engages the brake. High → missing → missing → high only arms it afresh. High → low → high stays ARMED.
- A published 3.000 does not qualify and 3.001 does. While ON, 1.000 releases and 1.001 stays on.
- A missing or invalid reading while ON holds B★ and offers up to it, never more.
- With a target of 100, settled R of 90 and 6 pending, the new authorization is 4 and R stays 90.
- A duplicate first installment is rejected, and the second installment is untouched.
- Starting on target with nothing pending, a repayment of X plus path growth of Y gives X + Y. With a target of 100, R at 108, a repayment of 10 and path growth of 2, issuance is 4.
- A Treasury payment larger than available cash is rejected with no overdraft (uses the 0.7.1 engine).
- Zero bids leave the whole offer unfilled. Maturing bills move B to M with R and T unchanged (uses the 0.7.1 engine).
- One high reading can't count twice: a repeated or earlier decision date is rejected.
- Bad data keeps the last verified target and honors payments already authorized, but authorizes no new money.
- Malformed inputs, including a non-numeric λ, return INVALID_INPUT instead of throwing.
- Quarterly factors: at a fixed annual rate g, four steps never exceed 1 + g. When rates change, the uniform bound is 1.04^(n/4) over n quarters (G12). A growth rate of 2.2296% a year gives a 0.5528% quarterly step, matching the People's Watch Q3 2026 reading.

Run them with `npm test` (or `npm run check` for everything).

## Working choices, open items and known gaps

- **Working choices (December 4, 2026).** These are interpretations for referees to confirm or revise:
  - the threshold rules above;
  - the skipped-date rule;
  - offers netted against maturities;
  - the floor always targeted;
  - the 3% cap applying to the gap-driven part;
  - B★ computed from the last published daily ledger close;
  - the rounding policy.
- **Open:**
  - the price anchor for any replay (the code returns POLICY_UNDEFINED until one is set);
  - the payment priority order when Treasury cash runs short;
  - the opening Treasury balance against the cash caps;
  - how conversion-claim repayments are booked (flagged for the economist).
- **Known gaps:**
  - The installment split here is equal thirds, as a convention; the tranche rule is not modeled.
  - The frozen 0.7.1 engine still treats a short bill auction as POLICY_UNDEFINED; settling it as a published shortfall is not implemented there.

Referees can volunteer, or support the work, at https://peoplesmoneyproject.org/referees.html.
