# 0029. Docs: markdown documents you resume work from, with anchored comment threads

Date: 2026-12-11
Status: accepted
Amends: ADR-0003 (`save_doc` and `comment_doc`; `fetch` takes `doc:`;
`search` takes `type: doc`; `get_brief` gains `docs`), ADR-0004 (`docs:read`
and `docs:write`).

## Context

Work in Valise resumes from a transcript today: a new session reads what an
old one said, or a to-do whose updates say where the work stands. Neither is
something the owner reads on a phone and answers. A transcript is long and
records how the work got somewhere. A to-do's thread records progress, not
the current state of a design.

The owner wants a document to be what work resumes from. An agent in any
client (Claude Code, opencode, Codex) turns a conversation into a markdown
doc. The owner reads it and comments from any device. A later session loads
the doc and its open comments instead of the old transcript.

Owner decisions of 2026-12-11, recorded on
todo:tdo_cdbe109f-f630-4d1c-b9e3-8d47da42a2ae:

- A doc is a new Valise item: a markdown body with revisions, rendered by the
  console. It is not a page. A page (ADR-0026) runs in a sandbox with an
  opaque origin, no `connect-src` beyond its CDNs and no storage, so nothing
  inside it can post a comment or read one. A page can be an optional export
  of a doc.
- Agents edit the body directly, guarded by a revision check, as
  `expected_revision` guards `save_source`. Unclear or undecided points go in
  comment threads, and agents reply there.
- A comment anchors to a quote: `quote`, `prefix` and `suffix`, the shape
  source highlights already use (ADR-0015, amendment of 2026-12-03). A
  comment whose quote leaves the text after an edit shows as detached, not
  deleted.
- One owner. No sharing and no access for anyone else for the foreseeable
  future.
- No chat inside Valise, and Valise runs no model. Talking to a doc happens
  in Herdr, which opens a new claude or opencode session with the doc
  loaded. The Herdr mod is separate work; this record defines what that
  session receives.
- A doc for resuming has a current state, decisions, open questions, a next
  step, and links: the repo and branch, related to-dos, the transcripts that
  produced it.
- A repo copy, such as a file under `docs/specs/`, is at most a one-way
  mirror. Valise holds the real copy.
- `get_brief` lists docs with open comments.

Owner answers of the same day, asked in the session that wrote this record:

- The owner edits the body in the console too, guarded by the same revision
  check.
- Docs are a top-level console section, Docs at `/docs`, not a Library tab.
- An agent or the owner may resolve a thread. Reopening is the same control.

## Decision

### A doc is its own concept

Four tables, every row carrying `user_id`, as `source_highlights` does.

- `docs`: `doc_id` (`doc_` and a UUIDv7), `user_id`, `title`, `body` (the
  current revision's markdown), `revision` (the head number), `project`,
  `tags_json`, `refs_json`, `source_agent`, `source_client`,
  `source_session`, `created_at`, `updated_at`, `archived_at`. Index
  `(user_id, updated_at)`.
- `doc_revisions`, append-only: `revision_id`, `doc_id`, `user_id`,
  `revision` (1, 2, …), `title`, `body`, `note` (one line on what changed,
  empty for the owner's console edits), `author` (`owner` or `agent`),
  `source_agent`, `source_client`, `source_session`, `created_at`. Unique
  `(doc_id, revision)`, which is the conflict guard, as on
  `source_revisions`.
- `doc_threads`: `thread_id` (`dth_`), `doc_id`, `user_id`, `quote`,
  `prefix`, `suffix` (all three empty for a comment on the whole doc),
  `revision` (the revision the quote was taken from), `state` (`open` or
  `resolved`), `waiting_on` (`agent` or `owner`), `resolved_by` (`owner` or
  `agent`, null while open), `created_at`, `updated_at`. Index
  `(user_id, state, updated_at)`.
- `doc_comments`, append-only: `comment_id` (`dcm_`), `thread_id`,
  `doc_id`, `user_id`, `author` (`owner` or `agent`), `body` (markdown),
  `source_agent`, `source_client`, `source_session`, `source_session_name`,
  `created_at`. Index `(thread_id, created_at)`.

A thread is waiting on whoever did not write its last comment. A comment
from the owner sets `waiting_on = 'agent'`; one from an agent sets `owner`.
The column is written in the same batch as the comment, so the brief reads
it from one indexed query instead of finding each thread's last comment.

`refs_json` uses the to-do's ref shape, `{ kind, value }` (`TodoRef` in
`app/concepts/todo-contracts.ts`): `repo`, `branch`, `todo`, `transcript`,
`url`, or a kind the writer coins. Refs are structured rather than links in
the body because Herdr needs the repo and branch to choose where a session
starts, and the console renders a `todo:` ref as the to-do's card.

`body` is capped at 100,000 characters, a comment at 16,384, a quote at
2,000 and its prefix and suffix at 256 each. A doc holds at most 200
threads. These follow the caps on source notes, `comment_todo` and
highlights, sized for a design doc of about 15,000 words.

Every write that changes the body, the title, the tags, a comment or a
thread's state pairs with the doc's `projectionStatement()` in one
`db.batch` (ADR-0001). The projection indexes the title, the body and the
text of open threads' comments, so `search` finds a doc by a question asked
in a comment. `doc_revisions` and `doc_comments` join the append-only rule
in `AGENTS.md`. All four tables go into `TABLES` in
`scripts/recovery-policy.mjs`, parents before children. A doc is deleted
only from the console, and the delete removes its revisions, threads and
comments in one batch.

### Anchoring

A quote is matched against the doc's text as it reads, not against the
markdown. The text is defined once, by `docText(markdown)` in
`app/concepts/doc-text.ts`: the console's own pipeline (`remark-parse`,
`remark-gfm`, `remark-rehype` with raw HTML kept), walked over its text
nodes with the block rule of `indexText` in
`app/features/library/text-quote.ts`, and a raw HTML node read as its text,
which is how the console shows it. Nodes the reader renders as something
other than their text, such as a `todo:` mention drawn as a to-do card, are
skipped by the walk and carry `data-quote-skip` in the reader. Matching is
`findQuote` from the same file, moved to a module the Worker and the
browser both import: whitespace collapsed, and among several occurrences
the one whose surroundings best match the stored prefix and suffix.

