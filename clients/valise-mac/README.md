# valise-mac

The Valise Mac app: a menu-bar app that carries the Valise CLI inside it as
its engine. ADR-0027 is the decision behind it. Apache-2.0.

macOS 14 or later. Builds with the Command Line Tools; Xcode is not needed.
`mac:build` needs a Node built with single-executable support: the
nodejs.org binary or a version manager's has it, Homebrew's does not.

```sh
npm run mac:build     # clients/valise-mac/dist/Valise.app, ad-hoc signed
npm run mac:test      # the Swift tests
```

Move `Valise.app` to `/Applications` and open it. The build is ad-hoc signed,
so it runs on the Mac that built it; Developer ID signing waits on
todo:tdo_6c8fedc2-1311-48f4-9010-afb17bc2b9d7.

## What is inside

| Path in the bundle | What it is |
|---|---|
| `Contents/MacOS/Valise` | the SwiftUI app, `Sources/Valise` and `Sources/ValiseCore` |
| `Contents/Resources/valise` | the engine: `clients/valise-cli` bundled by esbuild into a Node single-executable |
| `Contents/Library/LaunchAgents/run.valise.app.watch.plist` | the watcher the app registers as a login item |

The engine is the Node that ran `build.mjs`, with the CLI injected, so the
app carries its own runtime and does not depend on a Node on PATH. The build
injects with `postject@1.0.0-alpha.6` through `npx`.

The app drives the engine only through its commands: `status --json` for
what the menu shows, `login`, `import`, `import --from`, `uninstall` and,
when macOS refuses the login item, `install`. It never reads the CLI's
`cli.json` or `sent.json`.

## The menu

The menu opens on the last snapshot and reads `valise status --json` again
each time it opens and every 60 s. That reads local files only; the menu
makes no network call of its own. It shows one line of state, a problem line when
something is wrong, at most one action to take next, then the details:

| State | Action |
|---|---|
| Not signed in | Sign in… (one consent page for the engine and the window) |
| Valise refused this Mac's sign-in | Sign in again… |
| Starting to send sessions… | none; the app registers its watcher |
| Not sending sessions | none; Send sessions is off |
| Sending waits for your approval | Open Login Items… |
| Watcher not running | Restart sending |
| Sending sessions · last sent 4 min ago | none |
| Valise's engine did not run | reinstall the app |

A signed-in app sends: it registers `run.valise.app.watch` with
`SMAppService` by itself. That agent runs `Contents/Resources/valise watch
--log`, which appends to `~/Library/Logs/valise/watch.log`; launchd cannot
expand `~` in a plist inside the bundle. The watcher's first pass sends every
session on disk that has not been sent. The Send sessions toggle removes the
agent, and the app remembers that it is off. Quitting the app leaves the
watcher running. Sign out forgets the window's grant and runs `valise
logout`.

Sign in… runs `valise login --write`, so the engine's grant also holds the
write scopes and `valise todo add`, `memory add`, `bookmark add` and `upload`
work in Terminal through the `valise` the app links. A Mac signed in before
2026-12-08 holds the transcript scopes only: Sign out, then Sign in…, to
widen it.

After a new build replaces the app, open it once: launchd refuses to start
an engine whose ad-hoc signature differs from the build that registered the
watcher, so the app registers it again on launch.

The app leaves a `run.valise.watch` agent that `valise install` wrote alone.
Remove it with `valise uninstall`, or two watchers send.

The first launch registers the app itself with `SMAppService.mainApp`, so
its menu comes back after a restart. The Open at Login toggle turns that
off, and the app does not turn it on again.

**Check for Updates…** queries GitHub Releases on demand (never on menu open),
compares `tag_name` against `CFBundleShortVersionString`, and opens the release
page when a newer version is published.

## The window

Open Valise, or opening the app again from Finder or Spotlight, opens the
board window (ADR-0028); Open in Browser opens the console. While the
window is open the app has a Dock icon and ⌘-Tab, and closing it puts the
app back in the menu bar only.

The window draws the console's board: your columns, cards in board order,
Done for 14 days. Drag a card to a column and position; the circle
completes or reopens it; a click opens it in the inspector on the right; New
To-do at a column's foot files one with that column's tag. A move paints at
once and writes in the background; a refused move puts the card back and
says why above the board. ⌘R reloads; it also reloads when the window
becomes key and every 60 s while it is open.

The inspector reads a to-do whole, in the console pane's order: title,
state, project and claim holder, tags, the body as Markdown, pointers,
files, related to-dos, the facts, and updates and comments newest first. A
`todo:tdo_…` in a body reads as that to-do's title and opens it in the
inspector; links, URL pointers and `owner/name` repos open in the browser.

It reads and writes `/mcp/app/` with its own grant, "Valise for Mac". Sign
in… runs `valise login` with the app as its companion, so one consent page
grants both; the app exchanges its code with a PKCE verifier only it holds
and keeps the refresh token in the Keychain item `run.valise.mac` /
`app-grant`. Connections shows the engine and the window as two rows.

To run the window from a checkout against a local Worker without touching
the Keychain or the `valise` link:

```sh
defaults write Valise sendingOff -bool true
defaults write Valise checkedCommandLink -bool true
defaults write Valise registeredOpenAtLogin -bool true
VALISE_ENGINE=/Applications/Valise.app/Contents/Resources/valise \
VALISE_HOME=/tmp/valise-dev-home \
VALISE_APP_CREDENTIALS=/tmp/valise-app.json \
VALISE_OPEN_WINDOW=1 swift run --package-path clients/valise-mac Valise
```

`VALISE_APP_CREDENTIALS` keeps the window's grant in that JSON file;
`VALISE_OPEN_WINDOW=1` opens the board at launch, and
`VALISE_OPEN_TODO=todo:tdo_…` also opens that to-do in the inspector. The `defaults` keys stop a
bare binary from registering a watcher, a login item or the link.

## The `valise` command

The first launch links `~/.local/bin/valise` to the app's engine, so
`valise` works in a terminal. If the link is deleted, the app leaves it
deleted; Link the `valise` command, under Option-click, puts it back. A link
to a copy of the app that has since moved is repointed by itself. The app
never replaces a file there that is not a link to an app's engine.
Option-click also says when `~/.local/bin` is not on your login shell's
PATH, which on a stock Mac it is not, or when the shell finds another
`valise` first, such as one from `npm run cli:install`.

The Claude Code plugin's hook runner does not need PATH: it falls back to
`Valise.app/Contents/Resources/valise` in `~/Applications` or
`/Applications`. Claude Code's `otelHeadersHelper` runs `valise
otel-headers` through the shell, so it needs `valise` on PATH.

## Tests

`npm run mac:test` runs `swift test`. With only the Command Line Tools, Swift
Testing needs framework search paths that Xcode supplies, and its Foundation
overlay ships without a module, so `build.mjs --test` adds the paths and
builds with cross-import overlays off. CI runs the same on `macos-15` in the
`mac` job of `.github/workflows/ci.yml`. That job is not a required check,
and it is not part of `npm run verify`.
