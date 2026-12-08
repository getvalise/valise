---
name: valise-interfaces
description: Which way to reach Valise from this session — the plugin's MCP tools, the `valise` CLI bundled with this plugin, the console at app.valise.run, or the Mac app. Use when saving to-dos, memories, bookmarks or files to Valise from a shell or script, uploading local files to Valise, when Valise's tools are missing or answer 401 or 403, or when the user asks how to use Valise from a cloud or headless session.
---

# Reaching Valise

Valise is one server, `https://app.valise.run` unless `VALISE_ORIGIN` names
another. Four things talk to it. Pick by the job, not by habit.

| Job | Use |
|---|---|
| Search, read, file or claim to-dos, save a memory or a bookmark, inside this conversation | The plugin's MCP tools (`search`, `create_todo`, `claim_todo`, `save_memory`, `save_source`, …) |
| Store a file from disk, write from a script or a loop, or work when the MCP tools are not connected | The `valise` CLI |
| Mint a token, approve hooks, review and edit everything | The console, `https://app.valise.run` |
| A board of to-dos and the session watcher on a Mac | The Mac app, Valise for Mac |

Prefer the MCP tools when they are connected: each call is one tool use and
the descriptions say what each argument means. Use the CLI for bytes on disk,
because `upload_asset` returns a PUT URL the file still has to be sent to, and
`valise upload` does both steps.

## The CLI

This plugin carries the CLI. Its SessionStart hook adds the plugin's `cli/`
folder to the end of PATH, so `valise` runs in Bash; an installed `valise`
(from `npm install -g`, or the one the Mac app links) comes first. Check with
`command -v valise`.

```sh
valise todo add "Title" --project valise --body-file notes.md
valise memory add --body-file insight.md --tag search --project valise
valise bookmark add https://example.com --notes "why it matters"
valise upload report.pdf chart.png --project valise
valise call list_ready '{"project":"valise"}'
valise status
```

Each prints its result as JSON on stdout and a short line on stderr. `-`
reads stdin for `--body-file`, `--notes-file` and `call`. `valise help`
lists every command.

## Signing in

- **Cloud VM, CI, any machine without a browser:** `VALISE_TOKEN` in the
  environment, a token minted on the console's Connections page. The MCP
  tools and the CLI both use it. Its scopes are the ones ticked when it was
  minted: `todos:read todos:write memories:write sources:write assets:write`
  for the commands above, plus `search:read` for search. Set it in the cloud
  environment's settings, never in a file in the repository.
- **A machine you keep, without a browser:** `valise login --token -` and
  paste the token on stdin. It is saved in `~/.config/valise/cli.json`.
- **A machine with a browser:** `valise login --write`, or Sign in… in the
  Mac app, which asks for the same scopes.

A 401 means the token was refused: it was revoked, or it is not a Valise
token. A 403 names the scope the token lacks; the fix is a new token with
that scope ticked, not a retry. Never print the token, and never paste it
into a to-do, memory or commit.
