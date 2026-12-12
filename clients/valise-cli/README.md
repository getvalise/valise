# valise-cli

The Valise command line. It sends the conversations this machine holds from
Claude Code, Codex, OpenCode and Antigravity to Valise: every existing session
once, then each new one as its client writes it. It also files to-dos, memories,
bookmarks and files from a shell, including on a machine with no browser.
ADR-0022 is the decision behind it.

Dependency-free Node 22 or later. Apache-2.0.

```sh
npm run cli:install     # from a checkout: `valise` on PATH, copied, not linked
valise install          # sign in if needed, send existing sessions, then watch (macOS)
valise                  # where setup stands, and the next command
```

`npm run cli:install` runs `npm install -g --install-links ./clients/valise-cli`.
`--install-links` copies the package into the global prefix, so the command
keeps working after the checkout or worktree is gone. Rerun it, then
`valise install`, to update.

## Sign-in

`valise login` registers an OAuth client with a loopback redirect, opens the
consent page, catches the code on 127.0.0.1 and exchanges it with PKCE. It
asks for `search:read transcripts:write transcripts:read telemetry:write
hooks:exec`, and the consent page grants exactly that, so the refresh token
on this machine can send and read transcripts, send OpenTelemetry, fetch the
owner's approved hooks, and nothing else. A sign-in made before
`telemetry:write` existed is refused at `/mcp/otlp` with 403; `valise login`
again. Revoke it on Connections; the CLI then asks you to sign in again.

### Without a browser on this machine

```sh
valise login --token -        # paste the token, then Enter and Ctrl-D
pbpaste | valise login --token -
```

Mint a token on the console's Connections page, from any device, and tick
what this machine should do: `transcripts:write` and `transcripts:read` for
the watcher and `import`, `hooks:exec` for the plugin's hook runner,
`telemetry:write` for OpenTelemetry, and the write scopes for `todo`,
`memory`, `bookmark` and `upload`. The CLI checks the token once against
`/mcp` (a 401 saves nothing) and keeps it in `cli.json` in place of the
OAuth grant. It reads the token from stdin only, because a token in the
command line lands in shell history and `ps`. It does not expire and is not
refreshed; revoking it on Connections ends it. Nothing tells the CLI which
scopes the token holds, so `valise hooks token` hands it over without the
`hooks:exec` check, and a missing scope shows as the server's 403.

Prefer this to `VALISE_TOKEN` on a machine that keeps its files. The
plugin's transcript-upload hook treats `VALISE_TOKEN` as the sign of a cloud
VM and sends sessions itself, which `valise watch` already does here.

`valise hooks token` prints a live access token as JSON (`origin`, `device`,
`access_token`, `expires_at`), refreshing it first when it is within a
minute of expiry. The Claude Code plugin's hook runner calls it, so OAuth
refresh happens in the CLI alone (ADR-0023). A sign-in made before the CLI
asked for `hooks:exec` is refused with a request to run `valise login`.

The sign-in is kept in `~/.config/valise/cli.json` (or `$XDG_CONFIG_HOME`,
or `$VALISE_HOME`), mode 0600. The OS keychain is not used yet.

## What is sent

Every session on the machine, in any directory. Per turn: a human message,
an assistant text, the assistant's thinking (Claude Code thinking blocks with
text, OpenCode reasoning, the summary of a Codex reasoning item), a tool call
with its name and a one-line summary of its arguments, a tool error with the
tool's name and its output, an API error, or system text: what the client
put in front of the model that nobody typed. For Claude Code that is the
system prompt from `prompt_snapshot`, instruction files (CLAUDE.md,
AGENTS.md), hook context, the skill, agent and MCP-server lists, skill
bodies, the environment and reminders; for Codex its instructions and
`developer` messages. Each distinct text goes once per session. Successful
tool results and tool definitions stay on the machine. Valise keeps thinking
and system text out of search; `fetch` gives the opening 300 characters of
each system turn. One Claude Code transcript of 15 MB becomes about 33 KB
of conversation and about 80 KB of system text.

`sent.json` records the distiller version (`DISTILL_VERSION` in
`distill.mjs`). After an update that changes it, `valise import` re-sends
every session rather than skipping the files whose mtime is unchanged.

Each session carries its working directory, git branch and a project label:
the name of the git repository the working directory is in, where a worktree
reports its main repository, or none outside a repository.

Sessions are identified by client, device (this machine's hostname, or
`device` in the config) and the client's own session id. A resend adds
nothing: the server compares the turns it holds hash for hash and answers
with its own list when the histories differ, and the CLI resends from the
longest common prefix.

## Install and watch

`valise install` prints each step as it takes it:

1. Checks the sign-in. With none stored, or one Valise refuses, it runs
   `valise login` first (`--origin URL` picks the instance). An unreachable
   Valise stops the install instead.
2. Sends every existing session, with a progress line. On one Mac, 1,123
   sessions from 3.4 GB of local files took about 14 s.
3. Writes `~/Library/LaunchAgents/run.valise.watch.plist`, which runs
   `valise watch` at login and restarts it when it exits (`KeepAlive`, at
   most every 10 s).
4. Waits for the watcher to write a fresh heartbeat before it reports it
   started.

`valise watch` watches `~/.claude/projects`, `~/.codex/sessions`,
OpenCode's SQLite file (`$XDG_DATA_HOME/opencode/opencode.db`, or
`$OPENCODE_DB`), and Antigravity's transcripts (`~/.gemini/antigravity-cli/brain`
and `~/.gemini/antigravity/brain`). A changed session file is sent once it has been quiet for
3 s; a change to OpenCode's file sends OpenCode's sessions. A full pass runs
at start and every 10 minutes, which catches what the OS did not report and
retries what failed. Six sessions are sent at a time; against a fake with
production's measured latency (140 ms per state read, 400 ms per append),
that took 116 sessions from 65 s to 12 s. `sent.json` beside the config,
saved every 50 sessions, remembers how far each session was sent, so an unchanged file costs one `stat` and a grown one
sends only its new turns.

