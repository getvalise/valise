# Drift hygiene

One project or tag spelled several ways splits what belongs together: a
`project: "Valise"` memory is missing from every `project: "valise"` search and
brief. A nightly pass folds the safe variants into one spelling and logs every
row it rewrote so the owner can put it back; write paths fold a new spelling
into an existing one so the drift stops being made. Owner direction of
2026-11-29, `todo:tdo_1d6b4ee1-03aa-44a1-af81-9f2fb199134c` under the memory
rebuild `todo:tdo_b71951f1-04a6-4700-8196-e84d8466c29c`.

## What production held, 2026-11-29

Read with `scripts/prod-read.mjs`, owner account. Counts are rows.

| Kind | Variants |
|---|---|
| Project, case | `valise` 694 / `Valise` 3; `MeOS` 7 / `meos` 2; `personal` 3 / `Personal` 1 |
| Tag, case | `SQL` 44 / `sql` 31; `LLM` 23 / `llm` 11; `ui` 49 / `UI` 4; `RAG` 5 / `rag` 3; `bi`/`BI`; `ux`/`UX`; `Lutonhof` 8 / `lutonhof` 1 |
| Tag, separator | `semantic_layer` 6 / `semantic-layer` 3; `data_quality` 8 / `data-quality` 1; `data_engineering` 9 / `data-engineering` 1; `github-actions` 4 / `github actions` 2; `prompt engineering` 3 / `prompt-engineering` 1; `prompt-injection` 2 / `prompt_injection` 1 |
| Tag, plural | 43 pairs. Three have at least 5 rows on each side: `memory` 20 / `memories` 18, `area:memories` 20 / `area:memory` 10, `evals` 92 / `eval` 15 |
| Project, prefix | `valise` / `valise-website` 4, `valise-race` 2 |
| Subject | `vibegarden` (area) saved twice |

Thirteen safe tag groups rewrite 61 tag uses; three safe project groups
rewrite 5 rows.

## The rule

Two spellings are the same word when `spellingKey` (`app/concepts/drift.ts`)
maps them to the same key: Unicode NFKC, trimmed, lower case, and every run of
space, `_` and `-` folded to one `-`. A `:` is kept, so `area:memory` keeps its
key and its value apart. Within a key the canonical spelling is the most used
across memories, to-dos and sources, then the one already in key form, then
the first in code-point order, so two runs choose the same one.

Plurals (`eval`/`evals`) and one project name extending another
(`valise`/`valise-website`) are candidates, never merged without the owner.
Each may be two different things: `valise-website` is a separate project on
purpose, and `talks` is a project as well as a plural.

## The nightly pass

`nightlyDriftHygiene`, in the 04:00 UTC cron in `workers/app.ts`, runs each
account in turn; one account's failure stops only its own run.

1. Questions past their expiry take their default (`answer = 'expired'`).
2. Every safe variant is rewritten to its canonical spelling: project on
   memories (not deleted), to-dos and sources (archived included), and tags
   on the same rows, deduplicated in place. At most 500 rows a night; the rest
   wait for the next.
3. A live subject with the same name key and kind as another is folded into
   it: the one with more members stays, then the older; the other's members
   join it and it is deleted (soft, so Restore and Undo bring it back). Two
   different summaries are not safe to fold and are left alone.
4. Candidates are listed in the run's report, and the weightiest are asked
   about (below).

Each merge is a `drift_merges` row; each row it rewrote is a
`drift_merge_items` row, written in the same `db.batch` as the rewrite and its
projection (ADR-0001), and only if the row still holds the variant at that
moment. A rewrite does not touch `updated_at`, so a fold does not show as an
edit in the brief or move a row in a list ordered by it. Memories go through
`memoryProjectionStatements`, because their vectors carry the project; to-dos
and sources through `facetProjectionStatement` (`app/search/write.ts`), which
re-reads the two columns inside the batch.

To-do project and tag rewrites write the row directly, as the console's
project field already does (`patchTodoContent`). ADR-0002 governs state
transitions, and a fold changes none.

A run is a `drift_runs` row: `running`, then `done` with its report or
`failed` with the error. Each account's outcome also goes to `job_health`
through `reportJob` (`app/concepts/job-health.ts`) as `drift_hygiene`,
expected daily, and `workers/app.ts` runs the whole pass under `superviseJob`.
A failed or missed night is then listed in that account's `get_brief`
(`stopped_jobs`, "Nightly project and tag clean-up failed …") and in the console
header until a night succeeds (`test/d1/drift.worker.test.ts`).

## Undo

