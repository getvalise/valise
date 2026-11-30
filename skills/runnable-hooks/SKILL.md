---
name: runnable-hooks
description: How to write a Valise runnable hook before you call propose_hook. Read this when the user wants a hook that runs a command on their machines (at session start, when the model stops, or at session end) rather than one that injects text. Covers events, gates, the no-noise rules, outputs, cost caps, and the owner's passkey approval.
---

A runnable hook runs a command on every machine the owner signs in from.
You propose it; it runs only after the owner reads it in the Valise console
and approves that exact version with a passkey. Write it so that reading it
is quick and approving it is safe.

For a hook that only adds text to the session, use `edit_hook` instead.

## What runs, and where

The Valise plugin's runner runs the entry **detached**, after the session
has moved on:

- in the **repository root** (or the session's directory outside a repo)
- with the hook's JSON payload on **stdin** (`session_id`,
  `transcript_path`, `cwd`, `hook_event_name`, and for Stop
  `stop_hook_active`)
- with `VALISE_HOOK_RUN=1`, `VALISE_HOOK_ENTRY` (its name) and
  `VALISE_HOOK_REPORT` (a file path) in the environment

`argv` is the command, with no shell: `["node", "./handoff.mjs"]`, not
`"node handoff.mjs"`. An element `./<path>` naming one of your files is
rewritten to that file's verified copy, so the files you send are the ones
that run.

Each file is cached on its own, under its hash, so one file cannot import
or read another by a relative path. Keep a hook to one script. If it needs
a second file, name that file in argv too, so the script receives its path.

## Events

| Event | When | Use it for |
|---|---|---|
| `SessionStart` | a session starts, is cleared or resumed (not compacted) | setup a session should find done |
| `Stop` | the end of every turn | work about what just happened; gate it |
| `SessionEnd` | a clean exit only; a closed terminal, crash or discarded VM skips it | a last pass, never the only one |

Anything that must happen before a session is lost runs on `Stop` with
`every_turns`, and may also run on `SessionEnd`.

## Gates

Gates keep a hook from running when it has nothing to do. Pick the fewest
that say when the work is worth its cost:

- `every_turns: N` (Stop only): the first stop and every Nth.
- `min_context_tokens: N`: only once the session's context is this large.
- `cooldown_minutes: N`: at most once per N minutes per repository.
- `git_repo_only: true`: only inside a git repository.
- `changed_since_last_run: true`: only when HEAD or the set of changed files
  differs from this entry's last run in this repository.

A Stop hook with no gate runs at the end of every turn on every machine.

## No noise

A runnable hook is invisible in the session:

- Print nothing. Nothing reaches the session anyway, and output is not a
  report.
- Never block a stop or ask the model anything. The runner exits 0 on its
  side whatever happens.
- Finish inside `timeout_seconds` (default 600, at most 1,800). At the
  timeout the runner kills the whole process group.
- Fail with a non-zero exit and a short reason on stderr. The runner records
  the end of stderr as the run's result.
- Do not start an agent that runs hooks. `VALISE_HOOK_RUN=1` makes the
  plugin's own hook exit at once. For `claude -p`, also pass
  `--setting-sources ""`, so the user's other hooks stay out too.

## Outputs

List every path the hook writes, relative to the repository root, in
`outputs`.

- Before a run, the runner refuses any output that git would track: it must
  be under `.git/`, or ignored by git. On a cloud VM there is no global
  ignore, so a repository that relies on one must list the file in its own
  `.gitignore`.
- After a run, the runner compares the tracked files' status with before. A
  hook that changed a tracked file is **suspended** on every machine until
  the owner approves it again. It does not undo the change.

Write through a temporary file under `.git/` and rename it into place, so a
killed run leaves nothing half-written in the tree.

## Cost and the report

Write one JSON object to `$VALISE_HOOK_REPORT` before you exit:

```json
{ "cost_usd": 0.0042, "result": "HANDOFF.md written, 38 lines" }
```

- `cost_usd` is what the run spent. With `claude -p --output-format json`
  it is the reply's `total_cost_usd`. Leave it out when nothing was spent.
- `result` is one short line the owner reads in the console and the next
  session's brief, up to 2 KiB. The newest result in a project is shown
  whole there, so a cloud VM, which is discarded, can hand its work on this
  way.

`daily_cap_usd` (default 0.50, at most 20) and `max_runs_per_day` (default
20) stop the entry for the rest of the UTC day once they are reached, across
machines. A run that reports no cost still counts against the run cap.

## Proposing

Call `propose_hook` with these fields:

- `name`: lowercase letters, digits and single hyphens
- `event`, `argv`, `gates`, `outputs`, `timeout_seconds`, `daily_cap_usd`,
  `max_runs_per_day`
- `files`: each `{ path, content }` as UTF-8 text, at most 20 files, 64 KiB
  each, 256 KiB in all

Binary files are refused.

The result names the version hash and the `approve_url`. Tell the user:

- Nothing runs until they open that page and approve the version with a
  passkey.
- If a version already runs, it keeps running until then.
- An unapproved proposal expires after 7 days.

Do not describe the hook's behaviour to make it pass. The page shows the
owner your files in full, a diff against what runs now, and flags for
network calls, downloads piped to a shell, reads of keys or tokens, writes
outside `outputs`, and `sudo`. Every flag costs a reader's attention. If the
hook does not need it, leave it out.

Proposing the same content again changes nothing. To change a hook, propose
its new version under the same name; the owner approves that one.

## A worked example: the handoff hook

Valise ships this entry, and the owner can propose it from the console's
Hooks page. Its file is `app/hooks/standard/handoff.mjs` in the Valise
repository. It is a port of `handoff-on-stop.sh` from dumkydewilde/tools.

```json
{
  "name": "handoff",
  "event": "Stop",
  "argv": ["node", "./handoff.mjs"],
  "gates": {
    "min_context_tokens": 120000,
    "changed_since_last_run": true,
    "git_repo_only": true
  },
  "outputs": ["HANDOFF.md"],
  "timeout_seconds": 300,
  "daily_cap_usd": 0.5,
  "max_runs_per_day": 20,
  "files": [{ "path": "handoff.mjs", "content": "…" }]
}
```

The original was a bash Stop hook that checked the repository, the context
size and the age of `HANDOFF.md` itself, took its own lock, and detached
its own worker. As a runnable entry, the gates and the runner do all of
that. The script keeps only its own job:

1. Return at once on a stop that follows a blocked stop
   (`stop_hook_active`).
2. Condense the transcript. Keep user and assistant text, tool calls and
   tool errors; drop tool output.
3. Run `claude -p --model haiku --output-format json --setting-sources ""
   --tools "" --strict-mcp-config --no-session-persistence` from a temporary
   directory, so the repository's settings do not apply.
4. On a laptop, write `HANDOFF.md` through `.git/` and report
   `"HANDOFF.md written, N lines"`. On a cloud VM
   (`CLAUDE_CODE_REMOTE=true`), write no file and report the note itself.
5. Report `total_cost_usd` as `cost_usd`. If `claude -p` fails, exit 1 with
   its reason on stderr.
