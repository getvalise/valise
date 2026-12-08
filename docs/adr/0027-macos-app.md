# 0027. A Mac app: a SwiftUI shell with its own grant, and the CLI inside as its engine

Date: 2026-12-04
Status: accepted

## Context

The owner wants a macOS desktop app that also does what the Valise CLI does:
sends Claude Code, Codex and OpenCode sessions, imports exports, serves the
plugin's hook runner and Claude Code's OTel header helper. It should also give
to-dos and saved bookmarks a native window, and later save pages and files
from any app. Investigation and the owner's choice of 2026-12-04 are on
todo:tdo_37ec9462-cfd1-4e87-a9b4-700ef1c7a73a.

What the app inherits:

- The CLI (`clients/valise-cli/`, ADR-0022) is dependency-free Node. Its
  distiller hashes turns exactly as `/mcp/transcripts` does (`turnHash` in
  `sync.mjs`), and `DISTILL_VERSION` reached 4 within four weeks of shipping,
  each bump following a client's record format or a server change.
- The Node CLI has to exist anyway. A cloud VM runs `valise hooks token` and
  `valise import --session` (ADR-0023), and Linux has no Swift UI to host it.
- Other programs call `valise` by name: the plugin's hook runner
  (`cliPath()` in `clients/valise/scripts/valise-runner.mjs`, `$VALISE_CLI`
  or PATH) and Claude Code's `otelHeadersHelper` (ADR-0024).
- The server rotates refresh tokens (`test/mcp/oauth.worker.test.ts`), so two
  programs refreshing one grant can spend the same token twice.
- The console signs in with passkeys (`app/auth/webauthn.ts`).
- The App Store sandbox forbids reading `~/.claude`, `~/.codex` and
  OpenCode's database without a per-folder grant, and forbids putting a
  command on PATH.

Measured on the owner's Mac on 2026-12-04 (Node 25.2.1, Swift 6.2.1, Command
Line Tools only, no Xcode): esbuild bundles the CLI to one CommonJS file once
its entry has no top-level `await`. The Node single-executable built from it
is 64 MB, ad-hoc signed, and runs `status` and `otel-env`. `node:sqlite`
loads inside such a binary by `require` and by `import()`. Node 25.2 runs a
single-executable's entry as CommonJS even with `"mainFormat": "module"`.
A SwiftUI `MenuBarExtra` app that links ServiceManagement builds with
`swift build`.

## Decision

### Two programs in one bundle

`Valise.app` holds two programs:

- **The engine** is the CLI, unchanged in behaviour, built into a Node
  single-executable at `Contents/Resources/valise`. It watches and sends
  transcripts, imports, and answers `hooks token`, `otel-headers` and
  `status`. There is one distiller, in Node, for the Mac, Linux and cloud VMs.
- **The app** is a Swift package, `clients/valise-mac/` (Apache-2.0,
  ADR-0021), SwiftUI, macOS 14 or later. It owns everything a person sees.
  In slice 1 it drives the engine only through its commands: `status --json`,
  `login`, `import --from`. It never reads the engine's `cli.json` or its
  `sent.json`.

Rejected: a Swift rewrite of the engine, a second distiller kept in step with
the Node one forever; Electron, 150 MB or more and not native, and a Share
extension still needs Swift; Tauri, a Rust core as a third language or a Node
sidecar anyway.

### Two grants, one refresher each

The engine keeps its grant in `cli.json` (ADR-0022): `search:read
transcripts:write transcripts:read telemetry:write hooks:exec`. It remains
the only program that refreshes that grant (ADR-0023).

From slice 2 the app registers its own OAuth client, "Valise for Mac". It
signs in through `ASWebAuthenticationSession`, which reuses Safari's
passkey session, and keeps its refresh token in the Keychain. Its scopes are
`search:read todos:read todos:write sources:read sources:write assets:read`,
plus `assets:write` with the Share extension. A separate grant means the app
never touches the engine's refresh token, each program holds only the scopes
its work needs, and Connections shows and revokes them separately. Setup
costs a second consent page.

### The watcher is a login item the app registers

The app registers the engine's watcher with `SMAppService.agent(plistName:)`
from a plist inside the bundle (`Contents/Library/LaunchAgents/`). It runs
`Contents/Resources/valise watch`, so it shows under System Settings › Login
Items as Valise and follows the app if the app moves. A hand-written
`run.valise.watch` from `valise install` is booted out and removed first, so
two watchers never run. Run outside the app, `valise install` still writes its
own agent, pointing at whichever `valise` runs it, the packaged binary
included.

### `valise` on PATH points into the app

