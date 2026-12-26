# The to-do board

`/todos?view=board` lays one person's to-dos out as columns. A column is a
tag: a card sits in the column whose tag it carries, and moving it is one tag
edit. Dropping a card on Done completes the to-do through the coordinator.
Owner request and decisions of 2026-11-29,
`todo:tdo_fddbcbd3-e56d-485a-b551-172271db9363`; the approach is ported from
the MeOS board (dumkydewilde/tools PR #114), which Valise replaces
(`todo:tdo_22542b09-d13e-43f0-bf21-34c076c76101`).

This file is the research behind the board, the interaction contract
AGENTS.md requires before the screen is built, and the decisions the contract
rests on. Principle numbers are `docs/design/principles.md`'s.

## What the products do

Seven boards, read for what their own documentation states. Height, the
eighth asked for, shut down and its help pages no longer resolve. Where only a
community thread or a feature request says it, the line says so.

### Columns are a field, and the field is configurable

Every board surveyed derives its columns from one property of the item, and
moving a card writes that property.

- GitHub Projects: "you choose any single select or iteration field for your
  columns. If you drag an item to a new column, the value of that column is
  applied to the dragged item." Which values show as columns is a per-view
  choice
  ([customizing the board layout](https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/customizing-the-board-layout)).
- Linear groups a board by status by default, and by project, priority,
  cycle, label or label group on request. A column hides from its own menu,
  and "Show empty groups" off hides every empty one
  ([board layout](https://linear.app/docs/board-layout),
  [display options](https://linear.app/docs/display-options)).
- Notion groups a board by a select, multi-select or person property, keeps
  a column for pages with no value, and hides a group from its menu
  ([board view](https://www.notion.com/help/boards)).
- Todoist makes each section a column and puts tasks with no section in a
  "No Section" column
  ([board layout](https://todoist.com/help/articles/use-the-board-layout-in-todoist-AiAVsyEI)).

Two things follow for Valise. A tag is the field: Valise has no status
column a person can extend, and agents already read and write tags through
`edit_todo_tags`. And there is always a catch-all column for items with no
value, which Notion and Todoist name and Valise calls Backlog.

### Order within a column is manual, and sorting turns it off

Linear's boards order manually by default, and a drag "will update the
manual order for everyone in the workspace"; a board and a list of the same
view share one order ([display options](https://linear.app/docs/display-options)). GitHub
states the trade-off: "When a board is sorted, you cannot manually reorder
items within a column. You can continue to move items from column to column"
([customizing the board layout](https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/customizing-the-board-layout)).
A board's order is the one property on it that only a person sets, which is
P4 in its plainest form.

Long columns need a way to move a card to an end without dragging the length
of it. Linear binds Option-Shift-Up and Down to top and bottom of the column,
and a card moved to a new column from the keyboard or command menu goes to
its top ([board layout](https://linear.app/docs/board-layout)). Trello binds
`,` and `.` to the bottom of the adjacent list and `<` and `>` to its top
([shortcuts](https://trello.com/shortcuts)); moving a card up or down within
a list has no key, and that is an open request
([TRELLO-1566](https://jira.atlassian.com/browse/TRELLO-1566)).

### A card shows the title and a few chosen facts

Linear does not show descriptions on cards; "if an issue has many
properties, not all properties may have space", and Space over a card peeks
at the rest ([board layout](https://linear.app/docs/board-layout)). Its
display properties choose which facts a card shows, and it separates that
from filtering: display options "show all issues in the list but hide or
show data on the issue item or board card"
([display options](https://linear.app/docs/display-options)). Notion offers
small, medium and large cards and an optional preview
([board view](https://www.notion.com/help/boards)); GitHub and Plane let the
view pick fields
([GitHub](https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/customizing-the-board-layout),
[Plane display options](https://docs.plane.so/core-concepts/issues/display-options)).

The common shape is a title that wraps, then a short row of facts. The body
belongs to the detail, which every product opens beside or over the board.

Todoist's board card leads with the completion circle, then the title, then
one muted line of small icons with counts, sub-tasks as `0/5` and comments as
a bubble, hung under the title rather than under the circle
([board layout](https://todoist.com/help/articles/use-the-board-layout-in-todoist-AiAVsyEI)).
Clicking the circle again uncompletes the task
([introduction to tasks](https://www.todoist.com/help/articles/introduction-to-tasks-080OAXric)).
Trello's front of card is badges: an icon and a count for comments,
attachments and checklist items, and an icon alone for a description, in one
row under the title, with a check circle to mark it complete
([mark a card as complete](https://support.atlassian.com/trello/docs/mark-a-card-as-complete/)).
The owner pointed at both on 2026-12-03
(`todo:tdo_16f05c47-ae97-4363-bcf0-d81f05116d44`), for a condensed card that
still says what is behind it.

A badge earns its place only where it differs between cards. Production's
178 open to-dos on 2026-12-03: 166 have a body and 151 have refs, so a
description icon or a refs count would sit on nearly every card; 55 have
updates or comments (at most 15 updates on one) and 5 have files. The card
shows the last two and leaves the first two to the pane.

### Moving: drag, keyboard, and a menu

Dragging is the primary move everywhere and the only one that is not enough.
WCAG 2.2 SC 2.5.7 Dragging Movements (AA) requires that "all functionality
that uses a dragging movement for operation can be achieved by a single
pointer without dragging", names a kanban widget as its example, and says
keyboard access and single-pointer access "are evaluated independently"
([understanding 2.5.7](https://www.w3.org/WAI/WCAG22/Understanding/dragging-movements)).
Technique G219 meets it with a drop-down "Move selected items to" listing
the other lanes
([G219](https://www.w3.org/WAI/WCAG22/Techniques/general/G219)).

Atlassian's drag-and-drop guidelines make that menu the drag handle itself:
a draggable item gets one button that opens "an inline menu with movement
outcomes", an item never has both a "More" button and a handle menu, focus
stays on the trigger after a menu move, and a live region says what happened,
"Task "Clean dishes" moved to list "Doing" from "Todo""
([accessibility guidelines](https://atlassian.design/components/pragmatic-drag-and-drop/accessibility-guidelines/)).
GitHub's accessibility team calls drag-and-drop a "high-risk pattern": screen
reader users could not move items with arrow keys because the reader kept
them for navigation, and voice control could not move an item from the top of
a scrolling list to the bottom. Their answer was a move dialog with an action
and a position
([accessible sortable list](https://github.blog/engineering/user-experience/exploring-the-challenges-in-creating-an-accessible-sortable-list-drag-and-drop/)).

dnd-kit, which the Kibo UI kanban is built on, ships a keyboard sensor
(Space or Enter to pick up, arrows to move, Escape to cancel) and an
off-screen live region for announcements
([accessibility guide](https://docs.dndkit.com/guides/accessibility)). That
is the keyboard drag. It does not replace the menu, for the reasons GitHub
found.

### Mobile

A board of six columns does not fit a phone. Trello's app shows one list at
a time and its users ask for a way to jump across lists rather than swipe
through each one: on Android "the only way to access the columns on the far
right is by swiping left through each column one at a time"
([TRELLO-1063](https://jira.atlassian.com/browse/TRELLO-1063)). Where a
touch screen cannot drag, Trello's stated workaround is to "open the card and
select "Move" to move the card to another list"
([TRELLO-71](https://jira.atlassian.com/browse/TRELLO-71)). A long press before a touch drag keeps scrolling usable; MeOS uses
250 ms.

### Empty and overloaded columns

Work-in-progress limits are advisory in every product that has them. GitHub:
"Setting a limit does not restrict anyone from adding cards that would exceed
the column's limit", the count turns highlighted past it, and limits are per
view
([customizing the board layout](https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/customizing-the-board-layout)).
Jira's column constraints "trigger a visual indicator when a maximum or
minimum number of issues appear in a column", a change of colour
([configuring columns](https://confluence.atlassian.com/jirasoftwareserver/configuring-columns-938845277.html)).
The case for limits is Little's law applied to a team's flow. The one quantitative
study, of 8,000 work items over four years, opens by noting "no published
studies from real cases" that indicate what a limit should be, and found
that lower WIP went with shorter lead times and with lower productivity, so
no optimum could be named
([Sjøberg, ESEM 2018](https://doi.org/10.1145/3239235.3239238)).
For one person's board, a count in each header carries the signal without a
rule.

MeOS's columns scroll on their own inside a board of fixed height, so a card
can be dragged to a column whose end is not on screen.
Trello collapses a list to its name and count, per person, with `\`
([collapse or expand a list](https://support.atlassian.com/trello/docs/collapse-or-expand-a-list/)).
Linear hides empty columns behind a toggle
([display options](https://linear.app/docs/display-options)).

### Done ageing

A Done column that keeps everything becomes the longest column on the board.
Jira's kanban boards hide completed issues after one, two or four weeks
([JRACLOUD-86435](https://jira.atlassian.com/browse/JRACLOUD-86435) asks for
other spans); team-managed boards age them off after 14 days, and a support
article warns that the company-managed setting reads the issue's updated
date, so an edit brings an old issue back
([done issues still showing](https://support.atlassian.com/jira/kb/jira-board-showing-done-issues-whenhide-completed-issues-older-than-is-enabled)).
Linear auto-archives closed issues after a period a team sets, six months by
default ([archive issues](https://linear.app/docs/archive-issues)). MeOS shows
14 days. The window has to read the completion time, never the last edit.

### Filters, swimlanes and view state

Every product filters a board the way it filters a list, and GitHub adds a
slice panel that narrows by one field's values
([customizing the board layout](https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/customizing-the-board-layout)).
Swimlanes are a second grouping laid out as rows: Jira by query, story,
assignee, epic or project
([configure swimlanes](https://support.atlassian.com/jira-software-cloud/docs/configure-swimlanes)),
Linear and Plane as sub-grouping
([display options](https://linear.app/docs/display-options),
[Plane](https://docs.plane.so/core-concepts/issues/display-options)), GitHub
as "Group by". All of them pitch it at team overviews, splitting work by
person or stream.

Linear saves display options per person, with "Set as default" to share them
([display options](https://linear.app/docs/display-options)); GitHub saves
them per view. Neither documents the view as its URL. Valise's rule is P3:
anything a person could send or return to after a reload is in the URL.

## What the board takes from this

1. Columns are tags. Each column names one tag; a card carries at most one of
   the board's tags; moving it removes the others and adds the new one. One
   column has no tag and catches everything else (Backlog).
2. Order within a column is manual and persisted, one order per person that
   every filtered board shows a slice of, as Linear's is. No sort control.
3. Drag, keyboard drag and a Move menu do the same three things: move to a
   column, move to the top, move to the bottom. The menu is the card's single
   action trigger and works without scripts.
4. A card is the completion circle, the title and one wrapped row of facts:
   project, claim, sub-task progress, updates and files as an icon and a
   count, then up to three tags; a blocked card adds one line saying on
   what. The body is in the pane.
5. No WIP limits, no swimlanes. Counts in headers, columns that scroll on
   their own, and an add control at the foot of each column.
6. Done shows 14 days by completion time, newest first; older ones are a link
   to the list with done rows shown.
7. The view is the URL: `view`, `project`, `tag`, `q`, `open`.

## Interaction contract

| | |
|---|---|
| User job | Decide what to work on next across a project's open to-dos, and say so where agents can read it: put a to-do in Today, This week or Sometime, order it within that column, and finish it. |
| Default populated view | `/todos?view=board`, every project, six columns left to right: Backlog (no column tag), Today (`column:today`), This week (`column:week`), Sometime (`column:sometime`), In progress (`column:in-progress`), Done. Each header shows its name and count. A column is at least 15rem wide, so a title fits two lines, and at most 22rem, so a card stays a line short enough to scan. The board page is the one console page without the 72rem content cap (`ApplicationShell measure="full"`), so the columns share the window's width: at 1280 five columns show, Done is cut at the edge, and the board (never the page) scrolls sideways about 220px to reach it; from about 1500px wide all six fit; past about 2130px every column is 22rem and the room left over stays empty on the right. An open pane takes its width from the board, whose columns shrink back toward 15rem and scroll. A drag held near the edge scrolls the board, so Done is a drop target without scrolling first. Cards in manual order; never-moved cards oldest first, so a new capture lands at the bottom. A card shows a completion circle, its title (two lines, then an ellipsis with the full title in its tooltip), "Blocked on …" on one line when blocked, then one wrapped row hung from the title's left edge: its project when the board spans projects, the claim holder, sub-task progress (`1/3`), updates and comments together as a bubble and a count, files as a paperclip and a count, and up to three tags other than its column's, then "+n". A count that is zero draws nothing, so a bare card is its title and tags. At 390px the board is one column wide with the next one peeking, a row of column names with counts above it to jump between them. |
| Primary action | Move a card: drag it to a column and position, or open its Move menu and pick the top or bottom of its column or another column. The circle is the shortest move to Done: it completes an open card into Done's top, and on a done card it reopens it in the first open column its tags name, else Backlog. A move to a tagged column is one tag edit plus an order write; a move to Done completes the to-do through the coordinator (ADR-0002) and keeps its tags. Nothing else on the board moves (P4); the card stays in the column the person put it in until they move it. |
| Disclosed secondary details | A click on a card opens the existing detail pane (`?open=`, P3, P13), with the board beside it on desktop and the bottom sheet below 48rem. "Edit columns" opens a modal (`?edit=board.columns`, P15): rename, choose each column's tag, add, remove, reorder, choose the Today column, and whether the change is for this project or every board. Each column's foot has "+ New to-do", which files a to-do with that column's tag and the board's project (P8). |
| Failure states | A refused or failed move puts the card back where it was and says why above the board, naming the card (`role="alert"`). Escape mid-drag writes nothing. A move whose tag edit lands and whose order write fails reloads the board rather than guessing. A to-do completed or deleted elsewhere shows on the next load. Done cards do not drag; their Move menu offers each column as "Reopen in …", which reopens through the coordinator and tags the column. A canceled to-do has no card: Done's foot counts them ("2 canceled") beside the older done ones and links to the list with both shown. A failed to-do keeps its card in the column its tags give it, with the alert's strap and "Failed" under its title; it does not drag, has no circle and no Move menu, and its pane offers Reopen and Cancel. A card in a state the board does not know sits in the column its tags give it, its state named on the card, and does not drag. A card that carries two of the board's tags sits in the first column, left to right, that matches. A board config the server cannot read falls back to the defaults and says so. Over 500 cards in scope, the board shows the first 500 by order and names how many it left out, with a link to the list. |
| Loading budget | The loader adds two reads to the list's: the person's board config (one row by primary key, with a fallback to the default) and the cards in scope with their order (open to-dos plus done within 14 days, one indexed query capped at 500, joined to the order table, one aggregate over the same filters for the totals left off, with three counts per card read through the `todo_id`-led indexes on `todo_updates`, `todo_comments` and `todo_attachments`). Updates, files and relations load for the open card only, so opening a card runs the loader once; ranks do not change on a read, so nothing on the board moves for it. Under 300 ms server time at 500 cards. A move is one fetcher post; the card paints in its new place on the drop's frame (P11). No spinner on the board; a pending move dims the card until it lands. |
| Evidence boundary | `test/ui/todo-board.spec.ts` at 1280, 1920, 2560 and 390: default view with 150 cards across projects and realistic titles, tags, updates, comments and files, drag between columns and within one, keyboard drag, Move menu with scripting off, reload keeps order, Escape mid-drag writes nothing, drop on Done completes, done cards locked, the circle completing and reopening with scripting on and off, footer counts checked against the database, column config edits, URL round trips. `test/d1/` covers the order arithmetic and the config fallback on a real D1. Not proven by tests: touch drag on a real phone (Playwright emulates touch, not a hand), screen reader speech (the test reads the live region's text, not what a reader says), and agents editing tags while the board is open, which shows on the next load. |

Principles the board holds: P3 (the view is its URL), P4 (manual order, a
move moves only the card moved, no scroll reset), P5 (a completed card goes
to Done, a named column on the same screen, and its circle, the pane's
circle or "Reopen in …" brings it back), P8 (an empty column's foot is the control that fills
it), P10 (the Move button is 24px and visible without hover), P11 (every
move is a form post first and a fetcher after hydration), P12 (reopening is
the same Move menu or circle that completed it), P13 (the card is the link to its
pane), P15 (column config is a modal).

## Decisions

### A column maps to a tag the person chooses

A column is `{name, tag}`; one column has no tag and is the catch-all. The
defaults use MeOS's `column:` vocabulary so to-dos MeOS placed land in the
same columns. A person may point a column at any tag, such as `priority:1`,
and a move then removes that tag when the card leaves. A move removes every
tag the board maps and any stray `column:` tag, and adds the target's.

### Done is a state, and its column also catches `column:done`

Done shows to-dos completed within 14 days, by `completed_at`, newest first,
whatever their tags; its order is completion order, not manual. A drop there
completes the to-do through the coordinator and leaves its tags alone, so
reopening it from the pane sends it back to the column it came from. Open
to-dos that MeOS tagged `column:done` also show in Done, read as open, so
nothing MeOS placed disappears; moving one out is an ordinary tag move.

### Canceled leaves the board, failed stays

Owner decision of 2026-12-26, `todo:tdo_576e0636-ad1d-47f4-880c-de2db74e691c`.
A canceled to-do sat in Backlog with a "canceled" label, so a column of work
to choose from held work nobody will do. It leaves as a done one does (P5):
the foot of Done names the count and links to it. There is no 14-day window,
because a cancellation is not a result worth a card. A failed to-do still
needs a person to retry or cancel it, so it keeps its card and takes the
blocked card's red. A board without a Done column shows neither done nor
canceled ones, and no count.

The list applies the same rule: "Show done and canceled (n)" hides both by
default, and a failed row stays, with its pill and "Failed. Reopen it to
retry, or cancel it."

### One order per person, as a rank

`todo_board_order(user_id, todo_id, rank REAL)`. A card's effective rank is
its stored rank or, never moved, its `created_at`. A move sets the moved
card's rank to the midpoint of its new neighbours' effective ranks, so a
filtered board (one project, one tag) and the all-projects board show slices
of the same order and a move on one is right on the other. When neighbours
are too close to split, the server re-ranks the cards the client sent as the
column, in that order. The table is keyed by person, not project, because a
to-do has one project and one order; a project-keyed order would contradict
itself on the all-projects board.

### Board config per person, optionally per project

`todo_boards(user_id, project, columns_json, updated_at)`, `project` `''`
for the person's default. A board for a project reads that project's row,
then the default, then the built-in six. The column marked `today` is the
column `list_ready` and `get_brief` list first
(`todo:tdo_022b471e-6dd8-4f76-afa2-0b564aa2f9fc`, ADR-0003 amendment of
2026-11-29): `readTodayTag` reads the named project's board, else the
default, and `todayFirstSql` in `app/concepts/board.ts` orders that column's
to-dos first, in board order.

### No swimlanes, no WIP limits, no sort

Swimlanes exist for team boards split by person or stream; a person's board
has one person, and rows of six columns do not survive 390px. The project
filter is the slice that matters. WIP limits are advisory everywhere and
unsupported by evidence at this scale; the header count carries the signal.
A sort would switch manual order off (GitHub), which is the property the
board exists for.

## Built

Owner decisions of 2026-11-29 as built,
`todo:tdo_fddbcbd3-e56d-485a-b551-172271db9363`.

- `app/concepts/board.ts`: columns, `columnIndexOf`, `moveTags`, ranks, and
  `readTodayTag(db, userId)`, which the "today first" to-do reads.
- `app/console/board.server.ts`: the loader's read and the three intents,
  `board-move` (drag and hydrated menu, the column by its tag),
  `board-move-menu` (no-script menu, the column by its index) and
  `board-columns` (the editor).
- `app/features/todos/board.tsx` and `board-columns.tsx`: the board and the
  editor. `app/components/ui/kanban.tsx` is Kibo UI's kanban from the shadcn
  CLI, with the changes its header lists.
- Tables `todo_boards` and `todo_board_order`, both in `TABLES` in
  `scripts/recovery-policy.mjs`.

The Move menu is an HTML popover opened by the card's button: it sits in the
top layer, so a column's scroll box never clips it, it opens and posts with
scripting off, and Escape or a click outside closes it. Where the browser
supports anchor positioning it hangs under the button; elsewhere it is
centred. The keyboard drag starts with Space on the card's title, the card's
handle; Enter on the title still opens the card.

Evidence: `test/ui/todo-board.spec.ts` (1280 and 390, 150 open and 24 done
seeded by `test/ui/fixtures/board.mjs`), `test/d1/board.worker.test.ts`, and
the walkthrough in `docs/design/evidence/2026-11-29-board/`.

The condensed card, owner request of 2026-12-03
(`todo:tdo_16f05c47-ae97-4363-bcf0-d81f05116d44`): `BoardCardBody` and
`CheckCircle` in `app/features/todos/board.tsx`, the `updates` and `files`
counts `listBoardTodos` reads, and the `updates` icon (lucide's
`MessageSquare`) in `app/components/icon.tsx`. The circle posts the Move
menu's own `board-move-menu` intent, so it needs nothing new on the server
and works with scripting off. Tags keep V3's saddle chip at the compact
size (V8) and flow in the footer row beside the icons. Walkthrough with the
fixture's seeded threads, light and dark at 1280 and light at 390:
`docs/design/evidence/2026-12-03-board-cards/`.

## Open questions

- Should `/todos` remember the last view and project, as MeOS remembered the
  last board? Forced when people say they land on the list and switch every
  time. Open because the URL already does it for a bookmark, and a cookie is
  state a link cannot carry.
- Swimlanes by project on the all-projects board. Forced if the all-projects
  board is the one people use. Open because the filter answers it for now.
- Collapsing a column, as Trello does. Forced when people scroll sideways to
  reach a column they use daily. Open because six columns overflow 1080px by
  about one column.
