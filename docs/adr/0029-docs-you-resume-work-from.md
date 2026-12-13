# 0029. Docs: markdown documents you resume work from, with anchored comment threads

Date: 2026-12-11
Status: accepted
Amends: ADR-0003 (`save_doc` and `comment_doc`; `fetch` takes `doc:`;
`search` takes `type: doc`; `get_brief` gains `docs`), ADR-0004 (`docs:read`
and `docs:write`).

## Amendments

- 2026-12-13, the comment rail (owner request of 2026-12-13,
  todo:tdo_4c2df43b-6028-4945-8982-8d31f241d066). This settles the open
  question "Threads aligned beside their quotes".
  - Beside the body, each anchored card starts level with the first line of
    its quote. When the card above reaches further down, it starts under
    that card instead. Whole-doc and detached threads come first, stacked
    under "Comments". The order is still `fetch`'s, so placing a card only
    ever adds space above it and never reorders the cards. The card's top
    margin is the only thing that changes. A thread written on the page
    takes its place in that order at once, so it lands at its quote
    without a reload.
  - Placement runs after hydration and again when the body, a card or the
    window changes size. An open reply pushes the cards under it down. A
    resolved card becomes its one line where it was, and a card it had
    pushed down moves back up toward its own quote, no higher. "Beside"
    means the rail starts right of the body's box, measured, not a
    breakpoint, so a pane that narrows the page also stacks the cards.
    The offset is a `--placed` property that only the side-by-side
    container query turns into a margin. Opening or closing the inspector
    therefore stacks or places the cards in the same layout pass its hold
    measures, and the clicked card stays where it was. Under the body,
    without scripting, and while the body's editor is open, the cards stack
    as before.
  - "+ Add comment" sits under "Comments", above the threads. Placed cards
    can run the rail down to the last quote, so under the threads it could
    be screens away. History, sessions, "Resume in a session" and Archive
    still follow the threads.
  - The rail's grids (`.doc-aside`, `.doc-threads`, `.doc-thread`) have a
    `minmax(0, 1fr)` track, as `.doc-article` does. A code block in a
    comment grew the auto track to its longest line and pushed the rail
    past the window.
  - Project and tags are the `.facts` list the other panes use. Project is
    `ProjectField`, and both offer the owner's vocabulary, which reads docs
    too. In the header's flex row, the project editor, laid over the value
    as P6 says, had only the chip's width and collapsed under Save.
  - A sent comment clears its stored draft, so the next one opens empty. A
    refused one writes it back, so the reload a stale refusal asks for
    still finds it. Cmd+Enter or Ctrl+Enter sends a comment or a reply.
  - Reply, Resolve and Reopen are `Button variant="link"`, the console's
    one text button. A to-do's Block this and Cancel to-do and Activity's
    reset link use it too, in place of `.ghost-link`, which is gone. A raw
    `<button>` with its own class loses to the base button's hover fill,
    which is how Reply and Resolve came to turn purple.
  - Evidence: `docs/design/evidence/2026-12-13-doc-comment-rail/` at 1280
    and 390 pixels, and `test/ui/doc-comment-rail.spec.ts`.

