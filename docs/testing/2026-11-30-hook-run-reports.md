# Runnable hooks: run reports in the console and the brief

Contract: ADR-0023, amendment of 2026-11-30. To-do:
`todo:tdo_d0bb6de9-3ebe-499c-be76-087320ef441c`.

## Default view and primary action

An entry's review page (`/hooks?runnable=<name>`) has a Runs section
between the decision and the history. It is read-only, so its primary job
is to be read:

- Its first line is today's use against the caps, in UTC, across machines:
  "Today: $0.0031 of $0.50, 3 of 20 runs".
- A small table gives the last 7 days with runs.
- The last 20 runs follow as a list. Each shows when, machine and
  repository; then outcome, duration and cost; then the result. A failed
  run is marked in the margin. A long result shows its first 160
  characters, and the whole result, formatting kept, opens in place.

The first layout was a seven-column table. At 390 px the result column was a
few words wide, so a handoff became a tall ribbon, and an opened result
repeated its own start. The walkthrough caught both, and the list replaced
the table.

## Browser walkthrough

`test/ui/hook-runs.spec.ts`, at 1280 and 390 px, runs against the worker's
local store. It proposes an entry over MCP, checks the empty state, then
seeds four reports into `hook_runs` as `POST /mcp/hooks/runs` stores them:

- two days back
- a cloud VM's long handoff
- a failure
- an unpriced run

It checks:

- today's totals against the caps
- the day table
- the order, the failure mark and "unpriced"
- opening the full result
- that the page never scrolls sideways

The seeded times sit inside today's UTC day whatever the hour, so the test
does not flake at midnight.

| View | Desktop | Mobile |
|---|---|---|
| Runs section | [1280px](evidence/hook-run-reports/runs-1280.png) | [390px](evidence/hook-run-reports/runs-390.png) |
| Whole review page with runs | [1280px](evidence/hook-run-reports/review-with-runs-1280.png) | [390px](evidence/hook-run-reports/review-with-runs-390.png) |

## Data integrity and retrieval

`test/mcp/hook-run-reports.worker.test.ts` records runs through the real
`recordHookRun`. For the console view it covers:

- newest-first order
- per-day sums and failures
- today's figures
- an unpriced run staying unpriced

For the brief's lines it covers:

- each entry's latest result in the session's project, with its time,
  session and machine
- the unscoped brief taking the newest result anywhere
- the 400-character cut, with whitespace folded
- the 24-hour window
- the last three failures in the project, newest first
- a suspension named whatever the project
- the startup brief leading with these lines

No migration: the reads use `hook_runs_runnable` and the decisions index.

## Production observation

Recorded on the pull request after the merge deploys. Reports from real
machines are the owner's to watch.