Undo puts back exactly the rows the merge changed, as far as they still hold
the canonical spelling; a row edited since is left as it is. A tag row that
already carried the canonical tag before the merge gets the variant back
beside it rather than renamed. An undone merge also records that the owner
keeps the two spellings apart: neither the nightly pass nor write-time folding
joins them again. Merge again re-applies it to the same rows.

## Questions

Owner direction of 2026-11-29 (parent to-do): questions are rare and carry
weight, at most three open at a time across every job, one or two short
sentences with the default that applies if unanswered, expiring after 14
days. A question is a to-do tagged `memory-question` (ADR-0010; ADR-0025,
"Questions to the owner"), so the queue stays the only list and the cap is
one count of open to-dos with that tag, whichever job filed them.

Drift hygiene asks only about a candidate whose smaller side has at least 5
rows (`QUESTION_MIN_ITEMS`), the weightiest first, while fewer than three are
open. On 2026-11-29 that is exactly the three plural pairs above. The to-do's
title is the question, "Merge tag “eval” (15 items) into “evals” (92
items)?"; its body says who it is for, the default ("If you do not answer by
13 December, both stay as they are"), what a merge would do and how to
answer. Its project is the one most of the pair's rows are filed under.
`drift_questions` holds the job's side: the pair, so it is never asked twice,
the to-do's id, the expiry and the outcome.

The owner answers on Memories › Tidy, where Merge applies the merge at once
(logged with Undo like any other) and Keep both keeps them apart for good;
either completes the to-do saying so. Completing the to-do elsewhere also
answers it: the next pass reads the completion summary, and one starting with
"Merge" merges while anything else keeps both. A question still open after 14
days takes the default, and the pass completes its to-do saying so.

## Write-time folding

`foldSpellings` replaces a given project or tag with the spelling the account
already uses most for the same key, unless the owner keeps them apart. A value
with no variant is kept as given. It runs in `saveMemory`, `editMemory` (when
project or tags change), `saveSource` (for the values the call gives) and
`createTodo` (project only). It costs one batch of two reads over the
account's rows when the write names a project or tag, and one more, for the
kept-apart pairs, only when a value would change. MCP output already returns the saved project and tags, so a caller
sees the folded spelling.

## Interaction contract

| | |
|---|---|
| User job | The owner checks what the night folded, puts back a fold that was wrong in one click, and answers the rare question. |
| Default populated view | `/memories/tidy`, a section of Memories beside Review. One status line for the last pass (when, how many spellings folded in how many rows). Then drift hygiene's open questions, at most three, each its to-do's title, the default, a link to the to-do, Merge and Keep both. Then Merged: the 100 newest merges, newest first, one row each: facet, `from → to`, reason, row count, date, and Undo. |
| Primary action | Undo on a merge's row. It becomes Merge again in the same place, and the row stays where it was (P4, P12). On a question, Merge. |
| Disclosed secondary details | "Similar, left alone (n)": the candidates the last pass saw and did not touch, with their counts and why. |
| Failure states | No run yet: "No nightly pass has run yet. It runs at 04:00 UTC." A failed run: the status line in the destructive colour, as an alert, with the recorded error, stating the merges below still stand. A run that never finished reads as started and not finished. A question already answered, or whose to-do was closed elsewhere: 409 and the row says so. An undo of a merge that no longer exists: 404 in the row. A failed open-question count draws no count beside Tidy rather than failing the page. |
| Loading budget | One batch of two reads (merges, bounded at 100, by a `(user_id, created_at)` index; the last run by `(user_id, started_at)`), one read of open questions joined to their to-dos, and on every Memories page one count of open `memory-question` to-dos for the number beside Tidy. No loading state of its own. |
| Evidence boundary | The page shows each merge's spellings, reason and row count, not the rows; the spelling is the evidence. A merge that touched no row is not listed. It does not show transcripts' projects, which come from a session's directory and are not hand-written. The run's failure shows here, and in `get_brief` and the console header through `job_health`. |

Walkthrough evidence: `test/ui/memory-tidy.spec.ts` at 1280 and 390 wide, with
scripting on and off, over a seeded night of 40 merges and three questions.
Screenshots in `docs/design/evidence/2026-11-29-tidy/`: the default view, the
view after Undo, Merge again, one question merged and one kept, and the
failed-run alert at 390.

## Open questions

- An owner-chosen canonical. Today the most-used spelling wins and Undo keeps
  a pair apart; there is no "use `sql`, not `SQL`". Forced by the owner asking
  for one; kept open because no fold so far chose a spelling they dispute.
- Transcript projects (`valise-public`, `talks-v1`, `mono-v1`) come from a
  worktree's directory name. Folding them is a change to how a transcript's
  project is derived, not hygiene. Forced when transcript search by project
  misses sessions.