- 2026-12-13, the inspector beside a doc
  (todo:tdo_49703e66-17ba-4574-9b8d-31c507bb5af1). On `/docs/<doc id>` a
  to-do or memory card opens that item in the console's right-hand pane
  instead of leaving for `/todos` or `/memories`, so the doc stays where it
  was read. The interaction contract:
  - Job: see what a doc points at (a to-do's state and status, a memory's
    claim) and come back to the same line of the doc. Changing the item is a
    second job, done in its own pane.
  - Place: `?open=<id>` on the doc's URL (P3), beside `revision` and
    `resolved`, which the inspector's links carry. Every card on the page
    links there: in the body, in the refs, in a thread's comments, and in the
    pane itself, where a card replaces what the pane shows. Reply, Resolve,
    "Show in text", a marker, and showing or hiding resolved threads keep
    the pane. Edit, the history, a revision and "+ Add comment" drop `open`
    and close it: one pane, or one modal, at a time.
  - Default view: no pane. Open, the pane is `Modal size="pane"`, the same
    element and width as on `/todos`. A to-do shows its state, project and
    tags, its status line, what it is blocked on, its body read-only, and
    its refs. A memory shows its type, project and tags, its body and when
    it was last updated. The header carries the title and one link, "Open
    in To-dos" or "Open in Memories", to the item's own pane, where it is
    edited.
  - Desktop: the pane docks on the window's right edge and the page gives up
    its width, as on `/todos`. Whether the threads sit beside the body or
    under it depends on the width the page has, not the window's: a
    container query on `.doc-frame` puts them beside the body from 61.25rem
    (919 pixels) of page, which is what a 1024-pixel window without a pane
    gives, so a doc with no pane open lays out as before. At 1280 with
    the default pane the threads go under the body; at 1600 they stay
    beside it. The clicked card keeps its offset from the top of the
    viewport when the pane opens and closes (P4), including a card in a
    thread that the narrower page moves under the body. When the page
    cannot scroll that far, a card in the first thread moved near the
    page's end, it scrolls to its end and the card stays in view; padding
    the page with blank space to make room was rejected. `Modal` takes a
    `holdTarget` in place of its parent element. The doc finds the card
    again by its link and its place among cards with that link, because
    react-markdown remounts its links on every render and the element
    clicked is gone by the time the pane opens.
  - Phone, below 48rem: the pane is the bottom sheet at half height, with
    the grip to take it to full. Opening scrolls by the overlap so the
    clicked card sits on the sheet's edge, as a row does on `/todos`.
  - Comment threads: the pane is outside `.doc-body`, so text selected in
    it raises no Comment button and never becomes a quote. Markers and
    "Show in text" keep working with the pane open.
  - The doc's refs: a `memory:` ref is a card too, as a `todo:` ref was,
    and the header's cards are titled through `MentionTitles`; before, a
    ref card named only its short id.
  - Close: the close button, or Escape, with `replace`. Neither runs the
    doc's loader: `shouldRevalidate` skips a change of `open` alone.
  - Failure: an id that is malformed opens nothing. An id that is gone or
    not the reader's opens the pane with "This to-do is not in your Valise.
    It may have been deleted." (or memory), and the doc renders as usual.
    An archived memory, whose card reads "archived", says "This memory is
    archived." Neither has an Open link, since neither has a pane to open.
    A failed read says "Could not load this to-do." and keeps the link.
  - Loading budget: a click opens the pane on its own frame, titled with
    the title the clicked card showed, and one `GET /inspect?id=` fills it:
    one D1 read for a memory (two when it is archived), two for a to-do
    (the row, then its updates for the status line). The doc route's
    loader does not run; only the root's does, as on any console
    navigation. On a reload the doc's loader makes the same reads and
    renders the pane open. Without scripting the server renders it docked
    as with scripting, with a Close link.
  - Not in this change: editing in the inspector. `TodoCard` and
    `MemoryDetail` post to, link to and close back to their own routes;
    mounting them here means routing every form and href through the doc.
    It is an open question below.
  - Evidence: `test/ui/doc-inspector.spec.ts`. At 1280: open from the
    body, a ref and a thread comment; the clicked card held on open and
    close; no doc-route loader request; a card inside the pane replacing
    it; Escape; selection in the pane offering no Comment; a reload
    restoring the pane; a marker followed with the pane open. At 1600 the
    threads stay beside the body. At 390: the sheet at half height with the
    card above it, and a fixed bar inside `.doc-frame` still on the
    viewport (checked in Chromium and WebKit, since the frame is a size
    container). An 8,000-word doc with 27 threads at 1280 and 390, from a
    card halfway down the body and one in thread 20. A done to-do with a
    long title, a blocked one, one with no status, and an archived memory.
    An unknown id, a malformed one and a failed read. Scripting off at
    1280. Screenshots in `docs/design/evidence/2026-12-13-doc-inspector/`.