Two measurements decided this, from a throwaway probe on 2026-12-11 over six
markdown files in this repository (ADR-0026, `AGENTS.md`, the ADR index and
three design docs, 110 KB):

- The server-side walk produced exactly the text the browser's `indexText`
  read from the rendered page in all six, once raw HTML was read as text. A
  first run without that rule differed on ADR-0026's `"Saved <day>"`.
- Forty-character windows copied from the markdown source were missing from
  the rendered text in 17 to 60 percent of cases per file, and still in 17 to
  54 percent after rendering the window itself as markdown. A quote taken
  from the source is unreliable; a quote taken from the text is exact.

The owner selects rendered text in the console, so the console's quotes are
exact by construction. An agent reads markdown from `fetch`, so `comment_doc`
tries the quote as sent, then the quote rendered as inline markdown, against
`docText`. If neither is found it is a tool error that changes nothing:
"The quote is not in doc:… as it reads. Quote a phrase of plain words from
one paragraph, without markdown syntax such as **, `, [ ]( ) or #."

Whether a thread is anchored is computed at read time from the current body,
never stored. A thread whose quote is not found, or whose prefix and suffix
match no occurrence better than another, is detached. It keeps its quote, its
context and the revision it was taken from, so it can be read against that
revision in the history. Nothing re-anchors a thread to a changed sentence;
a detached thread is answered and resolved, or the owner comments again on
the new text.

### MCP

Two tools, one intent each, under `docs:write`:

- `save_doc` writes a doc. Without `id` it creates one from `title`, `body`
  and optional `project`, `tags`, `refs` and `note`. With `id` it saves a
  new revision and needs `expected_revision`, the revision the caller last
  read. The change is `body` (the whole text) or `patch` (1 to 20
  `{ old_text?, new_text }` span edits, `edit_memory`'s semantics: each
  `old_text` occurs exactly once, applied in order, all or nothing), plus
  any of `title`, `project`, `tags`, `refs` and `note`. `archived: true`
  archives the doc and `archived: false` restores it, the reversible delete
  the 2026-11-04 parity rule asks for; it needs no revision. A stale
  revision is refused with the head number: "doc:… is at revision N, not the
  expected one. Fetch it, merge your change into the current body, and save
  with expected_revision N." The result carries `id`, `revision`, `url`, the
  count of open threads, and `detached`: the threads anchored before this
  revision and not after it, with their quotes, so the agent that took a
  passage out sees which comments it orphaned.
- `comment_doc` discusses a point in a doc. With `quote` (and `prefix`,
  `suffix`) it opens a thread anchored there; with `thread` it replies to
  one; with neither it opens a thread on the whole doc. `resolve: true` or
  `false` with `thread` resolves or reopens it, and the comment `body` is
  then optional. Resolving says what settled it: an agent that resolves a
  thread its edit answered replies in the same call. The result carries the
  thread's `id`, `state`, `waiting_on` and whether it is anchored.

Changing the text and discussing it are two intents a model must tell apart,
so they are two tools, as `update_todo` and `comment_todo` are. A doc needs
no claim: an edit that loses a race is refused by its revision, and a
comment never conflicts.

Reads use the tools there are:

- `fetch` takes `doc:doc_…`. Its text is the body's markdown. Its metadata
  carries `revision`, `revisions`, `project`, `tags`, `refs`, `url`,
  `resolved_threads` (a count), and `threads`: every open thread with its
  `id`, `quote`, `prefix`, `suffix`, `anchored`, `revision`, `waiting_on` and
  its comments, oldest first, each `{ author, by, at, body }`, where `by` is
  the console's byline. `full: true` adds the resolved threads.
- `search` takes `type: "doc"`; a doc hit's metadata carries `revision` and
  `open_threads`.
- `get_brief` gains `docs`: at most five docs with open threads, those with a
  thread waiting on an agent first, then by latest thread activity. Each row
  is `{ id, title, open_threads, waiting_on_agent, updated_at }`. With
  `project`, only that project's docs. One query over `doc_threads`'s
  `(user_id, state, updated_at)` index, grouped by doc and joined to `docs`
  for the title. The hook text renders only docs with a thread waiting on an
  agent, one line each, so the SessionStart text stays short.

A to-do points at a doc with a `doc` ref whose value is the `doc:` id. The
`doc` kind already means "the spec, plan, or ADR it implements", and a doc
is one; its description in `TODO_REF_KINDS` gains "a repo path or a Valise
`doc:` id", and the console renders such a ref as a link to the doc.

`docs:read` and `docs:write` join the scope vocabulary and the whole-case
grant (ADR-0004). Reading a doc through `fetch` and `search` stays under
`search:read`, the cross-concept read, as for every other concept, so
existing grants read docs at once. `docs:read` has no tool yet; it is added
now so a listing tool or the JSON API (ADR-0028) does not cost every client a
second reconnect.

### The resume contract

A session that resumes from a doc receives two things: the id, `doc:doc_…`,
and one prompt, the same in every client:

> Resume from doc:doc_…. Fetch it, answer each open thread waiting on an
> agent with comment_doc, then continue from its Next step. Save what
> changes with save_doc, passing the revision you fetched.

Herdr's mod, the console's Copy resume prompt, and the `doc` skill's own
closing line all use that text. `fetch` gives the session everything else:
the body, the open threads with their quotes, and the refs. The `repo` and
`branch` refs tell Herdr where to start the session; without them it starts
where it is opened.

### The `doc` skill

`skills/doc/SKILL.md` is a built-in skill (`app/concepts/builtin-skills.ts`),
so every MCP client reaches it as a prompt, through `get_skill`, and as
`skill_doc` while it ranks among the ten most-used skills (ADR-0005).
Claude Code's plugin carries a copy at `clients/valise/skills/doc/SKILL.md`
for `/valise:doc`, written by the plugin build from the one source, and a
test fails when the two differ.

The skill writes a doc from the current conversation in the resume shape: a
title that names the work, then Current state, Decisions, Open questions,
Next step and Links, each a `##` heading. Each open question that needs the
owner also becomes a thread on its own sentence, so the owner can answer it
in place. Refs carry the repo, the branch, the to-dos the work touched, and
the transcript when the session knows its id. Asked to update a doc, the
skill fetches it, answers its threads, and saves with `patch` against the
revision it fetched. It ends with the doc's console URL and the resume
prompt.

