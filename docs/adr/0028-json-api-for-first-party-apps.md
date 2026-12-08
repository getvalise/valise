# 0028. A JSON API for first-party apps, starting with the Mac app's board window

Date: 2026-12-06
Status: accepted

## Context

The owner decided on 2026-12-04 (todo:tdo_ac1ea34b-8088-4d88-ad74-8073729a8f27)
that the Mac app (ADR-0027) gets a full window, "very similar to the Valise
web app": the to-dos board first, bookmarks after. The menu bar stays the
transcript engine's status. The window reads and writes through a JSON API
for first-party apps, authenticated by the app's own OAuth grant, and not
through new MCP tools, which every agent would see and pay for on every turn
(ADR-0003).

What the server has today:

- The board is console-only. A column is a tag (`column:today`,
  `column:week`, `column:sometime`, `column:in-progress`, or none for
  Backlog); Done is a state. Order is `todo_board_order.rank`, and the
  column config is `todo_boards.columns_json` (`docs/design/board.md`).
  `readBoard` and `moveOnBoard` in `app/console/board.server.ts` serve the
  console, and the board store is attached only in `requireBrowserStore`
  (`app/store/tenant.server.ts`). No MCP tool exposes ranks or columns.
- Two kinds of bearer route exist. Routes behind the OAuth provider
  (`apiRoute` in `workers/oauth.ts`: `/mcp`, `/mcp/transcripts`,
  `/mcp/hooks/*`, `/mcp/otlp/*`) take OAuth grants and console-minted
  tokens, check a scope with `mcpPrincipal`, bind data with
  `mcpTenantStore`, and record each call with `observeCall`. The provider
  matches those routes by prefix and validates every token against the one
  `/mcp` resource. `/capture`, `/config/*` and `/library/*` take
  console-minted tokens only.
- `supportedRedirectUri` in `workers/oauth.ts` accepts loopback http with a
  port, chromiumapp.org, claude.ai and chatgpt.com. The OAuth library also
  refuses private-use schemes unless `allowPrivateUseRedirectUris` is set,
  and Valise does not set it. `ASWebAuthenticationSession`, which ADR-0027
  chose so the sign-in reuses Safari's passkey session, returns to the app
  through a URL scheme. Its https callback needs an associated domain, which
  an ad-hoc signed app cannot carry.
- The engine signs in with `valise login`: a loopback listener on
  `127.0.0.1`, PKCE, and the consent page in the default browser
  (`clients/valise-cli/auth.mjs`).
- The app is a menu-bar agent: `LSUIElement` is true in
  `clients/valise-mac/Bundle/Info.plist`, so it has no Dock icon and no
  windows. The menu's Open Valise opens the console in the browser.
- The owner is the only person using Valise. The window is designed for
  someone who installed the app on a fresh Mac.

## Decision

### Routes under `/mcp/app/`, behind the OAuth provider

The API lives under `/mcp/app/`, beside `/mcp/transcripts`. It goes into
`apiRoute` and `isOAuthProviderPath`, so the provider validates the bearer
against the same resource, and each handler checks its scope with
`mcpPrincipal` and records its call with `observeCall` (ADR-0006) as method
`app/<route>`, so the logs tab shows the Mac app. It is JSON over HTTP,
versioned by path only when a breaking change forces it; the app and the
server ship from one repository.

It is for first-party apps, so it carries what a screen needs, and nothing
in it is a tool description an agent reads. It reuses the console's
concept functions and does not reimplement them: a route that changes a
to-do's state goes through the coordinator (ADR-0002), and a write that
changes searchable content pairs with its projection statement (ADR-0001),
exactly as the console's intent does.

