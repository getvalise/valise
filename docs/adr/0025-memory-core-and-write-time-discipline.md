# 0025. Memory after the rebuild: a capped core per project, discipline at write time, promotion into docs

Date: 2026-11-29
Status: accepted

Amends ADR-0012 and ADR-0003. Retires the nightly memory review of ADR-0012's
amendments of 2026-10-24 to 2026-11-23 and the journeys J-0 to J-E in
[memory consolidation journeys](../design/memory-consolidation.md).

## Context

On 2026-11-29 the owner approved the recommended paths of the memory plan
(to-do `todo:tdo_b71951f1-04a6-4700-8196-e84d8466c29c`, plan page source
`/Users/dumky/code/playground/valise-memory-plan/index.html`). The plan read
the field's practice, about 25 Valise PRs and production with
`scripts/prod-read.mjs`. What production showed:

- Nightly upkeep has done nothing since 2026-11-20. The saved review model,
  `@cf/zai-org/glm-5.3-flash`, was retired that day, consent names an exact
  model (ADR-0012, 2026-11-04), so every night stops before sending. The only
  place that said so was the status line on the Review tab.
- In its 12 working nights, 2026-11-08 to 2026-11-19, it only added: 65
  memories tagged `rollup` by `valise:memory-upkeep`, 16% of 417 live
  memories, averaging 3,235 characters against 1,425 for agent-written ones.
  They include stale facts, near-duplicates, the same summary three times and
  12 rollups of rollups. It confirmed 0 `supersedes` links, so nothing ever
  left search. It wrote 0 lesson lines and 0 principle cards; its one
  reflection ended with nothing. Its 16 questions, asked 11-08 to 11-19, are
  unanswered. 55% of 227 review groups were `noop` and 22 failed.
- Agents write more than they read. Over the 30 days of `mcp_calls` to
  2026-11-29: 201 `save_memory` calls against 137 memory fetches covering 92
  distinct memories. At least 28% of memories written since 2026-10-30 were
  never fetched or returned by a later search. The PostToolUseFailure
  error-recall search returned something in 0 of 248 calls.
- `get_brief` names the newest memory tagged `rollup` as each project's
  overview (`app/concepts/startup-brief.ts`), so since upkeep started it has
  presented a token-cost summary, `mem_cf456332`, as the Valise overview.
- Project names drift by spelling: `MeOS` and `meos`, `valise` and `Valise`.