### Interaction contract

User jobs. (1) Read what an agent wrote and tell it what is wrong or
undecided, on a phone as easily as at a desk. (2) See which docs are waiting
on me and which on an agent. (3) Fix a sentence myself without asking an
agent. (4) Hand a doc to a new session.

Place. Docs is a top-level sidebar entry, after To-dos and Memories, at
`/docs`. A doc opens at `/docs/<doc id>`, a reading page like the source
reader at `/library/read/<source id>`, because a doc is read start to end
and a pane is too narrow for its comments.

Default populated view, the list. Every live doc, most recently updated
first, thirty per page with keyset paging as on Library. A row is the title
(the whole row opens the doc, P13), one meta line, "Revision 4 · Updated
11 Dec 2026 · valise", and a badge when threads are open: "2 waiting on you"
or "1 waiting on agent", both when both. Search, project and tag filters are
GET parameters (P3, P11). Archived docs are behind an Archived filter.

Default populated view, the doc. The title, editable in place (P6), and the
meta line. Project, tags and refs under it; a `todo:` ref is the to-do's
card. The body rendered as markdown at reading width, each anchored quote
highlighted. At 1024 pixels and wider, the threads sit in a column to the
right of the body in document order, detached threads first; below that
width they follow the body under "Comments", and each highlight carries a
numbered marker that links to its thread (`#thread-<id>`), while each thread
carries "Show in text", which links back. A thread is a card: the quote
(muted, cut at two lines), its comments with author and time, "+ Reply", and
Resolve. A detached thread's card reads "No longer in the text · from
revision 3", and the revision is a link to it in the history. Resolved
threads are one line under the open ones, "3 resolved", which opens them.
Then the history line (P14), "5 saved revisions · last 11 Dec 2026", and
"Resume in a session" with the resume prompt in mono and Copy.