| Route | Scope | Does |
|---|---|---|
| `GET /mcp/app/board?project=&tag=&q=` | `todos:read` | The board for the console's filters (`readBoard`): columns, and cards in scope in board order, each with `column` (its index in `columns`, by `columnIndexOf`), `rank`, `updates` and `files` counts and `tasks` (`taskProgress`); `left` and `olderDone`; and `projects` for the project picker. |
| `POST /mcp/app/board/move` | `todos:write` | Move a card: `{id, column, project?, position?, before?, after?, order?}`, where `column` is a tag, `""` for Backlog or `done`; `position` is `top`, `bottom` or `between`; `before` is the card above and `after` the card below, as shown; and `order` is the target column's card ids after the move, which the server re-ranks from when neighbours are too close to split (`moveOnBoard`). `project` picks that project's columns. |
| `POST /mcp/app/todos` | `todos:write` | File a to-do: `{title, project?, column?}`, the column's tag added as the console's quick-add does (`withColumnTag`, `parseQuickAdd`). Answers 201 `{id, title}`. |
| `GET /mcp/app/todos/{id}` | `todos:read` | One to-do for the inspector: the to-do, `tasks`, `files`, `updates` (updates and comments), `relations`, `mentions` (the title and state of each owned `todo:tdo_…` its body, pointers and thread name), and authors as the console names them: `openedBy`, `holder`, and a `byline` on each update. |
| `POST /mcp/app/todos/{id}/state` | `todos:write` | Complete or reopen, `{state: "done" \| "pending"}`, through the coordinator. |

Errors are `{error, message}` with the HTTP status: 401 for a bearer the
provider refuses, 403 `insufficient_scope`, 404 for a to-do the caller does
not own, 409 for a move the coordinator refuses, with `message` saying why
in a sentence the window can show.

Column config stays in the console for now; the window shows the person's
columns and links to Edit columns there. Bookmarks add routes over sources
in a later slice, with `sources:read` and `sources:write`.

### One consent issues both grants: the engine's and the app's

The app is a public client named "Valise for Mac", with its own grant, as
ADR-0027 requires: its refresh token in the Keychain, refreshed in one place
in the process, never touching the engine's. Scopes: `search:read
todos:read todos:write sources:read sources:write assets:read`.

The person approves both grants once. The menu's Sign in… runs the engine's
sign-in with the app as its companion:

1. The app makes a PKCE verifier and runs `valise login --write --companion-name
   "Valise for Mac" --companion-scope "<scopes>" --companion-challenge
   <S256 of the verifier>`.
2. The engine registers its own client and the app's on one loopback
   redirect, `http://127.0.0.1:<free port>/callback`, and opens one
   `/authorize` in the default browser: its own request, plus
   `companion_client_id`, `companion_scope` and `companion_code_challenge`.
3. The consent page (`app/lib/auth.server.ts`) parses the companion as a
   request of its own with `parseAuthRequest`, so its client, redirect and
   PKCE meet the same checks, and opens a consent transaction for each. It
   shows both programs, each with its own scope list, and one Allow.
4. On Allow the server approves both transactions, refuses a pair that does
   not share a redirect and `state`, completes both authorizations, writes
   an `oauth_grant` auth event for each, and redirects with `code` and
   `companion_code`.