Nothing depends on the watcher. When it is stopped, sessions wait in their
clients' own files and go out on its next pass. Claude Code deletes old
transcripts after its retention period, so a watcher left off past that
loses them.

`valise uninstall` stops the watcher and removes the agent; what was sent
stays in Valise. Output goes to `~/Library/Logs/valise/watch.log`; `valise
watch --log` opens that file itself, for an agent whose plist cannot name a
path under the home directory, such as the Mac app's (ADR-0027), and
`watch.json` beside the config says when it last sent, the last error, and
why Valise refused the sign-in, if it did. `valise status` prints the same
facts as `valise`, tab-separated on stdout; `valise status --json` prints them
as one JSON object for a program, the Mac app among them (ADR-0027). It reads
local files only.

macOS only. Elsewhere, run `valise watch` under your own service manager.

The entry has no top-level `await`, so esbuild bundles it into one CommonJS
file, which a Node single-executable needs: the Mac app ships the CLI that
way (ADR-0027). A packaged `valise` installs a login agent that runs the
binary itself rather than `node` and a script.

The Claude Code plugin carries a second bundle, ESM this time,
`clients/valise/cli/valise`, so a session with only the plugin, such as a
cloud VM, has the CLI on PATH (ADR-0023, amendment of 2026-12-08). It is
committed; after changing anything here, run `npm run plugin:cli`, or
`test/clients/plugin-cli.test.ts` fails.

## Import

`valise import [--client claude-code|codex|opencode|antigravity]` sends every session
once, with the same progress line, without installing anything. A session
Valise already holds in full is skipped. On the Mac that took the
1,123-session figure above, the readers distilled 1,006 Claude Code
sessions, 116 OpenCode sessions (594 turns) and one Codex session (21
turns). The Codex reader was then checked against 1,874 rollouts from an
archive (2026-03 to 2026-11).

`valise import --from DIR [--client claude-code|codex|antigravity|claude-ai|chatgpt]`
sends the sessions in a directory of copies or exports. Any layout works:
a copy of `~/.claude/projects`, `~/.codex/sessions` or `~/.gemini/antigravity-cli`, dated folders of
session files, a claude.ai account export (`conversations.json`, or one
`conversation.json` per chat), or a ChatGPT `conversations.json`. Files are
read by name and, for JSON, by shape. Compressed files (`.zst`, `.zip`) are
passed over, so unpack them first. A session found twice is read from its
largest copy. Claude Desktop chats are claude.ai chats and go as
`claude-ai`.

An archived copy may be older than what Valise holds, so `--from` sends only
sessions Valise does not hold at all and never replaces one. Claude Code and
Codex sessions go under this machine's device name. claude.ai and ChatGPT
conversations go under `claude.ai` and `chatgpt.com`, so a later export from
any machine adds to the same sessions. Only the branch you last saw is
kept. A pasted file goes as a system turn named after the file.

## OpenTelemetry

`valise otel-env` prints the Claude Code settings that send this machine's
OTel metrics and events to Valise at `/mcp/otlp`, as OTLP/HTTP JSON. Put the
`env` block and `otelHeadersHelper` in `~/.claude/settings.json`; Claude Code
runs `valise otel-headers` at startup and every 29 minutes for a fresh
`Authorization` header. Prompts, assistant text and tool details stay
redacted unless you set `OTEL_LOG_USER_PROMPTS` and its siblings yourself;
the owner's decision is to leave them off, because a transcript and the
signals share Claude Code's `session.id` (ADR-0024). Traces need
`CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1` and `OTEL_TRACES_EXPORTER=otlp`, so
MCP calls carry the trace into Valise.

## Writing from a shell, or a machine without a browser

```sh
valise todo add "Import the notes" --project notes --tag cloud --body-file plan.md
valise memory add --body-file decision.md --tag d1 --type decision   # title: the first # heading
valise bookmark add https://example.com/post --notes "Why it matters." --project reading
valise upload notes/*.md --project notes --tag notes                  # one Library asset per file
valise call list_ready '{"project":"notes"}'                          # any tool, JSON arguments
```

Each command sends one `/mcp` `tools/call`, so Valise applies the same checks
as for an agent. `save_memory` refuses status snapshots and restatements; the
refusal is printed as the server wrote it. Each result goes to stdout as one
JSON line per item, and a human line to stderr. `upload` PUTs each file to the
URL `upload_asset` returns and never prints that URL, which is a credential
for one file. A file that fails is reported and the rest still go; the exit
code is then 1. `--body-file -` and `--notes-file -` read stdin; `--tag`
repeats.

The credential:

- `VALISE_TOKEN` set: that bearer, sent to `VALISE_ORIGIN` or the configured
  origin. Mint it on the console's Connections page and tick the scopes the
  commands need: `todos:write` (with `todos:read` for `call list_ready`),
  `memories:write`, `sources:write`, `assets:write`. This is the sign-in for a
  cloud VM or CI, where `valise login` cannot open a browser;
  `docs/operations/cloud-vm.md`.
- Otherwise the CLI's own sign-in, after `valise login --write`, or after
  the Mac app's Sign in…, which passes `--write`. A plain `valise login`
  holds only the transcript scopes, and these commands answer 403 with the
  scope they lack.

On a machine without the CLI, install it from a clone (Node 22 or later):

```sh
git clone --depth 1 https://github.com/getvalise/valise /tmp/valise
npm install -g --install-links /tmp/valise/clients/valise-cli
```