The app links `valise` into a directory on PATH, `~/.local/bin` when it is on
PATH or else `/usr/local/bin` with the person's approval, and says which one.
A link a Homebrew or `npm run cli:install` copy already owns is left alone,
and the app says so. The hook runner and `otelHeadersHelper` then reach the
packaged engine.

### Distribution: ad-hoc first

Until the owner has an Apple Developer account
(todo:tdo_6c8fedc2-1311-48f4-9010-afb17bc2b9d7), the app is built on the Mac
that runs it and ad-hoc signed (`codesign -s -`). The App Store is out for the
reasons above. Developer ID signing, notarization and an update channel come
with that to-do.

### Look

The app follows macOS: system menus, controls and SF Symbols. The console's
visual language (`docs/design/principles.md`, ADR-0020) is a web stylesheet
and does not bind the app's look. Its content principles do: say what
happened and what to do next, and show evidence rather than a spinner. The
brand accent may come from the stylesheet's tokens once the app draws its
own surfaces, in slice 2.

### Build and gate

`clients/valise-mac/` builds only on macOS, so it stays out of `verify` and
`verify:ci`, which the Linux Workers Build runs. Its build and tests run in a
GitHub Actions macOS job added with slice 1. The CLI's packaging
prerequisites, an entry esbuild can bundle as CommonJS, are tested in the
clients suite like the rest of the CLI.

### Slices

0. CLI: an entry that bundles to one binary, `install` that points launchd at
   the packaged binary, `valise status --json`
   (todo:tdo_876ef8e5-a26e-4999-8a85-831bfef374e2).
1. Menu-bar app with the engine inside: status, sign-in, sending on and off,
   import an export, `valise` on PATH
   (todo:tdo_76efa6b6-fa00-4ba3-bec5-81b4abe98fc1).
2. The app's grant, a to-do list and a bookmarks reader
   (todo:tdo_ac1ea34b-8088-4d88-ad74-8073729a8f27). It waits for
   todo:tdo_74ae1861-e47b-497d-a19f-f3f116c638b6, which checks that
   `list_todos`, `list_sources` and `fetch` return content a native list can
   decode.
3. Share extension and drag-to-save
   (todo:tdo_75d7ee00-4877-40a1-ae4f-43c8e7b0204b).

### Interaction contract, slice 1

- User job: know whether this Mac's sessions are reaching Valise, and fix it
  in one step when they are not.
- Default populated view: a suitcase symbol in the menu bar. Its menu opens
  with one line of state, "Sending sessions · last sent 4 min ago", then the
  origin and device, the number of sessions sent, and the watcher's pid.
- Primary action, by state: not signed in, **Sign in…** (runs `valise
  login`, which opens the consent page); signed in with no watcher, **Start
  sending sessions** (runs the import, then registers the login item); sending,
  none.
- Disclosed secondary details: Stop sending, Import an export… (a folder
  picker, then `valise import --from`), Open log
  (`~/Library/Logs/valise/watch.log`), Open Valise (the console in the default
  browser), the `valise` command's link, Quit.
- Failure states, each with its line and its action: the watcher is
  registered but not running (Restart, Open log); the last pass recorded an
  error (its text, Open log); Valise refused the sign-in (Sign in again…);
  login-item registration was refused or needs approval in System Settings
  (Open Login Items); the bundled engine is missing or does not run
  (reinstall the app).
- Loading budget: the menu opens at once on the last snapshot. Opening it
  and a 60 s timer run `valise status --json`, which reads local files only.
  The app makes no network call of its own in slice 1.
- Evidence boundary: CLI tests for `status --json` and the packaged install
  path, Swift unit tests mapping status fixtures to menu states, and
  screenshots of the menu in every state above on the owner's Mac. No test
  drives the real menu bar or a real consent page.

## Consequences

- One distiller, in Node, serves the Mac, Linux and cloud VMs. A format change
  lands once.
- The app is 64 MB or more, almost all of it the Node runtime inside the
  engine.
- Two languages under `clients/`, and a macOS CI job beside the Linux gate.
- Two grants per Mac, two consent pages at setup, and two rows on
  Connections. Revoking one leaves the other working.
- The engine's `cli.json` still holds a refresh token in a mode 0600 file;
  ADR-0022's keychain deferral stands for the engine. Its refresh race between
  the watcher, `hooks token` and `otel-headers` predates this record
  (todo:tdo_60098384-298b-4201-b329-b28a5c87a177).
- Until Developer ID signing, the app runs only where it was built.
- `SMAppService` accepts an ad-hoc signed app: on the owner's Mac on
  2026-12-06, `launchctl list` showed `run.valise.app.watch` running the
  bundled engine, registered by the app, with no `run.valise.watch` beside it.

## Amendments