The field converged on one shape since 2025: transcripts that are never
rewritten and full-text search at the bottom, and a small, hard-capped layer
injected into every session on top, curated at write time by the agent that
has the context. Claude Code's auto memory injects the first 200 lines or
25 KB of `MEMORY.md` and errors past it
(https://code.claude.com/docs/en/memory). Hermes Agent caps its two stores at
2,200 and 1,375 characters, refuses a write over the cap, and removed its
`replace` action because it wiped facts
(https://github.com/NousResearch/hermes-agent/blob/main/website/docs/user-guide/features/memory.md).
Anthropic's dreaming cookbook keeps a 4,096-character store and never edits
its input
(https://platform.claude.com/cookbook/managed-agents-cma-dreaming-with-a-dynamic-workflow).
Codex extracts per session with "no-op is preferred" and ranks by use
(https://github.com/openai/codex/tree/main/codex-rs/memories). Cursor removed
Memories in 2.1 and told users to move them into Rules
(https://forum.cursor.com/t/are-my-memories-gone/144057).

The evidence behind that shape: automatic contradiction resolution scores at
most 7% on MemoryAgentBench's multi-hop split (arXiv 2507.05257). Repeated
model rewrites erode detail, which ACE calls context collapse and fixes with
itemised deltas (arXiv 2510.04618). Consolidation loses who said a claim in 48
of 49 consolidator and model setups, and keeping authority labels cut
unauthorised actions from 16.9% to 0% (AuthMem-Bench, arXiv 2608.01679). For
coding agents, curated rules beat learned memory (Evaluating AGENTS.md, arXiv
2602.11988; arXiv 2606.15017).

The owner rejected repairing the current pipeline (path 1 of the plan) and
deferred transcript-evidence consolidation (path 3) until a baseline shows it
is needed. This record is paths 0, 2 and 4.

## Decision

Memory is three layers. A capped core per project and one global core, which
every session reads. The searchable bulk of ordinary memories, kept small by
discipline at write time. Documents an agent obeys, AGENTS.md, CLAUDE.md and
skills, which recurring memories are promoted into. No unattended job writes
new claims into any layer.

### What is retired

The nightly review stops sending model calls in code, whatever a person's
saved settings say: candidate ranking, review groups and their questions,
automatic `summary` and `stale-summary` application, lesson lines, the weekly
reflection and principle cards. Moving it to another model was rejected: the
design compares memory with memory and only adds, so a working run grows the
store with summaries that go stale with their sources.

The 65 rollups by `valise:memory-upkeep` leave search ranking and the brief
and stay readable by id. None is deleted. The brief's overview pointer
(`projects.items[].rollup_id`) names only an overview a person asked for,
never one written by `valise:memory-upkeep`. The waiting count beside Review
stops counting the 16 questions. These are path 0,
`todo:tdo_3d65d18c-34b1-4c42-a0c6-d6dfed7ff8b1`.

Removing the code and its tables (migrations 0038, 0048, 0060, 0061, 0062,
0064 and 0065, about 6,600 lines) is
`todo:tdo_8b319d1b-6e62-423d-ad92-1ec208d0b3c0`, after the core, write-time
discipline and promotion ship. Dropping tables is a `-- valise:by-hand`
migration (ADR-0008), so its PR stops before merge for the owner to run
`npm run db:migrate:prod`. The 16 unanswered proposals and the rollups'
provenance go into the backup first.

### Core memory

A core memory is an ordinary memory whose `memory_type` is `core`. A user has
at most one live core per project and one with no project, the global core.
Being an ordinary memory, it keeps revisions in `memory_revisions`, links,
search projection, backups and the console's memory pane with no new table.
An additive migration adds a partial unique index on
`memories (user_id, lower(COALESCE(project, '')))` where `memory_type =
'core'` and `deleted_at IS NULL`, so two agents creating one at once get one
row and one refusal. `core` joins `MEMORY_TYPES`, and a type written in any
case is stored as `core`.

The body is capped: 3,000 characters for a project core, 2,000 for the global
core. That is about 1,250 tokens per session for both, inside the range
Hermes (3,575 characters) and the dreaming cookbook (4,096) use. Every write
that sets a core body checks the cap: `save_memory`, `edit_memory`, a type or
project change into `core`, and the console. A write over the cap is refused
and changes nothing. The refusal gives the new length against the cap, the
three longest lines and the three lines unchanged longest (read from
`memory_revisions`), each by its opening words, and says to move lines out
into their own memories or shorten them. The title and tags do not count.

Agents create a core with `save_memory` and `type: "core"` when the project
has none. A second one is refused with the existing core's id. They change it
with `edit_memory` and a new `patch` argument, a list of span edits applied in
order: `{ old_text, new_text }` replaces the one occurrence of `old_text`,
`new_text: ""` removes it, and an entry without `old_text` appends `new_text`
as a new line. An `old_text` that occurs zero or several times refuses the
whole call and says which. `body` on a core is refused over MCP, because a
wholesale rewrite is how detail erodes (ACE) and how Hermes lost facts. The
patch is applied to the body read in the same call and written only if the
body is still that text when the batch runs; otherwise the call is refused
with "changed meanwhile, read it again with get_brief or fetch". `patch` is
for core memories only in this record. An argument, not a tool: changing what
a memory says is `edit_memory`'s intent (ADR-0003, 2026-10-26), and the core
already has a `memory:` id.

A person edits the whole body in the console, because a person reads what
they replace. The cap holds there too.

`get_brief` returns a `core` section: `project`, the core of the project
asked for, and `global`, always, each `{ id, title, text, chars, cap,
updated_at, saved_by }` or null. The rendered brief (`renderStartupBrief`,
`/config/brief`) puts both cores first and whole, before projects and
to-dos, and the 7,800-character bound cuts what follows them. The key is
optional in an open output schema (ADR-0003, 2026-10-26), so a client that
cached the earlier schema still validates it. The SessionStart hook keeps
making no network call and asks the agent to call `get_brief`; the
compaction hook keeps re-injecting only the worktree's claims.

What belongs in a core: what every session in that project should know before
its first tool call and would otherwise be told again by the owner, such as
the project's purpose, standing decisions and the traps that recur. Status
belongs in to-dos, procedures in skills, and rules a repository enforces in
its AGENTS.md. Content in a core is pinned: forget-by-use below never retires
a core memory.

The core makes the rollup overview redundant. `rollup_id` keeps its place in
`get_brief`'s schema, which clients cache, and keeps naming only a
person-requested overview.

#### Console contract

| Contract | Core memory in the console |
| --- | --- |
| User job | Read and correct what every agent session in a project is told before it starts, without finding it among hundreds of memories. |
| Default populated view | `/memories?project=<name>` shows the project's core above the list: the title "Core memory", the body rendered, "1,240 of 3,000 characters", and who saved it last and when. `/memories` with no project filter shows the global core the same way, with a cap of 2,000. |
| Primary action | Edit: a single-field editor over the whole body (P2, P6), Save writes a revision. With no core yet, the block is one line, the title, "None yet" and Create, so the list starts above the fold on a phone; Create opens the same editor empty, which says what a core is for and its cap. (One line since 2026-12-26; before, a card with two sentences put the first memory at y=530 of 844.) |
| Disclosed secondary details | History, tags and links: the block's title opens the ordinary memory pane, which already shows them. |
| Failure states | Over the cap: refused inline with the numbers and the longest and oldest lines, the typed text kept. Changed by an agent since the page loaded: refused with a reload instruction, the typed text kept. A second core for the project created meanwhile: refused, linking the existing one. |
| Loading budget | One indexed read of at most one row beside the list's existing query. No model call. |
| Evidence boundary | D1 tests for the cap, the unique index, patch semantics and the stale-body refusal on every write path; MCP tests for `get_brief`'s `core` section and the refusals; a browser test at 1280 and 390 px for view, edit, over-cap and create. Whether sessions are corrected less often is observed against the baseline below, not tested. |

This is `todo:tdo_8b188d0f-d61d-4690-aab2-6450d50b868c`.

### Discipline at write time

Duplicates and status snapshots are made at write time, so they are stopped
there. This is `todo:tdo_e79de70e-2dd0-4ba8-8cc1-cf36c8d56afe`.

- `save_memory` defaults to saving nothing. Its description states the
  purpose, whether a future agent will act better because of this memory,
  rather than a rulebook. The server refuses a status snapshot (pointing to a
  to-do), a restatement of an existing memory (naming it) and generic advice,
  each with a short refusal that says what to do instead.
- Supersede at write time. When a save or edit corrects an existing memory,
  the agent's `supersedes` link takes effect at once: the older memory leaves
  search and the brief, stays readable by id, and `fetch` on it names its
  successor. Undo is removing the link, which republishes it. Check-on-save
  offers supersede before `related`. This reverses ADR-0012's rejection of a
  model-asserted `supersedes` that unpublishes on save. The rejection's
  reason, a wrong link that no person sees, is answered by the undo and by
  the provenance rule: an agent's inference never supersedes a memory the
  owner stated.
- Forget by use. Valise records when a memory is returned by `search`,
  `get_brief` or a list and then fetched. A memory not used for 90 days
  leaves the brief and search ranking and stays readable by id and in the
  console. Core memories are exempt.
- Provenance on save: owner-stated, agent inference, or external content
  (a tool result or a web page), with the session id. Search results show
  it.

Each description change is an ADR-0003 amendment recorded by the PR that
makes it.

### Promotion into documents

A memory recalled often, or repeated across sessions and projects, becomes a
proposal to change a document an agent obeys: AGENTS.md or CLAUDE.md in the
named repository, filed as a to-do whose body holds the draft edit, or a
Valise skill draft. It never becomes another memory. Once the proposal is
accepted, the memory leaves search and the brief the way a superseded one
does, pointing at the document it went into. At most a few proposals a week,
each short with its evidence. This replaces lesson lines, the weekly
reflection and principle cards. It is
`todo:tdo_0332e690-8356-46ab-b8b1-21e4d8867eb4`.

### Nightly hygiene and loud failures

A nightly, deterministic job finds variants of one project name or tag
across memories, to-dos, sources and subjects: case, whitespace, `-`, `_` and
space as separators, and simple plurals. Case and separator variants merge
into the canonical spelling, the most-used one or one the owner set, with no
model and no question, each merge logged with undo. Fuzzier candidates, such
as `valise` and `valise-public`, follow the question policy below and are
asked only when the merge touches enough items to matter. Writes match an
existing project case-insensitively, so drift stops being made. A to-do's
project changes through the coordinator if ADR-0002 requires it, and every
searchable row pairs with its projection statement (ADR-0001). This is
`todo:tdo_1d6b4ee1-03aa-44a1-af81-9f2fb199134c`.

Any unattended job that stops, the memory jobs, nightly hygiene or the
backups, shows in `get_brief` and in the console header, not only on its own
page (path 0).

### Questions to the owner

The owner's direction of 2026-11-29, verbatim from the parent to-do:

> Questions must be rare and carry weight. Too many questions overwhelmed the
> owner. Any consolidation, dream or hygiene run asks the owner only when
> acting wrongly would lose or corrupt a fact agents rely on, or when two
> owner-stated decisions conflict. Everything else takes a safe default (keep
> both, mark, or do nothing), logged with undo. A question is one or two
> short sentences, names the concrete choice and the default that applies if
> unanswered, and links its evidence. At most 3 open memory questions at a
> time across all jobs; questions expire after 14 days and the default
> applies.

A question is a to-do (ADR-0010), in the project of the items it concerns,
tagged `memory-question`, with the choice, the default, the evidence and the
expiry date in its body. A job counts open to-dos with that tag before asking
and asks nothing while three are open. On expiry the job applies the default
and completes the to-do saying so. Review's own proposal list was a second
queue, and its 16 questions are the result.

### Measurement, and when path 3 starts

Before the core ships, a baseline is recorded in
`docs/research/2026-11-29-memory-baseline.md`, numbers only, no memory or
transcript content:

- Brief size: the characters of `get_brief`'s structured result and of the
  rendered brief, unscoped and for `valise`, and `mcp_calls.result_bytes` for
  `get_brief` over the preceding 30 days.
- Corrections: from the transcript logs in R2 (`transcript_turns` until
  2026-11-30, ADR-0022), the human turns in the preceding 30
  days where the owner corrects an agent on something already saved in a
  memory, AGENTS.md or a skill, per 100 sessions, with the query and the
  judging rule stated so it can be run again.
- Use: `save_memory` calls against memory fetches and distinct memories
  fetched, the numbers in Context.

The same measures are taken 30 days after the core ships. Path 3, a nightly
analyzer that checks memories against the transcripts that touched them and
writes one reviewable change set, starts only if the correction count has
not fallen, or a core is found holding a fact the owner had to correct. It
starts with a fixed list of 30 to 50 facts scored for retention before it
touches production, and its transcript consent is decided then.

## Consequences

Every session in a project reads the same small, owner-correctable context,
and an agent curates it under a cap at the moment it has the context. Nothing
depends on a nightly model, a provider key or a person answering a queue. The
store stops growing by itself and starts shrinking through supersede,
forget-by-use and promotion.

Given up: "it tidies itself". Consolidation now relies on agents writing well
under a cap, and a wrong supersede hides a true memory until someone undoes
it. Four weeks of review safety work is removed rather than kept switched
off.

Harder: the cap is a refusal agents must handle, so `edit_memory`'s
description and errors carry the instructions. The brief's rendered text
spends up to 5,000 of its 7,800 characters on the cores, so to-dos and
memories past them are cut sooner. `save_memory` refusals are a new failure an
agent sees on a write it expected to succeed.

## Amendment, 2026-11-29: promotion as built

`todo:tdo_0332e690-8356-46ab-b8b1-21e4d8867eb4`. The job is
`app/concepts/memory-promotion.ts`, on the nightly cron. It makes no model
call: the proposed line is the memory's own title, the claim in one sentence,
so the job writes no new claim, and the agent that edits the document words
it.

A candidate is one of:

- Recall: a memory fetched by at least 3 distinct sessions other than the one
  that saved it, read from `mcp_calls` (`tool = 'fetch'`, `target_id`, the
  log's 30 days). The usage record of
  `todo:tdo_e79de70e-2dd0-4ba8-8cc1-cf36c8d56afe` keeps only a memory's
  newest use, which cannot count sessions, so recall reads the call log.
- Repetition: two or more live memories saved by different sessions whose
  titles share at least 0.3 of their content words (Jaccard over lowercased
  words longer than two letters, stop words dropped, plurals folded; a title
  needs 3 such words). Pairs come from shared words, never every pair, and a
  word in more than 40 titles is not a key, so the cost follows the words.

Excluded: core memories, the retired upkeep's memories, memories already out
of search, and any memory proposed before in any state. Candidates rank by the
distinct sessions that fetched or saved them, then fetches.

On production on 2026-11-29, 8 memories met recall (the most fetched one, 4
sessions) and title overlap of 0.3 or more across sessions found 4 pairs, 3
of them true repeats: `--delete-branch` closing stacked PRs, `gh pr merge`
refused to workflow subagents, and the local MotherDuck token's scope. Title
overlap is deliberately strict; embeddings would find rewordings it misses,
and are not used until a missed repeat is seen.

Each account is proposed to at most once every 7 days (an hour's slack),
read from `promotion_runs` rows with `proposing = 1`: at most 3 new
proposals, and none while 3 to-dos tagged `memory-promotion` are open. A
proposal is a to-do in the memory's project, or in none when its memories
span projects, written as `valise:memory-promotion` and tagged
`memory-promotion`. Its body is four short paragraphs: where the line would
go, the line (cut at 300 characters), the evidence counts with at most five
memory ids, and how to accept.
`memory_promotions` holds one row per proposal and memory.

Every night the job reads each proposal's to-do. Done with a completion
summary starting with "Promoted" accepts: the memories leave search and the
brief through `unpublishedMemorySql`, exactly as a superseded one does, and
`fetch` returns `metadata.promoted_into` with the to-do and that summary,
which names the document and PR. Done any other way declines; the memory
stays. A proposal open 14 days and not claimed is completed by the job saying
nothing changes. A memory is proposed once, ever. Reopening the to-do is the
undo: the next night puts the memories back in search and gives the proposal
another 14 days. Each state change pairs with the memories' projection
statements in one batch (ADR-0001).

A proposal is not a question to the owner and does not count toward the
three open `memory-question` to-dos: any agent can claim it, edit the
document in a pull request and complete it. Proposals have their own cap of
three open.

| Contract | Promotion proposals |
| --- | --- |
| User job | Move a claim agents keep needing out of search and into the instructions they read every session, without writing it again. |
| Default populated view | The to-do in `/todos` and `list_ready` for its project: "Promote into agent instructions: <memory title>", its body naming the target document, the line and the evidence. No new console screen. |
| Primary action | Claim it, add the line to the named document in a pull request, complete it with "Promoted into <document> in <PR>". |
| Disclosed secondary details | The memory ids in the body and refs; `fetch` on each shows the memory and, once accepted, `promoted_into`. |
| Failure states | Already covered or wrong: complete it saying so; nothing changes and it is never proposed again. Nobody takes it: closed after 14 days, nothing changes. Wrong acceptance: reopen the to-do. A failed run is a `failed` row in `promotion_runs` with its error and stops only that account's pass; the nightly job then fails as a whole, so `memory_promotion` shows as stopped in `get_brief` and the console header. |
| Loading budget | One read of the account's live memory titles (at most 5,000), one grouped read of 30 days of fetch calls, at most 3 to-dos created. No model call. |
| Evidence boundary | D1 tests for both signals, the weekly clock, the open cap, exclusions, accept, decline, expiry and reopen; an MCP test that `fetch` names the document and `search` drops both memories; the proposal in `/todos` at 1280 and 390 px, from `POST /__dev/promotion` over seeded memories, in `docs/design/evidence/2026-11-29-promotion/`. Whether promoted lines reduce owner corrections is measured against the baseline above, not tested. |

## Open questions

- Pinning a whole memory rather than copying its claim into a core. Forced
  by: a fact too long for a core line that agents keep needing, seen as
  repeated fetches of one memory. Kept open by: a core line can name the
  memory's id, and forget-by-use only drops memories nobody fetches.
- A core for a client without `get_brief` in its loop. Forced by: a ChatGPT
  or Codex session that saves into a project and never reads its core. Kept
  open by: the core is an ordinary memory, so `search` returns it, and the
  server instructions can name it.
- Marking a promoted memory in the console's memory pane. Forced by: a person
  finding a memory in the console list and not seeing that it left search.
  Kept open by: `fetch` names the document, and the proposal to-do records
  it.

## Amendment, 2026-11-29: what the baseline measured, and the core as built

The baseline is `docs/research/2026-11-29-memory-baseline.md`. Brief size is
`get_brief`'s `mcp_calls.result_bytes` over 30 days rather than the
characters of its result and of the rendered brief: the rendered brief has no
production read path an agent may use, and is bounded at 7,800 characters by
construction. The correction count found 14 owner corrections in 61
owner-typed candidate turns, 4 of them on something already saved.

The core shipped as decided above, with three details the decision left
open. A patch that removes a whole line removes its line break, and a patch
that would leave the body empty is refused. "Saved by" is the newest
revision's editor, else the creator. In the console, the global core sits
above the unfiltered `/memories` list and a project's above
`/memories?project=<name>`; `?core=edit` opens the editor with or without
scripting. The partial unique index is migration `0072_memory_core.sql`;
drizzle-kit quotes an index expression as a column name, so its SQL is
written by hand.

## Amendment, 2026-11-29: write-time discipline as built

`todo:tdo_e79de70e-2dd0-4ba8-8cc1-cf36c8d56afe` shipped the section above
with these mechanisms.

Provenance is the column `memories.provenance` (migration 0076, additive):
`owner`, `inference` or `external`, set by `save_memory` and defaulting to
`inference`. Rows saved before it are NULL. A memory an agent's link cannot
replace without a person is one whose provenance is `owner`, one of type
`core`, or a NULL-provenance `decision`, since that type has always meant a
rule a person chose. A successor saved as `owner` does replace it.
`ownerStatedMemorySql` and `supersededMemorySql` in
`app/search/memory-source.ts` hold the rule, and the console labels each
agent link "in effect" or "waits for your confirmation". On 2026-11-29
production held one unconfirmed agent `supersedes` link and none confirmed.

A use is a successful MCP `fetch` of the memory or an edit of it. The nightly
`memory_use` job (`app/search/memory-use.ts`) carries each memory's newest
fetch from `mcp_calls` onto `memories.last_used_at`, then reprojects every
memory whose search row disagrees with whether it is published, in both
directions. The fetch itself writes nothing, so a read never writes to
`memories` (ADR-0006), and a fetched memory returns to search the next night.
The first run reads the call log's thirty days. Unused is
`MAX(updated_at, last_used_at)` older than 90 days; the brief reads it
against its own clock. The oldest live memory was saved on 2026-10-15, so
none leaves before 2027-01-13.

The gate (`app/concepts/memory-gate.ts`) is deterministic and has no model.
A status snapshot is a type such as `status` or `handoff`, or a title with
progress phrasing: "as of" a date or today, in progress, next steps, where
something stands, uncommitted or unmerged, a PR that is open or merged, a
session summary. A restatement is a live memory with the same normalized
title, a title sharing at least 90% of five or more words, or the same body
of at least 80 characters, unless the save supersedes it. Generic advice is a
title shaped as advice (always, never, prefer, use, avoid) in a memory that
is not a `preference`, `decision` or `core` and holds no anchor: no digit,
code, path, URL, id, dotted or camelCase name, acronym or capitalized name
in mid-sentence. Run over the 191 memories agents saved in the 30 days to
2026-11-29, it refused 7: 5 status snapshots and 2 copies of one test
fixture, and no generic advice. Core memories skip the gate; the cap is
theirs.

## Amendment, 2026-11-30: the old review removed, in two steps

`todo:tdo_8b319d1b-6e62-423d-ad92-1ec208d0b3c0`.

Step one removes the code and deploys like any change. It removes:

- the review concepts: `memory-review*.ts`, `memory-lessons.ts`,
  `memory-reflection.ts`
- the Review section on Memories, and the memory pane's "Memory review"
  line
- the workbench's review cost caps, until then its only write
- the review store, and the review scripts and their tests

Memory subjects, which shared a file with the review store, move to
`app/store/subjects.server.ts`. `/memories?tab=review` now lands on all
memories.

Step two is the `-- valise:by-hand` migration. It drops the review's
triggers on `memories` and `memory_links` first. It then drops the twelve
tables, children before the groups they reference, because D1 enforces
foreign keys. It runs only after step one serves, so no deployed code reads
a dropped table. Had it shipped with the code, production would have run
the old code against dropped tables in the time between the owner's
`npm run db:migrate:prod` and the deploy.

Migration 0062 is not part of it, although the list above names it. 0062
adds `memory_subjects.deleted_at`, which Subjects use. The
`memories_review_project` index on `memories` stays too.

The proposals and the rollups' provenance stay in every backup snapshot
taken before step two. The recovery policy lists the dropped tables as
retired, so the new code still verifies and restores those snapshots and
skips the retired rows. Snapshots are kept for about five weeks (7 daily
and 4 weekly, ADR-0019), so step two also
ships a read-only export the owner runs before migrating.

Step two as built:

- Migration 0082 drops the six review triggers by name, then the twelve
  tables, events and sources before the groups they reference.
- `scripts/recovery-policy.mjs` gains `RETIRED`:
  - `checkTables` accepts the retired names
  - `scripts/backup.mjs` compares a snapshot's table list without them
  - restore iterates the live tables only

  The restore special cases for the review tables are gone.
- `scripts/export-retired-review.mjs` is the owner's read-only export. It
  goes through `prod-read.mjs` and returned all twelve tables (about 4.5 MB)
  against production on 2026-11-30. It waits 1 s between its 13 statements
  and stops without writing if a table holds over 5,000 rows.
- The owner's order is export, migrate, merge, in
  `docs/operations/memory-inbox.md`.

## Amendment, 2026-11-30: unused memories rank down rather than leave search

Owner decision of 2026-11-30, `todo:tdo_222171af-1fcb-4b30-84a3-ea2292e8221a`.
Forget by use took a memory nobody had fetched or edited for 90 days out of
search. A memory that old is often the only record of something rare, such as
an obscure bug, and a query naming its error text should still find it a year
later. The confusion an old memory causes comes from retrieval without a
specific query: the brief, and broad queries where it outranks a current
memory.

An unused memory now stays in search, ranked down, and leaves only the brief
and promotion proposals (`unofferedMemorySql` in
`app/search/memory-source.ts`). `unpublishedMemorySql`, which takes a memory
out of search, is superseded, demoted or promoted. In FTS order an unused
memory's BM25 score is halved, so it outranks a current memory only when it
matches at least twice as well. After reranking, its Jev or Clef probability
is squared: 0.95 becomes 0.90 and 0.6 becomes 0.36, so a strong match stays
near the top and a loose one sinks. A vector candidate is looked up beside
the reranker call, since it never passed through the FTS query. A hit says
`unused_since`. The save-time similar check ranks unused memories evenly,
because restating one is still a restatement. A core memory is never unused.

The nightly `memory_use` job still folds fetches onto `last_used_at`, so a
memory found and fetched stops ranking down the next night. Its sweep now
restores any memory missing from search that should be there; no production
memory had reached 90 days, so it restores none there.

Both rank-down rules are covered by tests. The halving is in
`test/mcp/memory-discipline.worker.test.ts`: an unused memory falls below
current ones, a query only it answers still returns it first, it leaves the
brief, and a fetch lifts it the next night. The squaring is in
`test/mcp/rerank.worker.test.ts`, where Jev's best candidate drops among the
loose matches once unused.