5. The engine exchanges its own code and writes `cli.json`, as `valise
   login` always has. It prints the companion's `{client_id, code,
   redirect_uri, resource, origin}` on stdout.
6. The app exchanges that code with its own verifier, so the engine never
   sees the app's tokens, and keeps the refresh token in the Keychain.

Only a loopback redirect may carry a companion, and the companion's client
must have registered a loopback redirect too; the provider matches loopback
without the port (RFC 8252, section 7.3). Claude, ChatGPT and the Chrome
extension authorize exactly as before. A companion code that nobody
exchanges expires with its grant after 600 seconds.

This amends ADR-0027, which chose `ASWebAuthenticationSession` and accepted
a second consent page. A Safari sheet would have asked anyone whose default
browser is not Safari for a passkey in a second browser, and returns
through a private-use scheme, which would mean setting
`allowPrivateUseRedirectUris` for every client: the library calls
`clientRegistrationCallback`, and so `validateMcpClientRegistration`, only
on `/register`, so a client-ID metadata document client never meets
Valise's allowlist (`@cloudflare/workers-oauth-provider` 1.2.3, read on
2026-12-06). The window never asks to sign in unless the app's grant is
refused later; then Sign In… runs the same two-program sign-in.

### The app gains a Dock icon while its window is open

The app stays a menu-bar agent (`LSUIElement`). Opening the window switches
it to a regular app with `NSApp.setActivationPolicy(.regular)`, so the
window has a Dock icon, ⌘-Tab and a menu bar of its own; closing the last
window switches it back to `.accessory`. The menu's Open Valise opens the
window; Open in Browser opens the console.

### Interaction contract: the board window

| | |
|---|---|
| User job | Decide what to work on next and say so where agents can read it, from the Mac without a browser tab: put a to-do in Today, This week or Sometime, order it, open it, and finish it. The same job as the console's board (`docs/design/board.md`). |
| Default populated view | A window titled Valise, opened from the menu's Open Valise, every project by default. A toolbar holds a project picker and a search field. Below it, the person's columns left to right, as the console draws them: name and count in each header, cards in manual order, Done showing 14 days, newest first. A card shows a completion circle, its title on up to two lines, "Blocked on …" when blocked, then one row: project when the board spans projects, claim holder, sub-task progress, an updates-and-comments count, a files count, up to three tags other than its column's. Counts that are zero draw nothing. System fonts, controls and SF Symbols (ADR-0027, "Look"); colour only where it carries meaning, such as a blocked card. |
| Primary action | Move a card: drag it to a column and position. The circle completes an open card into Done's top, and on a done card reopens it in the first open column its tags name. A move paints at once and writes in the background; nothing else on the board moves (principle P4 in `docs/design/principles.md`). |
| Disclosed secondary details | A click on a card opens the inspector on the right; its contract follows this one. A click on the board's background, between columns or below a column's cards, closes it. The arrow keys move the selection while no text field has the keyboard: up and down within a column, left and right to the nearest column with cards; the inspector follows, and a selection out of sight scrolls into view. Return edits the selected card's title; Escape closes the inspector. Each column's foot has New To-do, which files a to-do with that column's tag and the board's project. ⌘R reloads. Edit Columns… opens the console's editor in the browser. |
| Failure states | Not signed in, or the app's grant refused: the window shows one line and Sign In… instead of the board. Valise unreachable: the last board stays, dimmed, with "Couldn't reach Valise" and Retry above it. A refused move puts the card back and names the card and the reason above the board. A to-do changed or deleted elsewhere shows on the next load. A board over 500 cards shows the first 500 and says how many it left out, with a link to the console's list. |
| Loading budget | The window opens on the last board it drew, kept in memory for the session, and loads the current one in under a second at 500 cards (the board read is under 300 ms server time). It reloads when the window becomes key and every 60 s while it is visible. No spinner; a pending move dims its card until it lands. |
| Evidence boundary | Worker tests in `test/mcp/` for every route: scope refusals, the coordinator path for Done and reopen, a move's tag and rank on a real D1, and an `mcp_calls` row per call. Swift tests decoding the routes' fixtures into the board model and mapping each failure to its line. A walkthrough on the owner's Mac at realistic volume, 150 cards across projects, with screenshots of the default view, a drag, the inspector and each failure state. Not proven by tests: the drag itself (no test drives AppKit drag and drop) and VoiceOver speech. |

### Interaction contract: the inspector

| | |
|---|---|
| User job | Read a to-do whole without leaving the board: what done looks like, where the work is, what it waits on and what agents last said about it. The same reading as the console's to-do pane (`app/features/todos/detail.tsx`); its edits have their own contract below. |
| Default populated view | A pane 680 pt wide on the right of the board, opened by a click on a card. A header row holds the state as a badge, Open in Browser and Close. Below it, top to bottom, in the console pane's order: the title; a status line with project, claim holder and sub-task progress; tags as chips; the body as Markdown (headings, lists, task boxes, quotes, code blocks, tables, links); the pointers ("Where the work is"), each with its kind; files; parent, sub-tasks, depends on and blocks, each to-do with its state; a facts list (project, opened by, claim holder, created, updated, id); then updates and comments, newest first, each headed by its author and what they did ("claimed it", "commented") and its body as Markdown. A `todo:tdo_…` in any body shows the to-do's title, struck through when done. |
| Primary action | Follow what the to-do names: a mentioned or related to-do opens in the same pane, and a link, a URL pointer or an `owner/name` repo pointer opens in the browser. Open in Browser opens the console's pane, for what the window does not edit: files, relations and sub-tasks. |
| Disclosed secondary details | All text is selectable, the id included. Pointers of a kind the window does not know show their kind and value as text. |
| Failure states | A mention the server did not title (another person's id, a deleted to-do, past the first 100) stays the plain id, never a link that opens nothing. A to-do deleted while open shows "That to-do no longer exists." A body that is not valid Markdown shows as text. |
| Loading budget | One `GET /mcp/app/todos/{id}` per open; the pane keeps the previous to-do on screen until the next one lands, without a spinner. |
| Evidence boundary | A Worker test that `mentions` titles an owned mention and leaves an unknown one out. Swift tests that the Markdown blocks keep headings, list depth, numbers, task boxes, code and tables, and that mentions become links only when titled and never inside code. Swift tests decoding a captured response with pointers, a file, mentions and bylines. Screenshots of the pane against a local Worker with a body using each block, every pointer kind, relations and a thread, where "Opened by" read Valise for Mac. Not proven by tests: following a mention or link by clicking it (a synthetic click does not reach an inactive window, so it is the owner's first check), the registered-name lookup (only the walkthrough shows it), and VoiceOver reading order. |

### Interaction contract: editing in the window

| | |
|---|---|
| User job | Change a to-do while reading it, without the browser: rename it, say it is blocked and on what, finish or cancel it, tag it, move it to a project, rewrite or tick its description, point at where the work is, and answer an agent in the thread. The console pane's edits (`docs/design/principles.md`, P1 to P15), in native controls. |
| Default populated view | The inspector as above, every value drawn where it can be changed. The state badge is a menu. The title is text until clicked. The project in the status line is a menu. Each tag chip has an ×, followed by Add Tag. The description has Edit above it, or reads "Add a description" when empty, and its task boxes tick on a click. Each pointer has an ×, followed by Add Pointer…. A comment box heads the thread. |
| Primary action | Edit in place (P1, P6), one field per write (P2). A click on the title, or Return on the board, turns it into a field in the same box: Return or leaving it saves, Escape puts it back, and `#tag` and `project:` in it work as in the composer. The state menu offers Pending, Blocked…, Done and Canceled (P7); Blocked… opens a reason field under the title, sent as the note. |
| Disclosed secondary details | Tags are a set (P7): an × removes one, Add Tag types one or more in place with the to-dos' own tags offered under it, most used first (P9), sent as adds and removals, never the whole set, so an agent's concurrent tag edit survives. The project menu lists the to-dos' own projects, None, and New Project… typed in place. The description's Edit opens the Markdown source in place; ⌘↩, Save or leaving it saves, Cancel drops the draft, and a draft survives the 60 s reload and is saved when another to-do opens. Add Pointer… takes a kind and a value, two fields, so it is a sheet (P15); Automatic leaves the kind to the server. The comment box shows Comment once it has the keyboard or holds text; ⌘↩ posts. |
| Failure states | Each edit paints at once and is replaced by the server's answer (`POST /mcp/app/todos/{id}/<action>` answers with the to-do). A refusal puts the last answer back and names the edit and the reason above the board ("Couldn't set it to done: …"). A task box whose line moved is refused with 409; the to-do reloads and the line says so. Task boxes take no click when the window's Markdown and the server count different boxes, so a click never ticks the wrong line. A reason-less Blocked sends the server's default note. |
| Loading budget | One write per commit, whose answer is the to-do; then one board reload, which reads the open to-do again, so the card shows the change. The vocabulary is read once when the window opens. |
| Evidence boundary | Worker tests in `test/mcp/app-api.worker.test.ts` for each write route: the title grammar, tag adds and removals that keep other tags, each state, comments, a checkbox by source line past a fenced example, a stale checkbox (409), the vocabulary, and 403 without `todos:write`. Swift tests that each API call sends the method, path and body the route takes; that task boxes map to the server's lines only when the counts match; that tag suggestions prefer prefixes and skip what the to-do has; and that each arrow key selects the card the contract names. A scripted run of the app against a local Worker, calling the model's actions one by one, read back the title, tags, state and reason, project, ticked box, comment, inferred pointer kind and body. Key events sent to the window in the same run moved the selection down and across, opened the title field with the keyboard in it on Return, kept the right arrow inside that field, saved the typed title on Return, gave the keyboard back to the board, and closed the inspector on Escape. Not proven: clicks. A synthetic click drives a card's drag source but no SwiftUI tap gesture, so a click on the background, the title, a chip's × or a task box is the owner's first check, as is VoiceOver. |