- 2026-12-12, memory mentions (todo:tdo_f4a38b46-efe4-4702-b7f9-3a4f5c568cab).
  A `memory:mem_…` in a doc, a to-do or a memory is a card like a `todo:`
  mention: the memory icon, its title (or its body's first line) and its
  type, `archived` and struck through once archived, linking to
  `/memories?open=…`. `remarkTodoMentions` is `remarkMentions`, the card is
  `MentionCard` in `app/components/mention.tsx`, and the titles come from
  `/mentions`, which replaces `/todos/mentions`. `docText` skips a memory
  card as it skips a to-do card, because both carry `dataMention`, so a
  quote never includes a card's title.
  - `.doc-article` has a `minmax(0, 1fr)` track. Its auto track grew to a
    card's unbreakable title, so a doc with a long to-do title scrolled
    sideways at 390 pixels; a memory title is usually longer.
  - Evidence: a local doc naming 90 to-dos and 6 memories (105 cards) gets
    every card titled at 1280 and 390, 24 pixels high, with no sideways
    scroll, in `docs/design/evidence/2026-12-12-mentions/`. A page titles
    at most 100 distinct ids; the rest stay cards with their short ids.
  - The `doc` skill writes memories in Links as their ids too; plugin 0.15.1
    carries that copy.

- 2026-12-11, slice 4 (todo:tdo_bae72568-3a1f-4ea7-9faa-f87cec3639a7).
  `skills/doc/SKILL.md` is the built-in `doc` skill, tagged `meta` and
  `docs` in project `valise`. `scripts/build-plugin-cli.mjs`, the plugin
  build `npm run plugin:cli` runs, copies it byte for byte to
  `clients/valise/skills/doc/SKILL.md`, and `test/clients/plugin-cli.test.ts`
  fails when the copy differs. Plugin 0.15.0 carries it as `/valise:doc`.
  - Every section heading is written, with "None." under an empty one, so
    a resuming session finds the shape it expects.
  - An open question is a paragraph whose first sentence is the question,
    and that sentence is the thread's quote, so the owner answers it in
    place. A question for the next agent stays in the text without a
    thread.
  - The skill writes a `transcript` ref in no case. It says the doc id in
    the reply lists the session on the doc when the session's transcript
    reaches Valise; the ADR's fallback, a `transcript` ref for a session
    whose transcript does not, is left to the writer, who cannot tell
    which kind of session it is in.
  - `save_doc`'s description says to read the doc skill before writing a
    new doc (ADR-0003, amendment of the same date). Without that sentence,
    a Claude Sonnet session asked to "write this up in Valise" called
    `save_doc` directly: its doc had sections, but no threads and no resume
    prompt. With it, the same prompt loaded `skill_doc`, wrote the five
    sections, opened a thread on each of the two owner questions, and ended
    with the link and the resume prompt.
  - End to end, against `npm run dev` with `claude -p --strict-mcp-config`
    so nothing reached production: session 1 wrote the doc above; the owner
    replied to both threads in the console, which put them on the agent; a
    fresh session given only the resume prompt fetched the doc, answered
    and resolved both threads with `comment_doc`, and saved revision 2 with
    `patch` and `expected_revision: 1`, moving the answers into Decisions.
    The plugin's `/valise:doc` is the same text, checked byte for byte, and
    was not run separately.
- 2026-12-11, slice 3 (todo:tdo_09b32685-01cd-4f17-9068-2811cadb5981). The
  console shipped as the interaction contract describes, with these
  particulars.
  - Refs are read-only in the console: a `todo` ref renders as its mention
    card, a URL as a link, anything else as code. An agent writes them with
    `save_doc`; an owner who needs to change one asks an agent. The details
    editors cover title, project and tags.
  - `doc` joins `itemPath`, so `fetch` of a doc carries `url`, and
    `save_doc`'s result gains `url`, `/docs/<doc id>` on the caller's
    origin (ADR-0003, amendment of the same date).
  - The history modal is `VersionHistory`, as everywhere else in the
    console: selecting a row shows its note, and "Open revision n" goes to
    `?revision=n`.
  - Markers are placed on the server from `anchorQuote` over `docText`. The
    tint is placed in the browser by running `anchorQuote` again over the
    page's own text, so the two agree by rule rather than by carried
    offsets.
  - `docText` skips whitespace text whose parent is a table, `thead`,
    `tbody`, `tfoot` or `tr`, because React renders none there. The corpus
    test in `test/ui/docs.spec.ts` found it. Over the files in
    `test/ui/fixtures/doc-corpus/` (prose, lists, task lists, a table,
    code, nested quotes, a to-do mention card, raw HTML, an image and edge
    cases), it checks that the page's text equals `docText` in Chromium,
    and that threads opened after the hard structure are tinted by the
    browser's own `indexText` and `anchorQuote` on exactly their quotes.
  - `anchorQuote` keeps the normalised form of the last text it was given.
    Normalising a 98,142-character body again for each of 200 quoted
    threads took the loader 4.7 to 4.9 seconds; with the cache, the
    loader takes 27 to 34 ms, over three loads at 1280 and three at 390,
    in Playwright against `wrangler dev` on a laptop. That is the loader's
    own time, before rendering, at the open-thread cap. Production has not
    been measured.
  - A quote the console's comment form sends is refused with console copy
    per reason: stale ("The text changed since you opened this page. Reload
    to comment on the current text."), ambiguous, missing and archived. A
    stale refusal keeps the comment's body and drops the quote.

- 2026-12-11, slice 2 (todo:tdo_3d9662ad-cb8c-4a7c-b9a0-e160ea1b5fd9). The
  data and MCP half shipped as written, with these particulars.
  - `save_doc`'s result and `fetch` carry no `url` until slice 3 serves
    `/docs/<doc id>`, so no answer points at a page that does not exist yet.
    Slice 3 adds `doc` to `itemPath`, and both gain the link.
  - A thread in `fetch` is `{ id, quote, prefix, suffix, anchored, revision,
    state, waiting_on, comments }`, with `resolved_by` on a resolved one and
    `older_comments` when comments were left out. `id` is the bare `dth_…`
    that `comment_doc`'s `thread` takes. A comment's `by` is "You" for the
    owner and the agent's byline otherwise. Resolved threads come under
    `resolved`, and `next_cursor` is an offset into them.
  - `type: "doc"` joins `PROJECTED_CONCEPTS`, not `include_library`: a doc
    is the owner's working record, not a library item, and the library
    set's meaning stays what clients cached.
  - A stored prefix that is empty because the quote opened the text scores
    one where the occurrence still opens the text, and counts as shared
    there under rule 4; an empty suffix the same at the end. Otherwise a
    thread on a doc's first words would tie with any later copy of them.
  - Context is compared without the space between it and the quote, so a
    caller's prefix "We use" identifies "We use the cache" as "We use "
    does. A quote that only the caller's context, longer than the 64
    characters stored, tells apart is refused as ambiguous, since the stored
    anchor would be detached on its first read.
  - A patch keeps the body's leading and trailing whitespace, which
    `edit_memory` trims, because leading spaces can make a doc's first
    block an indented code block.
  - Writes re-check in their batch what they read before it: a body save
    applies only while the doc is at the revision read and not archived; a
    comment, a new thread and a reopen apply only while the doc is not
    archived; a new thread or a reopen only while the doc has fewer than 200
    open threads. A write that loses gets the refusal it would have had.
  - The search row's comments are the open threads' comments oldest first,
    cut to about 4 KB: the character cut is scaled by the text's bytes per
    character.
  - `remarkTodoMentions` moved to `app/concepts/markdown-mentions.ts` so
    `docText` and the console's renderer import one plugin without React.
    `edit_memory`'s span edits moved to `app/concepts/span-patch.ts`, which
    `save_doc`'s `patch` shares; the core memory's refusals read as before.
  - The Playwright corpus test that `docText` equals `indexText` moves to
    slice 3, which adds `data-quote-skip` to the mention card it depends on.
    Unit tests in `test/clients/anchor-quote.test.ts` cover `docText` and
    `anchorQuote`.
  - `transcript-context.ts`'s mention pre-filter learns `doc:doc_`, so a
    session that names a doc is indexed like one that names a to-do.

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
- The owner edits the body in the console too, under the same revision
  check.
- Docs are a top-level console section, Docs at `/docs`, not a Library tab.
- An agent or the owner may resolve a thread. Reopening is the same control.

## Decision

### A doc is its own concept

Four tables. Every row carries `user_id`, as `source_highlights` does.

- `docs`: `doc_id` (`doc_` and a UUIDv7), `user_id`, `title`, `body` (the
  head revision's markdown), `revision` (the head number), `project`,
  `tags_json`, `refs_json`, `source_agent`, `source_client`,
  `source_session`, `created_at`, `updated_at`, `archived_at`. Indexes
  `(user_id, archived_at, created_at)` and
  `(user_id, archived_at, updated_at)`.
- `doc_revisions`, append-only: `revision_id`, `doc_id`, `user_id`,
  `revision` (1, 2, …), `body`, `note` (one line on what changed; empty for
  the owner's console edits), `author` (`owner` or `agent`), `source_agent`,
  `source_client`, `source_session`, `created_at`. Unique
  `(doc_id, revision)`, which is the conflict guard, as on
  `source_revisions`.
- `doc_threads`: `thread_id` (`dth_` and a UUIDv7), `doc_id`, `user_id`,
  `quote`, `prefix`, `suffix` (all three empty for a thread on the whole
  doc), `revision` (the revision the quote was taken from), `state` (`open`
  or `resolved`), `waiting_on` (`agent`, `owner`, or null while resolved),
  `resolved_by` (`owner`, `agent`, or null while open), `created_at`,
  `updated_at`. Indexes `(doc_id, state)` for the reader and the counts, and
  `(user_id, state, updated_at)` for the brief.
- `doc_comments`, append-only: `comment_id` (`dcm_` and a UUIDv7),
  `thread_id`, `doc_id`, `user_id`, `author` (`owner` or `agent`), `body`
  (markdown), `source_agent`, `source_client`, `source_session`,
  `source_session_name`, `created_at`. Indexes `(thread_id, created_at)`
  and `(doc_id, created_at)`; comments read in `(created_at, comment_id)`
  order, which is when they were written, not a promise about commit order
  between two requests in the same second.

A revision is a change to the body and nothing else. Title, project, tags
and refs are the doc's details: they change without a revision and without a
revision check, last write wins, as a to-do's details do. So renaming a doc
never turns someone's body edit into a conflict, and the history is a list
of body versions.

`refs_json` uses the to-do's ref shape, `{ kind, value }` (`TodoRef` in
`app/concepts/todo-contracts.ts`): `repo`, `branch`, `todo`, `transcript`,
`url`, or a kind the writer coins. Refs are structured rather than links in
the body because Herdr reads the repo and branch to choose where a session
starts, and the console renders a `todo:` ref as the to-do's card.

Caps: a body of 100,000 characters, about 15,000 words; a comment of 16,384,
as `comment_todo`; a quote of 2,000, with prefix and suffix of 64 each,
`CONTEXT` in `app/features/library/text-quote.ts`; 200 open threads per doc.
Resolved threads do not count against the cap.

Every write that changes the body, a detail, a comment or a thread's state
pairs with the doc's `projectionStatement()` in one `db.batch` (ADR-0001),
in its in-batch `ProjectionSelect` form, so a comment and a revision that
commit together cannot project a stale row. `search_docs.body` holds 16 KB.
A doc's projection packs the title, then the text of open threads' comments
up to 4 KB, then the body until the cap. A long doc is searchable by its
title, its open questions and its opening; the rest is reached by `fetch`.

`doc_revisions` and `doc_comments` join the append-only rule in `AGENTS.md`.
All four tables go into `TABLES` in `scripts/recovery-policy.mjs`, parents
before children.

Archiving is the only removal. `save_doc` with `archived: true`, or Archive
in the console, sets `archived_at` and unpublishes the projection in the same
batch, as `setSourceArchived` does for a source. An archived doc leaves the list,
`search` and `get_brief`; `fetch` still reads it, and its metadata says
`archived_at`. `comment_doc` and a body save on an archived doc are refused
with "doc:… is archived. Restore it with save_doc archived: false first."
Restore reverses all of it. Deleting a doc for good is an open question.

### Anchoring

A quote is matched against the doc's text as it reads, not against the
markdown. The text is defined once, by `docText(markdown)` in
`app/concepts/doc-text.ts`. It runs the reader's own pipeline:
`remark-parse` with the reader's remark plugins (`remark-gfm` and
`remarkTodoMentions`), then `remark-rehype` with raw HTML kept. It walks the
text nodes with the block rule of `indexText` in
`app/features/library/text-quote.ts`. A raw HTML node is read as its literal
text, because react-markdown in the reader never turns raw HTML into markup
and shows it as literal text instead: the probe below found `<day>` in the
DOM. A node the reader draws as something other than its
text, such as a `todo:` mention drawn as a to-do card, is skipped by the walk
and carries `data-quote-skip` in the reader. `TodoMentionCard` does not
carry it today; slice 3 adds it.

Two measurements decided this, from a throwaway probe on 2026-12-11 over six
markdown files in this repository (ADR-0026, `AGENTS.md`, the ADR index and
three design docs, 110 KB):

- The server-side walk produced exactly the text the browser's `indexText`
  read from the rendered page in all six, once raw HTML was read as text. A
  first run without that rule differed on ADR-0026's `"Saved <day>"`. None of
  the six contained a `todo:` mention, so the mention rule is unmeasured; the
  corpus test in the evidence boundary includes one.
- Forty-character windows copied from the markdown source were missing from
  the rendered text in 17 to 60 percent of cases per file, and still in 17 to
  54 percent after rendering the window itself as markdown. A quote taken
  from the source is unreliable; a quote taken from the text is exact.

`anchorQuote(text, { quote, prefix, suffix })` in the same module decides
where a thread sits. It is new code beside `findQuote`, whose ranking it
reuses and whose tie rule it does not:

A thread with an empty quote is on the whole doc; it is never detached and
`anchorQuote` is not called for it. For any other thread:

1. Find every occurrence of the quote, whitespace collapsed.
2. None: detached.
3. Score each occurrence by the characters its surroundings share with the
   stored prefix (from the end) and suffix (from the start), as `findQuote`
   does.
4. The best occurrence anchors the thread only if its score is strictly
   higher than every other occurrence's, and it shares at least 16
   characters, or the whole stored context when that is shorter, with the
   stored prefix or the stored suffix. Otherwise: detached.

Rule 4 is what keeps a thread off text it was not about. When the sentence it
was on is deleted and the same phrase survives elsewhere, the survivor's
surroundings do not match, so the thread detaches instead of moving. When
someone edits the words right around a quote, the thread may detach too; the
cost is a comment answered against the revision it came from.

Creating a thread stores what the server matched, not what the caller sent.
`comment_doc` tries the quote as sent, then the quote rendered as inline
markdown, against `docText` of the head revision. It needs exactly one
occurrence, or one that the sent prefix or suffix makes the strict best.
It then stores the matched text as `quote` and takes `prefix` and `suffix`
from `docText` around the match, 64 characters each. A console comment goes
through the same path, so every stored anchor has the same form. The
refusals change nothing:

- Not found: "The quote is not in doc:… as it reads. Quote a phrase of plain
  words from one paragraph, without markdown syntax such as **, `, [ ]( )
  or #."
- Ambiguous: "The quote appears 3 times in doc:…. Quote a longer phrase, or
  send prefix or suffix with the words just before or after it."

Whether a thread is anchored is computed at read time from the head body,
never stored. A detached thread keeps its quote, its context and the
revision it was taken from, and is read against that revision.

### MCP

Two tools, one intent each, under `docs:write`:

- `save_doc` writes a doc. Without `id` it creates one from `title`, `body`
  and optional `project`, `tags`, `refs` and `note`. A create whose title and
  body match a live doc of the caller's created in the last ten minutes
  returns that doc with `created: false` and writes nothing, so a retried
  create is safe, as `save_subject` is. With `id`, a new body needs
  `expected_revision`, the revision the caller last read, and is either
  `body` (the whole text) or `patch` (1 to 20 `{ old_text?, new_text }` span
  edits with `edit_memory`'s semantics: each `old_text` occurs exactly once,
  applied in order, all or nothing), with an optional `note`. `title`,
  `project`, `tags` and `refs` change the details and need no revision.
  `archived: true` archives the doc and `archived: false` restores it, the
  reversible delete the 2026-11-04 parity rule asks for. A stale revision is
  refused with the head number: "doc:… is at revision N, not the expected
  one. Fetch it, merge your change into the current body, and save with
  expected_revision N." The result carries `id`, `revision`, `url`, the count
  of open threads, and `detached`: the open threads anchored before this
  revision and not after it, with their quotes, so an agent that took a
  passage out sees which comments it orphaned.
- `comment_doc` discusses a point in a doc. With `quote` (and optional
  `prefix`, `suffix`, and `revision`, the revision the quote was read from)
  it opens a thread anchored there. A `revision` that is not the head is
  refused, "doc:… is at revision N. Fetch it and quote the current text.",
  so a quote read from an older body is never matched against a newer one; with `thread` it
  replies to one; with neither it opens a thread on the whole doc. `resolve:
  true` or `false` with `thread` resolves or reopens it, and the comment
  `body` is then optional. A comment identical to the thread's last comment
  by the same author is not added twice. The result carries the thread's
  `id`, `state`, `waiting_on` and whether it is anchored.

A thread's state moves like this, each step one batch:

| Event | `state` | `waiting_on` |
|---|---|---|
| The owner opens a thread or replies | `open` | `agent` |
| An agent opens a thread or replies | `open` | `owner` |
| A reply to a resolved thread | `open` | as for any reply |
| Resolve, by either side, with or without a comment | `resolved` | null |
| Reopen without a comment | `open` | the side that did not reopen it |
| Resolve on a resolved thread, reopen on an open one | unchanged | unchanged |

D1 applies one batch at a time, so a thread's state is that of the last
event committed. A reply committed after a resolve reopens the thread, so an
answer that crosses a resolve in flight is never filed where nobody looks. A
resolve committed after a reply resolves the thread with that reply in it:
resolving applies to the thread as it stands. The last two rows make a
retried resolve or reopen a no-op rather than an error.

Changing the text and discussing it are two intents a model must tell apart,
so they are two tools, as `update_todo` and `comment_todo` are. A doc needs
no claim: an edit that loses a race is refused by its revision, and comments
append.

Reads use the tools there are:

- `fetch` takes `doc:doc_…`. Its text is the body's markdown. Its metadata
  carries `revision`, `revisions`, `project`, `tags`, `refs`, `url`,
  `archived_at` when archived, `resolved_threads` (a count), and `threads`:
  every open thread, whole-doc threads first, then detached ones, then the
  rest in document order. A thread carries `id`, `quote`, `prefix`,
  `suffix`, `anchored`, `revision`, `waiting_on`, and its ten newest
  comments, oldest first, each `{ author, by, at, body }`, where `by` is the
  console's byline, with `older_comments` counting the rest. `full: true`
  gives every comment of the open threads and adds the resolved threads,
  newest first, 50 per page with `next_cursor`, as a to-do's updates page.
  `doc:doc_…#r-3` fetches revision 3's body with the current threads that
  were taken from revisions up to 3, anchored against that body, the shape
  `fetch` already uses for a transcript message (`transcript:…#t-12`), so an
  agent can read a detached thread in its place. The threads' comments and
  states are today's; a revision view is the old text, not an old snapshot
  of the discussion.
- `search` takes `type: "doc"`; a doc hit's metadata carries `revision` and
  `open_threads`.
- `get_brief` gains `docs`: docs with open threads, at most five, with
  `has_more`, like every brief section. Docs with a thread waiting on an
  agent come first, then by latest thread activity. Each row is `{ id,
  title, waiting_on_agent, waiting_on_owner, updated_at }`, counts of open
  threads. With `project`, only that project's docs; archived docs never.
  One query over the `(user_id, state, updated_at)` index, grouped by doc
  and joined to `docs`. The hook text renders the same rows as information,
  one line each, "Doc with open comments: <title> (doc:…), 2 waiting on an
  agent, 1 on the owner", and gives no instruction to answer them.

The hook text points, and does not assign. Answering threads is work, and
Valise's to-do lease is the only queue (ADR-0010): a session answers a doc's
threads when the owner starts it on that doc with the resume prompt, or when
it holds a to-do whose `doc` ref names the doc. Two sessions that both see
the line in their brief do not both pick it up.

A to-do points at a doc with a `doc` ref whose value is the `doc:` id. The
`doc` kind already means "the spec, plan, or ADR it implements", and a doc
is one; its description in `TODO_REF_KINDS` gains "a repo path or a Valise
`doc:` id", and the console renders such a ref as a link to the doc.

### Scopes

`docs:read` and `docs:write` join the vocabulary and the whole-case grant
(ADR-0004). Reading a doc through `fetch` and `search` stays under
`search:read`, the cross-concept read, so every existing grant reads docs at
once. `docs:read` has no tool yet; it ships with `docs:write` so a listing
tool later does not ask every client to consent a second time.

Two kinds of existing client lack `docs:write`:

- A whole-case grant issued before the scope existed. Its client consents
  again once, by reconnecting. Superseded on 2026-12-12 (ADR-0004
  amendment): a whole-case grant is read with today's whole case, so it
  holds `docs:write` without reconnecting.
- A client that names its scopes holds exactly what it named
  (`consentGrant` in `app/auth/scopes.ts`), so reconnecting does not help.
  The CLI's `WRITE_SCOPES` (`clients/valise-cli/auth.mjs`), which the Mac
  app's sign-in also asks for, gains `docs:read docs:write`; a console-minted
  token gets them only when minted with them. Both changes ship in slice 2.

### The resume contract

A session that resumes from a doc receives two things: the id, `doc:doc_…`,
and one prompt, the same in every client:

> Resume from doc:doc_…. Fetch it, answer each open thread waiting on an
> agent with comment_doc, then continue from its Next step. Save what
> changes with save_doc, passing the revision you fetched.

Herdr's mod, the console's Copy resume prompt, and the `doc` skill's closing
line all use that text. `fetch` gives the session the rest: the body, the
open threads with their quotes, and the refs. The `repo` and `branch` refs
tell Herdr where to start the session; without them it starts where it is
opened.

A doc's transcripts need no field. A transcript records every Valise id its
turns name in `transcript_mentions`, indexed on `ref`; `ITEM_ID` in
`app/concepts/transcript-view.ts` gains `doc:doc_…` beside to-do, memory and
subject ids. The `doc` skill's closing lines name the doc's id, so the
session that wrote a doc mentions it, and so does every session that fetched
or edited it. `fetch` metadata carries `transcripts`, the ten most recent
transcripts that mention the doc, `{ id, title, client, last_at }`, and the
console lists the same. Only sessions whose transcripts reach Valise, through
the CLI or the Mac app, are listed; for any other, the writer adds a
`transcript` ref.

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
owner also becomes a thread on its own sentence, so the owner answers it in
place. Refs carry the repo, the branch and the to-dos the work touched; the
transcript is found from the mention, not from a ref.
Asked to update a doc, the skill fetches it, answers its threads, and saves
with `patch` against the revision it fetched. It ends with the doc's console
URL and the resume prompt.

### Interaction contract

User jobs. (1) Read what an agent wrote and tell it what is wrong or
undecided, on a phone as easily as at a desk. (2) See which docs are waiting
on me and which on an agent. (3) Fix a sentence myself without asking an
agent. (4) Hand a doc to a new session.

Place. Docs is a top-level sidebar entry, after To-dos and Memories, at
`/docs`. A doc opens at `/docs/<doc id>`, a reading page like the source
reader at `/library/read/<source id>`, because a doc is read start to end
and a pane is too narrow for its comments.

Default populated view, the list. First, under "Waiting on you", every live
doc with a thread waiting on the owner, by its latest thread activity; this
group is read once per load and answers job 2 before any scrolling. Then,
under "All docs", every live doc, newest first by `created_at`, thirty per page with keyset paging as on Library, so a doc
does not move while the owner works down the list (P4). "Recently updated"
in the sort menu (`?sort=updated`) orders by `updated_at` instead, the
choice Activity's transcripts offer between Started and Last active. A row is the title
(the whole row opens the doc, P13), one meta line, "Revision 4 · Updated
11 Dec 2026 · valise", and a badge when threads are open: "2 waiting on you"
or "1 waiting on agent", both when both. Search, project and tag filters are
GET parameters (P3, P11). Archived docs are behind an Archived filter.

Default populated view, the doc. The title, editable in place (P6), and the
meta line. Project, tags and refs under it, each with the editor its shape
calls for (P7, P8); a `todo:` ref is the to-do's card. The body rendered as
markdown at reading width. At 1024 pixels and wider, the threads sit in a
column to the right of the body, each anchored one level with its quote
(amendment of 2026-12-13); below that width they follow the body under
"Comments". Either way they come in `fetch`'s order: whole-doc threads,
detached threads, then document order.

How a quote is marked. The server renders, for each anchored open thread, a
numbered marker at the end of its quote: a link to `#thread-<id>` with a
24-pixel hit area (P10) and `data-quote-skip`, so it never enters
`docText` or a quote the owner selects. A rehype plugin places it by mapping
the `anchorQuote` offset back to the text node it falls in, during server
rendering, so markers and their links work without scripting (P11). After
hydration the reader tints each quote with the CSS Custom Highlight API, as
the source reader does (`app/features/library/highlights.tsx`); that tint
adds no node. Without scripting, a quote carries its marker and no tint.

A thread is a card: the quote (muted, cut at two lines), its comments with
author and time, "+ Reply", Resolve, and "Show in text", a link to the
marker. A detached thread's card reads "No longer in the text · from
revision 3", and the revision links to it. Resolved threads are one line
under the open ones, "3 resolved", which opens them. Under the threads, the
history line (P14), "5 saved revisions · last 11 Dec 2026", then the doc's
transcripts, then "Resume in a session" with the resume prompt in mono and
Copy.

Primary action. Comment on a passage. Selecting text in the body shows a
Comment button: next to the selection at 1024 pixels and wider, and below
that in a bar fixed to the bottom of the visual viewport (`visualViewport`),
clear of the phone's selection menu and its keyboard. It opens the comment
modal (P15, `?comment=new`) with the quote and one field; Comment posts the
quote, its context and the revision the page shows. "+ Add comment" under
"Comments" opens the same modal without a quote, for the whole doc.

Secondary actions.

- Reply opens one field in place (P15).
- Resolve turns the card into one line, "Resolved by you · Reopen", where it
  was (P4, P5); Reopen is the same control (P12).
- Edit, a pen at the top of the body, puts a textarea in the body's box at
  the body's width and at least its rendered height (P6), at 16 pixels so a
  phone does not zoom. On a phone, Save and Cancel sit in a bar fixed to the
  bottom of the visual viewport, above the keyboard. Save posts the body and
  the revision it was opened on, nothing else (P2). The thread column stays;
  markers sit in the rendered body, so they return when the edit is saved or
  cancelled.
- The history line opens the history modal (P14, `?history=1`): revision,
  saved, by, note. Selecting a row opens that revision read-only at
  `/docs/<doc id>?revision=3`, with a line above the body, "Revision 3 of 5 ·
  Open the current text", and the current threads taken from revisions up
  to 3 marked against it, as `fetch` does with `#r-3`. That is where a
  detached thread is read in its place.
- Archive sits at the end of the page; Restore takes its place on an
  archived doc.

Failure states.

- An agent saved a newer revision while the owner edited: Save is refused,
  the textarea keeps the owner's text, and the alert line reads "Revision 5
  was saved while you edited. Your text is still here; copy it, then open
  revision 5 and edit again.", with a link that opens revision 5 in a new
  tab.
- The owner's edit took the quoted text of open threads out: the save
  succeeds and the alert line reads "This edit took the text of 2 comments
  out; they are listed under Detached."
- A revision was saved after the page loaded: a quoted comment posts the
  page's revision, which is no longer the head, so it is refused with "The
  text changed since you opened this page. Reload to comment on the current
  text." The comment is kept in the browser's session storage for this doc
  and is back in the modal after the reload; the selection is not. A quote that appears several times and whose 64 characters of
  context do not tell them apart: refused with "This passage appears more
  than once. Select a longer passage.", the modal kept.
- A selection over 2,000 characters: the Comment button reads "Select up to
  2,000 characters" and is disabled.
- An empty comment or reply: the button stays disabled; without scripting
  the post is refused with the field kept.
- An unknown doc id: 404. An archived doc opens with "Archived" under the
  title, Restore, and no Edit or comment controls.
- No docs: "No docs yet. Ask an agent to write one with the doc skill."
- Without scripting, selection does not work, so "+ Add comment" opens the
  modal with a quote field to paste into; every other control is a link or
  a form button.

Loading budget. The list is two D1 queries: the "Waiting on you" group over
the `(user_id, state, updated_at)` thread index, and thirty docs with their open-thread
counts from a grouped subquery on `(doc_id, state)`. A doc is one batch of
three statements (the doc, its open threads, their comments by
`(doc_id, created_at)`), the body rendered on the server, and `docText` and
`anchorQuote` over the body once for markers and anchored flags. The
transcripts line is one more query on `transcript_mentions_ref`, ten rows. Resolved
threads load when "n resolved" is opened. A 100,000-character body is the
worst case, and slice 3 records its server time. The history modal is one
query when opened; a revision view is one more.

Evidence boundary. Data integrity: the d1 suite (a revision and its
projection in one batch; a stale revision refused and nothing written; a
detail edit with no revision; every row of the thread state table; a reply
committed after a resolve reopening it, and a resolve after a reply
resolving it; archive unpublishing and restore republishing; a
duplicate create and a duplicate comment; tenant isolation on all four
tables; the brief's query against 200 threads over 40 docs). Retrieval: mcp
worker tests (`save_doc` create, revise by body and by patch, conflict,
details, archive and restore, `detached` in the result; `comment_doc` on a
quote, on the whole doc, reply, resolve with a comment, reopen, a
markdown-shaped quote found, a quote not found, an ambiguous quote and a
quote with a stale `revision` refused; `fetch` with and without `full`,
its resolved-thread paging, its `transcripts` from a transcript that
mentions the doc, and with `#r-n`; `search` with
`type: doc`; `get_brief`'s `docs` section and its hook line; `save_doc`
refused on a grant without `docs:write`). Anchoring: unit tests for
`anchorQuote` (unique, ambiguous, tie, the surviving-duplicate case, context
below 16 characters), and a Playwright test that renders a corpus of
markdown files, one with `todo:` mentions and raw HTML, in the reader and
asserts that `docText` equals `indexText` on each. Browser usability: a
Playwright spec on a doc of about 8,000 words with 30 threads, some detached
and some resolved, at 1280 and 390 pixels: select a passage and comment,
reply, resolve and reopen, edit the body so a thread detaches, the conflict
state, a marker followed to its thread and back, a revision opened from
the history, and the no-script comment path; screenshots of the list, the
doc and the comment modal at both widths. Production: the owner writes a
doc with the `doc` skill from a real session, comments on it from a phone,
and a new session resumes from it with the resume prompt.

Mocks of the list, the doc with its threads, and the comment modal, at 1280
and 390 pixels, go in `docs/design/evidence/2026-12-11-docs/` before the
console is built.

### Slices

Each slice is a child to-do of todo:tdo_cdbe109f-f630-4d1c-b9e3-8d47da42a2ae
and its own pull request:

1. This record.
2. todo:tdo_3d9662ad-cb8c-4a7c-b9a0-e160ea1b5fd9: tables, migration,
   `docText` and `anchorQuote`, `save_doc`, `comment_doc`, `fetch`,
   `search`, the brief section, the scopes and `WRITE_SCOPES`, the recovery
   policy, and the append-only rule in `AGENTS.md`.
3. todo:tdo_09b32685-01cd-4f17-9068-2811cadb5981: the console, mocks first,
   then the list and the reader with comments, the editor and the history.
4. todo:tdo_bae72568-3a1f-4ea7-9faa-f87cec3639a7: the `doc` skill and its
   plugin copy.

## Alternatives considered

- A doc as a memory. `save_memory` holds one durable claim and refuses a
  status snapshot by design (ADR-0025), and a doc is mostly a status
  snapshot: where the work stands now. Memories are also capped at 16,384
  characters and have no threads.
- A doc as a source of kind `document`. Sources have revisions, markdown
  notes and quote-anchored highlights, which is close. But a source is a
  saved outside reference, and a highlight carries a note rather than a
  thread, with no state, no reply and no revision. Bending highlights into
  threads would change what every bookmark's highlights mean.
- A doc as a to-do's body with its comments. A to-do is claimable work with
  a lease; its body has no revisions and its comments no anchors. A doc is
  read and discussed, not claimed, and one doc can serve several to-dos.
- A doc as a page. Ruled out by the owner: the page sandbox can carry no
  comment, and the console cannot reach into it.
- One `save_doc` tool that also comments. Rejected: changing the text and
  discussing it are two intents, and a model picks between two names better
  than between two argument patterns of one.
- Reusing `findQuote` unchanged. Rejected: it keeps the first occurrence on
  a tie and attaches to any surviving occurrence, so a thread would move to
  text it was not about.

## Consequences

- Two writers share one body. The revision check makes a lost body update
  impossible, at the price that the slower writer merges by hand: an agent
  by fetching again, the owner by copying the draft. Details are last write
  wins.
- Anchors survive any edit that leaves the quoted passage and the words
  around it alone. A reworded passage detaches its thread on purpose.
- A client that cached `fetch`'s id pattern or `search`'s type enum rejects
  `doc:` until it lists tools again (`docs/operations/mcp-catalog-refresh.md`).
- Search sees the first 16 KB of a doc's projection, so most of a long body
  is found through its title and open questions rather than its text.
- Docs are not in the portable library export (`/library/export`) or the
  Mac app's board. Backups carry them.

## Open questions

- **Deleting a doc for good.** Forced by: a doc the owner wants gone rather
  than archived, such as one holding something that should not have been
  written. Kept open by: archive covers every other case, and a delete would
  be the one exception to the append-only rule for `doc_revisions` and
  `doc_comments`, as `deleteSource` is for sources.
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
- **Searching all of a long doc.** Forced by: a search that misses a doc on
  words past its first 16 KB. Kept open by: docs written for resuming are
  short, and `fetch` reads the whole body.
- **Editing a to-do or memory beside a doc.** Forced by: the owner wanting
  to complete, block or retag a to-do from the doc it is named in, without
  the round trip through "Open in To-dos". Kept open by: the inspector
  answers the reading job, and the item's own pane is one link away.
  `TodoCard` would need its action, edit and close URLs passed in rather
  than built from `/todos`.
- **Making an earlier revision current.** Forced by: an agent edit the owner
  wants undone whole. Kept open by: `fetch` with `#r-n` reads any revision,
  and saving its text is one call.

## Owner decisions this record waits on

1. The body cap of 100,000 characters. Default: yes.
2. The Claude Code plugin carries a generated copy of the `doc` skill for
   `/valise:doc`. Default: yes.
3. A doc's title, project, tags and refs change without a revision or a
   revision check, so the history holds body versions only. Default: yes.
