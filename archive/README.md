# Release capture-and-rebuild fixture (private prototype)

This is step 1 of the transparent-inputs research brief: a way to save an official statistics release exactly as the agency published it, and to show later where every number came from. It is a prototype for review. It is not running anywhere, it feeds nothing, and nothing in it is an input to the money rule.

It works without AI, without Lean and without a blockchain. Those may be added later. None of them is needed to check anything here.

## What it does

`capture.mjs` takes a release description (a "spec") and:

1. Downloads each listed file and saves it unchanged.
2. Records a SHA-256 fingerprint, byte count, HTTP status and fetch time for every file.
3. Reads the **official release time** from the saved release itself (for example "8:30 a.m. EST, Wednesday, November 25, 2026"), not from the clock.
4. Reads each needed number from the saved files and records **where it came from**: file, table or sheet, row, column and units.
5. Runs the cross-checks the spec lists, such as "the index levels in the API give the same monthly change as Table A."
6. Applies the admission rule below and writes a `manifest.json` beside the files.

`rebuild.mjs` goes the other way. For every capture it checks each file against its fingerprint, re-reads every number from the saved bytes, and compares the result with the manifest. Anyone with Node 20 or later can run it. No account or key is needed.

```
node archive/rebuild.mjs              # rebuild every committed capture
node --test test/archive.test.mjs     # the tests below
node archive/capture.mjs archive/specs/bea-pio-2026-10.json <some-folder>   # a new capture, by hand
```

## Rules it enforces

- **Nothing is overwritten.** A capture folder is written once. A later capture goes in a new folder.
- **Corrections are kept and linked.** If a later capture of the same release differs, it is saved beside the first one and marked `correction` (values changed) or `republished_same_values` (bytes changed, values didn't), with `supersedes` pointing at the earlier capture. If nothing changed, only a log line is added.
- **Late copies are marked.** A capture fetched more than the spec's window (6 hours here) after the official release time is marked `recovered_later`. It may not be what was first published.
- **A late release isn't guessed at.** If the expected release hasn't appeared yet, the attempt is logged in `attempts.jsonl` and no record is created. When it does appear, the actual release time is read from it, and the slip from the scheduled time is recorded.
- **Missing isn't zero.** A value published as a dash or "n.a." is recorded as `not_published`.
- **Disagreements aren't settled silently.** When two sources in a release disagree, both values are kept and the record is held.
- **Loud failure.** If a table's layout moves (a column header changes, a row disappears), extraction reports an error instead of reading the wrong cell. The files are still saved.

## Admission rule

A1: a record is admitted only if it is a release-day capture, every required value was read, every cross-check agrees, and it is the first capture of that release. Everything else is held for a recorded human decision. Corrections are held too, because whether a correction replaces a first-release value is the rule's decision, not the archive's.

## What's committed

Two real releases, captured on December 5, 2026 (UTC):

| Release | Official release | Numbers read | Cross-checks |
|---|---|---|---|
| BLS Consumer Price Index, October 2026 | Nov 10, 2026, 8:30 a.m. ET | CPI-U seasonally adjusted index levels, Table A monthly change (0.4%), the release text (0.4%) | API levels vs Table A agree; text vs Table A agree |
| BEA Personal Income and Outlays, October 2026 | Nov 25, 2026, 8:30 a.m. ET | PCE price index monthly change (0.3%) and 12-month change (3.8%), core PCE 12-month change (3.3%) | Release page vs historical-comparisons table agree, both measures |

Both were fetched days after release, so both are marked `recovered_later` and held. That is the correct result: they show the machinery working, not release-day evidence.

The BLS capture also holds a real published gap. BLS published no October 2025 index, so the API returns a dash for it, and Table A shows a dash for the 12-month change ending October 2026. Both are recorded as not published.

BLS and BEA publications are U.S. government works and in the public domain. No FRED or ALFRED data is stored here.

## Limits

- A fingerprint shows the bytes haven't changed since it was recorded. It doesn't show they are what the agency served.
- A Bitcoin timestamp (OpenTimestamps), if added, shows a manifest existed no later than its block. It doesn't show it existed earlier, or that the files are genuine.
- Showing the files are genuine needs an independent witness: a second archive, the agency's own later record, or someone else's capture of the same release.
- Passing these tests is not a Lean proof of anything.
- Web pages can change for reasons unrelated to the numbers (page layout, tracking code). Those produce `republished_same_values` captures. A later version could fingerprint the content alone.

## Not in scope

No schedule, no live capture, no connection to People's Watch, no historical pilot, no replacement inflation index. One year of release-day captures is the archive's operating milestone. It is not a reason to wait a year before using the captures as an evidence library.