## Consequences

- A second client of the board's server functions. A change to
  `readBoard`'s shape is a change to a JSON contract the app decodes; the
  route's tests pin it.
- The authorize endpoint takes three companion parameters on loopback
  requests. The consent page and its tests cover one program and two.
- One sign-in leaves one browser tab saying both programs are signed in.
- The Mac app holds a refresh token in the Keychain beside the engine's in
  `cli.json`, and Connections shows two rows per Mac. Revoking one leaves
  the other working.
- The window duplicates the console's board in SwiftUI. The console stays
  the reference; the window copies its contract, not its code.

## Amendments

- 2026-12-06, the window is a window the app owns. An `NSWindow` with a
  SwiftUI view, not a SwiftUI `Window` scene, so it never opens by itself at
  launch, the window's controller switches the activation policy, and
  opening the app again from Finder or Spotlight opens it too. The toolbar
  is a row inside the window: project picker, search, Edit Columns… and Open
  in Browser. Walkthrough on the owner's Mac against a local Worker with 151
  cards across four projects: the default view drew every column with its
  count, and the signed-out window showed its one line and Sign In…. The
  drag, the inspector and the refused-move line are left to the owner's
  walk on production; nothing here drives AppKit's drag and drop.
- 2026-12-07, the inspector has its own contract, above. It became 680 pt
  wide, up from 340. It renders Markdown blocks instead of inline Markdown
  only, and shows pointers, files and the facts the console pane lists.
  `GET /mcp/app/todos/{id}` gained `mentions`, so a `todo:tdo_…` in a body
  reads as the to-do it names, and `openedBy`, `holder` and per-update
  `byline`, so authors read `Claude Code` rather than a registration URL. Owner request of 2026-12-07.
- 2026-12-07, the window edits. The inspector is no longer read-only: state,
  title, project, tags, description, task boxes, pointers and comments
  change in place, under "Interaction contract: editing in the window".
  Five routes write one to-do each and answer with it, reusing the
  console's form parsers so a value means the same in both places; tags go
  as adds and removals. `GET /mcp/app/vocabulary` lists the to-dos' own
  projects and tags under `todos:read`, not the whole vocabulary under
  `search:read`, because the window offers only to-do values. `GET
  /mcp/app/todos/{id}` gained `taskItems`, the source line of each task box.
  The board takes the arrow keys, Return and Escape, and a click on its
  background closes the inspector. Owner request of 2026-12-07.
- 2026-12-08, step 1 of "One consent issues both grants" passes `--write`,
  so the engine's half of the consent asks for the CLI's write scopes too
  (ADR-0027, amendment of 2026-12-08). The consent page lists them under the
  Valise CLI; the app's scopes are unchanged. Owner request of 2026-12-08.