- 2026-12-04, slice 1 as built (todo:tdo_76efa6b6-fa00-4ba3-bec5-81b4abe98fc1).
  The app's agent has its own label, `run.valise.app.watch`, so it never
  collides in launchd with the `run.valise.watch` that `valise install`
  writes; the app still removes that one before registering its own. A plist
  inside the bundle cannot name `~/Library/Logs/valise/watch.log`, so the
  agent runs `watch --log` and the CLI opens the log itself. The `valise`
  link goes only to `~/.local/bin`, never `/usr/local/bin`, which would need
  an administrator prompt. The menu says when that directory is not on the
  login shell's PATH or another `valise` comes first there. Swift Testing
  builds with the Command Line Tools alone once `build.mjs --test` adds the
  framework search paths and turns cross-import overlays off, because the
  Foundation overlay ships without a module. Driving the real menu from a
  script needs the Accessibility permission, so the walkthrough evidence is
  the owner's own screenshots.
- 2026-12-04, after the owner's first walkthrough
  (todo:tdo_064d60f2-57cc-4642-a25b-601d9badc8a5). The owner wants the app
  simple: sign in from the menu, send by default, stop when asked. A
  signed-in app registers its watcher by itself, once per launch, and a Send
  sessions toggle turns it off and stays off. Start sending sessions, its
  `valise import` and the `valise install` fallback are gone: the watcher's
  first pass sends what has not been sent, and a refusal from macOS shows in
  the menu. The app no longer removes a `run.valise.watch` that `valise
  install` wrote; that agent is the CLI's, and `valise uninstall` removes it.
  `SMAppService` reports an agent it has never registered as `.notFound`
  even with its plist in the bundle, so the app treats that as not
  registered. An action that meets a refused sign-in offers Sign in again,
  because a watcher from an older CLI never records the refusal. The first
  launch registers the app with `SMAppService.mainApp`, once, with an Open at
  Login toggle, so the menu comes back after a restart.
- 2026-12-06, the first run is the one to design for. The owner is the only
  person using Valise, so the app is built for someone who installs it on a
  Mac that never had the CLI: no path from `valise install` to the app is
  kept or added. That person has no `~/.local/bin` on PATH, which stock
  macOS does not set. The plugin's hook runner therefore falls back to the
  engine at `Valise.app/Contents/Resources/valise` in `~/Applications` or
  `/Applications` after `$VALISE_CLI` and PATH, and the app links
  `~/.local/bin/valise` by itself on its first launch, once, so a link the
  person deletes stays deleted. A link to a moved copy of the app is
  repointed on every refresh, since it is the app's own.
  `otelHeadersHelper` still needs `valise` on PATH.
- 2026-12-06, an update has to register the watcher again. launchd keeps
  the code requirement of the build that registered `run.valise.app.watch`,
  and an ad-hoc signature changes with every build. After the owner's app
  was replaced by a new build, launchd refused the new engine with
  `OS_REASON_CODESIGNING` and sending stopped with no line in the menu. The
  app records the engine build, its size and modification time, that
  registered the watcher, and on launch registers it again when the bundle's
  engine differs. Two reinstalls in a row on the owner's Mac each came back
  sending, with a new watcher pid. Developer ID signing
  (todo:tdo_6c8fedc2-1311-48f4-9010-afb17bc2b9d7) may make this unnecessary;
  it stays until that is measured.
- 2026-12-06, slice 2 is ADR-0028. The owner's decision of 2026-12-04 made
  the window a copy of the console's board over a JSON API for first-party
  apps, not MCP tools, so slice 2 no longer waits for
  todo:tdo_74ae1861-e47b-497d-a19f-f3f116c638b6. ADR-0028 also replaces this
  record's `ASWebAuthenticationSession` with the engine's loopback sign-in,
  and gives the app a Dock icon while its window is open.
- 2026-12-06, one consent issues both grants. The owner chose one approval
  over two consent pages in a row. `valise login` carries the app as its
  companion, the consent page shows both programs and their scopes, and one
  Allow returns a code for each. Each program still exchanges and refreshes
  only its own grant, and Connections still shows two rows per Mac.
  ADR-0028, "One consent issues both grants".
- 2026-12-08, the engine's grant from the app's Sign in… includes the write
  scopes. The app runs `valise login --write` with its companion, so the
  engine holds `todos:read todos:write memories:read memories:write
  sources:read sources:write assets:read assets:write` beside the transcript
  scopes, and `valise todo|memory|bookmark|upload` work in Terminal on a Mac
  set up by the app (ADR-0022, amendment of 2026-12-07). The app's own grant
  is unchanged. A Mac signed in before this holds the narrower grant until
  Sign out and Sign in… again; the commands answer 403 and say so. Owner
  request of 2026-12-08.