Primary action. Comment on a passage. Selecting text in the body shows a
Comment button: next to the selection at 1024 pixels and wider, and in a bar
fixed to the bottom of the viewport below that, clear of the phone's own
selection menu. It opens a modal (P15) with the quote and one field; Comment
posts it. "+ Add comment" under the threads opens the same modal without a
quote, for a comment on the whole doc.

Secondary actions. Reply opens one field in place (P15). Resolve turns the
card into one line, "Resolved by you · Reopen", where it was (P4, P5), and
Reopen is the same control (P12). Edit, a pen at the top of the body, puts a
textarea in the body's box at the body's width and at least its rendered
height (P6), at 16 pixels so a phone does not zoom, with Save and Cancel in
a bar fixed to the bottom on a phone. Save posts the body and the revision
it was opened on, nothing else (P2). Archive sits at the end of the page and
is reversed by Restore in the same place.

Failure states.

- An agent saved a newer revision while the owner edited: Save is refused,
  the textarea keeps the owner's text, and the alert line reads "Revision 5
  was saved while you edited. Your text is still here; copy it, then open
  revision 5 and edit again." with a link that opens revision 5 in a new tab.
- The owner's edit took the quoted text of open threads out: the save
  succeeds and the alert line reads "This edit took the text of 2 comments
  out; they are listed under Detached."
- A comment whose quote is no longer in the text, because the body changed
  after the page loaded: refused with "The text changed since you opened this
  page. Reload to comment on the current text.", and the modal keeps the
  comment.
- An empty comment or reply: the button stays disabled; without scripting
  the post is refused with the field kept.
- An unknown doc id: 404. An archived doc opens with "Archived" under the
  title and Restore.
- No docs: "No docs yet. Ask an agent to write one with the doc skill."
- Without scripting: selection does not work, so "+ Add comment" opens the
  modal (`?comment=new`) with a quote field to paste into; every other
  control is a link or a form button.

Loading budget. The list is one D1 query: thirty docs with their open-thread
counts from a grouped subquery on the thread index. A doc is one batch of
three statements (the doc, its threads, their comments), the body rendered on
the server, and `docText` over the body once for the anchored flags; a
100,000-character body is the budget's worst case, and the console slice
records its time. The history modal is one query when opened.

Evidence boundary. Data integrity: the d1 suite (a revision and its
projection in one batch; a stale revision refused and nothing written;
`waiting_on` after each author; resolve and reopen; tenant isolation on all
four tables; the brief's query against 200 threads over 40 docs). Retrieval:
mcp worker tests (`save_doc` create, revise by body and by patch, conflict,
archive and restore, `detached` in the result; `comment_doc` on a quote, on
the whole doc, reply, resolve with a comment, reopen, a markdown-shaped quote
found, a quote not found refused; `fetch` with and without `full`; `search`
with `type: doc`; the `docs` section of `get_brief`; `save_doc` refused on a
grant without `docs:write`). Anchoring: a Playwright test renders a corpus of
markdown files in the reader and asserts that `docText` equals `indexText`
on each, the 2026-12-11 probe kept as a test. Browser usability: a Playwright
spec on a doc of about 8,000 words with 30 threads, some detached and some
resolved, at 1280 and 390 pixels: select a passage and comment, reply,
resolve and reopen, edit the body so a thread detaches, the conflict state,
and the no-script comment path; screenshots of the list, the doc and the
comment modal at both widths. Production: the owner writes a doc with the
`doc` skill from a real session, comments on it from a phone, and a new
session resumes from it with the resume prompt.

Mocks of the list, the doc with its threads, and the comment modal, at 1280
and 390 pixels, go in `docs/design/evidence/2026-12-11-docs/` before the
console is built.

### Slices

Each slice is a child to-do of todo:tdo_cdbe109f-f630-4d1c-b9e3-8d47da42a2ae
and its own pull request, in this order:

1. This record.
2. Tables, migration, `docText`, `save_doc`, `comment_doc`, `fetch`,
   `search`, the brief section, the scopes, the recovery policy, and the
   append-only rule in `AGENTS.md`.
3. The console: mocks, then the list and the reader with comments, the
   editor and the history.
4. The `doc` skill and its plugin copy.

## Alternatives considered

- A doc as a memory. `save_memory` holds one durable claim and refuses a
  status snapshot by design (ADR-0025), and a doc is mostly a status
  snapshot: where the work stands now. Memories are also capped at 16,384
  characters and have no threads.
- A doc as a source of kind `document`. Sources have revisions, markdown
  notes and quote-anchored highlights, which is close. But a source is a
  saved outside reference, highlights carry a note rather than a thread,
  have no state and no reply, and are not tied to a revision. Bending
  highlights into threads would change what every bookmark's highlights
  mean.
- A doc as a to-do's body with its comments. A to-do is claimable work with
  a lease; its body has no revisions and its comments no anchors. A doc is
  read and discussed, not claimed, and one doc can serve several to-dos.
- A doc as a page. Ruled out by the owner: the page sandbox can carry no
  comment, and the console cannot reach into it.
- One `save_doc` tool that also comments. Rejected: changing the text and
  discussing it are two intents, and a model picks between two names better
  than between two argument patterns of one.

## Consequences

- A client that consented before `docs:write` existed holds a stored grant
  without it, so `save_doc` and `comment_doc` are refused as out of scope
  until the client reconnects and consents again. Reading docs works at once.
  `fetch`'s id pattern and `search`'s type enum are input schemas a client
  caches, so a client that cached them rejects `doc:` until it lists tools
  again (`docs/operations/mcp-catalog-refresh.md`).
- Two writers share one body. The revision check makes a lost update
  impossible, at the price that the slower writer merges by hand: an agent
  by fetching again, the owner by copying the draft.
- Anchors survive any edit that leaves the quoted sentence alone, and only
  those. A reworded sentence detaches its thread on purpose; matching a
  changed sentence approximately would attach a comment to text it was not
  about.
- Nothing links a doc's revisions to transcripts on its own. The plugin's
  MCP connection sends no session header today (`clients/valise/mcp_config.json`),
  so a revision's `source_session` is not a transcript's session id. The
  link is a `transcript` ref that the skill writes when it knows the id.
- Docs are not in the portable library export (`/library/export`) or the
  Mac app's board. Backups carry them.

## Open questions

- **A page exported from a doc.** Forced by: a doc the owner wants to send to
  someone outside Valise. Kept open by: a single owner, and ADR-0026's
  pages already hosting any HTML file an agent renders.
- **A one-way mirror into a repository.** Forced by: a doc that must also be
  reviewed in a pull request, such as a spec. Kept open by: an agent can
  write the file itself from `fetch`, and a mirror needs a rule for who
  writes the copy and when.
- **Listing docs over MCP.** Forced by: Herdr's picker, or a client that must
  page through every doc without a query. Kept open by: `get_brief` lists
  the docs with open threads, `search` with `type: doc` finds the rest, and
  the console lists them all. The candidates are `list_docs` paged like
  `list_sources`, and the JSON API of ADR-0028 under `docs:read`.
- **Transcript links without a ref.** Forced by: the plugin sending its
  session id on MCP calls, after which a revision's `source_session` names
  a transcript. Kept open by: the skill's `transcript` ref.
- **Threads aligned beside their quotes.** Forced by: docs whose threads the
  owner cannot find in a document-order column. Kept open by: the markers
  and Show in text links, which work at every width and without scripting.
- **Making an earlier revision current.** Forced by: an agent edit the owner
  wants undone whole. Kept open by: the history shows every revision, and a
  save of its text is one call.

## Owner decisions this record waits on

1. The body cap of 100,000 characters. Default: yes.
2. The hook text lists only docs with a thread waiting on an agent, while
   `get_brief`'s structured `docs` section lists every doc with an open
   thread. Default: yes.
3. The Claude Code plugin carries a generated copy of the `doc` skill for
   `/valise:doc`. Default: yes.
