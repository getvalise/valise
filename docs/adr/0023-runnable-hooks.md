# 0023. Runnable hooks: agents propose, the owner approves with a passkey

Date: 2026-11-24
Status: accepted
Amends: ADR-0003 (`propose_hook`), ADR-0004 (`hooks:exec`, approval, the
2026-11-04 line "`Stop` is unchanged and local"), ADR-0015 (hook files as
assets).

## Context

Valise hooks inject text and nothing else. `clients/valise/scripts/valise-hook.mjs`
prints the SessionStart line and the `capture-nudge` Stop text; every entry in
the hook config document (`app/concepts/hook-config.ts`) is a string. Anything
that has to run lives outside Valise, on the machine that runs it. The handoff
hook that prompted this record is `plugins/claude/tools/hooks/handoff-on-stop.sh`
in `dumkydewilde/tools` (PR #107): on Stop, past 120,000 tokens of context and
when `HANDOFF.md` is older than the last commit, it spawns a detached
`claude -p --model haiku` that writes `HANDOFF.md` from a condensed transcript,
and exits 0 at once. It reaches a machine only through the `tools` plugin.

A machine with nothing set up, a cloud VM above all, has none of that. The
owner wants such a machine to get its hooks and their scripts from Valise:
the handoff, custom scripts, a transcript upload at session end.

Valise holding code that runs on the owner's machines changes what a write to
Valise can do. Today `config:write`, which consent grants every OAuth client
(ADR-0004, 2026-10-18), can change text injected into future sessions. If the
same scope could change a script, any connected agent, or anyone holding its
token, could run code on every machine the owner signs in from. Agents also
drive the owner's browser (Claude in Chrome, Playwright attached to the
owner's profile), so a console session cookie is not proof that a person
looked at a change.

Two constraints come from the session itself. A hook that prints, blocks, or
takes seconds is noise in every turn, and `capture-nudge` is already the one
blocking Stop text the owner accepts. And the Stop hook runs at the end of
every turn, so anything it does on the network is paid per turn.

Decided with the owner in the design session of 2026-11-24. The owner
reviewed the draft the same day and settled what it added beyond that
session: hook cost in `hook_runs` rather than `spend_daily`, a cloud handoff as
the run report's result rather than a to-do comment, no waiting period for a
new passkey, the transcript upload on `Stop` every 10 turns because
`SessionEnd` is unreliable, and the git gates in the detached child because
`git status` is a spawn and slow on a large repository.

## Decision

### Entries, versions and what an approval binds

A runnable entry is a named hook (`handoff`, unique per user) that runs a
command. Its content is a version: event, argv, gates, declared outputs,
timeout, caps, and its files, each a `path` and the SHA-256 of its bytes. The
version hash is the SHA-256 of the canonical JSON of all of those, files
sorted by path. Versions are append-only, like `skill_versions`.

An approval is an append-only event naming one version hash. An entry runs its
latest approved version that has not been revoked. A new proposal never
replaces what runs: the previous approved version keeps running until the new
one is approved, and a rejected or expired proposal leaves it running.

Tables: `hook_runnables` (user, name, created_at, disabled_at),
`hook_runnable_versions` (version hash, runnable, the content above,
provenance as every concept records it, proposed_at, expires_at), and
`hook_runnable_decisions` (version hash, `approved` | `rejected` | `revoked` |
`suspended`, credential id, at, reason). The text entries stay in the
`hook_configs` document; runnable entries are not in it, because the document
is edited field by field by agents under `config:write`, and a runnable entry
must never be.

### Agents propose

`propose_hook` (MCP, `config:write`) stores a pending version. It takes the
entry name, the content, and the files inline as UTF-8 text: at most 20 files,
64 KiB each, 256 KiB in all. Scripts are text, and inline content keeps one
call where `upload_asset` needs a call and a PUT (ADR-0003: steps of one
protocol stay behind one tool). Binary files are refused. The result names the
version hash and says that nothing runs until the owner approves it in the
console, with the approval page's URL.

A pending version never runs and is never in the manifest. It expires after 7
days: reads treat `expires_at < now` as expired, and the existing scheduled
maintenance deletes its unreferenced files.

A version's state is derived, never stored: the latest decision made at or
after its `proposed_at`, and with none, pending until `expires_at`, then
expired. Proposing content whose hash already exists is answered from what is
there when that version runs or waits. When it was rejected, revoked,
suspended or expired, the proposal renews the version's `proposed_at` and
`expires_at` (and its provenance and stored file ids) and leaves the content
columns alone, so the same hash is pending again and the earlier decision no
longer counts. `listRunnables` and `proposeRunnable` in
`app/concepts/hook-runnables.ts`.

`edit_hook` refuses runnable entries, and `list_hooks` lists them with their
state (approved hash, pending hash, last run). Turning an entry off or revoking
an approval happens in the console under the session alone: removing what can
run never needs proof that a person asked.

### The owner approves, with a passkey

The console's approval page for a version shows every file in full and a diff
against the last approved version, with argv, gates and outputs, never the
proposing agent's description of them. It flags, without blocking: network
calls (`curl`, `wget`, `fetch(`, `nc`, `ssh`), a download piped to a shell,
reads of `~/.ssh`, `~/.aws`, `~/.config/*/`, `.env`, keychain and token files,
writes outside the declared outputs, and `sudo`.

Approve needs the console session and a WebAuthn assertion with user
verification (`uv` set), made at that moment. The challenge is
`SHA-256(server nonce ‖ version hash)`, single use, valid for 5 minutes, so
the assertion is bound to exactly the content on the page; a version changed
between page load and approval fails the check. No bearer token and no OAuth
grant reaches the approve route. The decision row records the credential id.

Passkeys are registered on the account page. The first needs a console sign-in
younger than 5 minutes. Each later one needs a user-verified assertion from an
existing passkey. A new passkey can approve at once; holding it back for 24 hours
was rejected by the owner, because it slows the owner's own second device as
much as an agent's. Every passkey shows on the account page with its creation
time and last use, and the startup brief names one added in the last 7 days.
A virtual authenticator added over the Chrome DevTools Protocol can satisfy
`uv` with no person present, so user verification proves a person only when
the browser is not under CDP control. The bootstrap rule and the brief line
are what keep a passkey an agent added from going unnoticed; signed manifests
(below) are the fuller answer.

### Delivery: `hooks:exec` and the manifest

A new scope, `hooks:exec`, reads the manifest and posts run reports. It is
stored in `bearer_token_grants` like every scope after the first seven, so no
migration. It is never part of the whole-vocabulary grant `consentGrant()`
gives a client that names nothing beyond `search:read`; a client gets it only
by naming it, and the consent page says it lets the client run the owner's
approved hooks. `valise login` names it. A console-minted bearer holds it when
minted with it. A `hooks:exec` token cannot propose or approve, and a token
that can propose (`config:write`) cannot read the manifest, so neither leak
alone gets unapproved code onto a machine.

`GET /hooks/manifest` answers the approved, enabled entries: name, version
hash, event, argv, gates, outputs, timeout, caps, today's reported cost and
run count across machines, and per file `path`, `sha256`, size and a download
URL. The URL is the ADR-0015 asset download capability, an HMAC under
`TOKEN_PEPPER` scoped to one asset, valid for 10 minutes. `POST /hooks/runs`
takes a run report. Both sit behind the OAuth provider beside `/mcp`, like
`/mcp/transcripts` (ADR-0022), and record their calls.

### The runner

`valise-hook.mjs` stays the plugin's command hook. For runnable entries:

SessionStart prints what it prints today and spawns a detached sync. The sync
fetches the manifest once, downloads only files missing from
`~/.cache/valise/hooks/<sha256>/`, verifies each hash, and writes the resolved
manifest to `~/.cache/valise/hooks/manifest.json` with a rename. A file whose
hash does not match is deleted and its entry left out. The session never waits
on the network; on a fresh VM the first Stop may find no cache yet, and that
entry runs from the next one.

Stop reads the cached manifest and nothing else: no network, no downloads, no
spawn for gates. It evaluates the gates that need only files the runner
already reads: `min_context_tokens` (the latest model call's input plus cache
tokens, from the transcript's last 400 lines, as the handoff script does),
`every_turns` (the existing per-session counter), `cooldown_minutes` (a state
file per entry and repo), and the daily caps. It spawns each due entry
detached, with `SIGHUP` ignored, and exits. Target: under 50 ms with a warm
cache.

The detached child does what needs a spawn. It evaluates `git_repo_only` and
`changed_since_last_run` (HEAD, or the set of dirty files, against what it
recorded at the entry's last run in this repo), takes the lock for the entry
and repo (a directory under `~/.cache/valise/hooks/locks/`, stale after the
entry's timeout), and runs argv with the hook's stdin payload on its stdin,
the repo root as cwd, and `VALISE_HOOK_RUN=1`, `VALISE_HOOK_ENTRY` and
`VALISE_HOOK_REPORT` (a file path) in the environment. An argv element
`./<path>` naming one of the entry's files is rewritten to the cached path.
The runner exits at once when it sees `VALISE_HOOK_RUN=1`, so a hook's own
`claude -p` cannot recurse into it. It kills the run at its timeout (default
600 s, at most 1,800 s).

Runnable entries never make noise. The runner prints nothing for them, exits
0, and never answers `decision: block`; `capture-nudge` stays the only
blocking Stop text. A failure goes to `~/.cache/valise/hooks/runs.log` and to
`POST /hooks/runs`, and the next session's brief names it.

Events in this release: `SessionStart`, `Stop` and `SessionEnd`. `SessionEnd`
fires only when a session exits cleanly; a closed terminal, a crash or a VM
torn down skips it. So nothing depends on it alone: an entry that must run
before the session is lost runs on `Stop` with `every_turns`, and may also run
on `SessionEnd` as a last pass when that fires. `PostToolUseFailure` stays text
only: a runnable entry there would spawn a process per failed command, and no
entry needs it yet.

### Outputs and tracked files

An entry declares the paths it writes, relative to the repo root. Before the
run the child refuses one that is neither under `.git/` nor ignored
(`git check-ignore`). After the run it compares `git status --porcelain` for
tracked files with the state before; a tracked file that changed is a
violation. The child reports it, and the server records a `suspended` decision
on that version, so it stops running on every machine until the owner approves
it again. The child does not undo the change. A hook never changes a tracked
file, and a hook that does stops being a hook.

### Cost and caps

An entry reports its own cost by writing JSON to `$VALISE_HOOK_REPORT`:
`{ "cost_usd": 0.0042, "result": "HANDOFF.md written" }`. A `claude -p
--output-format json` run's `total_cost_usd` is the figure. A run that reports
nothing is unpriced and still counts against the run cap.

Each version declares `daily_cap_usd` (default 0.50) and `max_runs_per_day`
(default 20). The runner enforces both from its own ledger plus the manifest's
cross-machine figures as of the last sync; two machines can each start one run
past the cap before either syncs again, and that overshoot is accepted.

Reports go to a `hook_runs` table (user, runnable, version hash, machine,
session, repo, started_at, duration, outcome, cost, result up to 2 KiB), on the
tenant's database, kept 90 days. They do not go into `spend_daily`:
`docs/design/spend.md` estimates what Valise spends at list price, and a
hook's model call is paid by the owner's own Anthropic account. Mixing the two
would make the admin's total wrong in both directions. The entry's console page
shows its runs, cost per day and the caps.

### Results in the brief

The startup brief gains three lines when they apply: versions awaiting
approval ("1 hook awaiting approval"), the latest result of each entry for this
project since the last brief ("HANDOFF.md written 09:12 from session X"), and
failures and suspensions since then.

### Credentials on each kind of machine

On a Mac, the Valise CLI's sign-in in `~/.config/valise/cli.json` gains
`hooks:exec`, and `valise hooks run <event>` does the sync and the detached
run. `valise-hook.mjs` delegates to it when `valise` is on PATH, so OAuth
refresh lives in one program. On a cloud VM, a `VALISE_TOKEN` environment
secret is a console-minted bearer with `hooks:exec`, plus `transcripts:write`
when the transcript entry is enabled.

The plugin reaches a cloud session through the repository's
`.claude/settings.json` (the marketplace and the enabled plugin). Nobody has
run that; the cloud setup is documented only after a cloud session has been
seen loading the plugin and running its SessionStart hook.

A cloud VM is discarded, so its handoff goes up as the run report's `result`
and the brief shows it; locally the handoff stays `HANDOFF.md` for the Herdr
`handoff-md` pane. The `valise watch` LaunchAgent is macOS and login-scoped,
so a VM instead runs an entry that uploads the session,
`valise import --session <transcript_path>`, on `Stop` with `every_turns: 10`
and again on `SessionEnd`. Repeating it is safe: `/mcp/transcripts` checks the
turns it already holds hash by hash and appends only the rest (ADR-0022), so
each upload sends what is new since the last one. A VM discarded mid-session
loses at most the last nine turns.

### Hook files as assets

A hook file is an ADR-0015 asset with a new nullable `purpose` column set to
`hook`. Such an asset has no search projection, is not listed in Library, is
not reachable through `fetch` or `get_asset_download` by an agent, and is not
subject to expiry while a version references it. It inherits what makes assets
the right store: an immutable object, a verified SHA-256, owner scoping, and
the download capability the manifest hands out. Assets with `purpose` null are
unchanged.

A hook asset has no `expires_at`. One file is stored per distinct content per
user and shared by every version that names it. `cleanupLibrary` purges a hook
asset once no version names it that was ever approved or is pending and
unexpired, and nothing has touched it for 24 hours, so a proposal still landing
keeps its files. Every asset read outside `app/concepts/hook-runnables.ts`
carries `purpose IS NULL`, including the projection's own `SELECT`, so a hook
file cannot reach search even through a write path that forgets.

### Later: signed manifests

Against a compromised server, the owner signs each approval with a key the
server never holds, and the runner refuses any entry whose signature does not
verify against a public key pinned on the machine (`VALISE_HOOKS_PUBKEY`, or a
file beside `cli.json`). Not built in this release.
`todo:tdo_8b2b151a-369f-49cc-9cd5-18bec4589437`.

## Consequences

Gained: a fresh machine gets the owner's hooks from one sign-in; agents can
write hooks without being able to run them; what runs is exactly what the owner
saw, by hash; Stop stays silent and makes no network call.

Given up: a hook script is no longer changed by editing a file on the machine;
it goes through a proposal and an approval. The owner needs a passkey before
the first approval. A cross-machine cap can be overshot by one run per machine.

Harder: the console gains its first WebAuthn ceremony and its first approval
flow, with its own interaction contract. Codex runs plugin command hooks only
when it trusts the plugin, so runnable entries reach Claude Code first. The
approval page's risk flags are pattern matches, a reading aid and not a
sandbox; the owner's reading is the control.

## Amendments

- 2026-11-25, delivery as built. To-do
  todo:tdo_03dd41f4-425d-4525-a94b-eedbe2c5c1f7.
  - The two routes are `GET /mcp/hooks/manifest` and `POST /mcp/hooks/runs`,
    not `/hooks/...`. They sit under `/mcp` beside `/mcp/transcripts`, so the
    OAuth provider's API routes share one prefix, and nothing the provider
    owns sits under the console's `/hooks` page. `workers/hooks.ts`.
  - Hook file URLs are `GET /hook-files/{asset id}?expires=&signature=`,
    signed for 10 minutes under the signature domain `hook-file:`, which
    differs from the ADR-0015 download's `asset-download:`. That route
    serves only `purpose = 'hook'` assets, and `/downloads/{id}` still serves
    only `purpose IS NULL`. A hook-file signature cannot fetch a library
    file, and an asset download signature cannot fetch a hook file. The
    response carries `x-valise-sha256`. The runner still checks the hash of
    what it received.
  - `today` in each manifest entry is the reported cost and run count since
    00:00 UTC, across machines.
  - A run report is `{ run_id, name, version_hash, machine, session, repo,
    started_at, duration_ms, outcome, cost_usd, result }`, and `outcome` is
    one of `ok`, `failed`, `timeout`, `violation`. `run_id` is the runner's
    own id, and `(user_id, run_id)` is the key, so a resent report is one
    row and answers `recorded: false`. `result` is cut to 2 KiB of UTF-8. A
    report naming a version that is not that entry's answers 404.
  - A `violation` report records a `suspended` decision only when the
    version is the approved one, and only in the batch that inserted the
    run, so a resent report never suspends twice. Suspending only ever
    removes what runs.
  - `hook_runs` is migration 0069. It is in `OMITTED` in
    `scripts/recovery-policy.mjs`, like `mcp_calls`: a restore loses at most
    the day's cap counts, and any suspension a report caused is a decision
    row, which is backed up. `trimActivity` deletes rows older than 90 days.
  - Both routes record their call in `mcp_calls` through `observeCall`, as
    method `hooks/manifest` or `hooks/runs` with required scope
    `hooks:exec`. A machine fetching approved code shows in the logs tab
    beside the agent that proposed it.
  - Not in this change: the brief's results and failures lines, the console
    view of runs, and the runner itself.
- 2026-11-29, the runner as built. To-do
  todo:tdo_53df63d8-34be-414a-a7cc-b1e2b1eb5230.
  - The runner is `clients/valise/scripts/valise-runner.mjs`, beside
    `valise-hook.mjs`, which loads it on `SessionStart`, and on `Stop` and
    `SessionEnd` only when a cached manifest exists. Measured on 2026-11-29
    at a load average of 15 to 30: loading it took 21 ms, a `dispatch` with
    no entry due 0.06 ms, and one that spawns a due entry 4 ms.
  - Credentials: the runner stays in the plugin's script on every kind of
    machine, and the CLI keeps only the OAuth refresh. `valise hooks token`
    prints a live access token as JSON, and the runner's detached processes
    call it. There is no `valise hooks run <event>`: a second copy of the
    runner in the CLI would be a second set of rules to keep equal.
    `VALISE_TOKEN` comes first when set, with `VALISE_ORIGIN` and
    `VALISE_DEVICE`. The CLI's sign-in now names `hooks:exec`, so a machine
    signed in before this change runs nothing until `valise login` is run
    again; `valise hooks token` refuses the older grant and says so, and the
    runner logs it.
  - The cache is `~/.cache/valise/hooks/` (`$XDG_CACHE_HOME`, or
    `VALISE_HOOKS_CACHE`). A file is `<sha256>/<name>`, mode 0755, under
    the name it was proposed with, so an interpreter that reads the
    extension still sees it. `manifest.json`, `state/` (last start and
    fingerprint per entry and repository), `locks/`, `ledger/<UTC day>.jsonl`,
    `outbox/` and `runs.log` (rotated at 1 MiB) sit beside them. A file no
    current entry names is deleted a day after it was last written.
  - A manifest request answered 401 or 403 deletes the cached manifest: a
    machine Valise no longer accepts runs nothing it cached. Any other
    failure keeps the cached manifest.
  - The sync and `SessionStart` entries run on `startup`, `clear` and
    `resume`, not on `compact`, which is not a new session.
  - A broken `~/.valise/config.json` still fails the text entries as before,
    and no longer stops runnable entries, which do not read it.
  - `every_turns` fires on the first stop and every Nth, the cadence text
    entries have. A cooldown counts per entry and repository root, found by
    walking up to a `.git` without running git, or per directory outside a
    repository. A `daily_cap_usd` of 0 lets unpriced runs through and stops
    the entry once a run reports a cost.
  - A run that starts is reported; one a git gate or the lock skips is not.
    `repo` in a report is the project name the startup brief uses
    (`.valise.json`, else the `origin` remote's name), else the directory's
    name, never a path. A report that cannot be sent waits in `outbox/`, and
    the next sync sends it; one older than 6 days is dropped, because Valise
    refuses reports over a week old.
  - The tracked-file check compares `git status --porcelain
    --untracked-files=no` before and after the run, as decided. It cannot
    tell a hook's change from one the session made while the hook ran. That
    is an open question in `docs/adr/README.md`.
- 2026-11-29, the CLI's part. To-do
  todo:tdo_72864b6d-e094-48ad-9f03-611b369a34fb.
  - `valise login` names `hooks:exec`; the sign-in stays in
    `~/.config/valise/cli.json`. Shipped with the runner (#24).
  - `valise hooks run <event>` is not built, as the amendment above decided.
    `valise hooks token` is the CLI's whole part, and the runner calls it
    when no `VALISE_TOKEN` is set and `valise` is on PATH (or `VALISE_CLI`
    names it). The runner's tests now drive the real CLI that way: a sync
    with its token, a refresh of an expiring token kept in `cli.json`, a run
    reported under the CLI's device name, and a sign-in from before
    `hooks:exec` that fetches nothing and logs that `valise login` is needed.
  - `VALISE_TOKEN` is minted on Connections like any bearer, ticking
    `hooks:exec`, plus `transcripts:write` once the transcript entry exists.
    The manifest and run endpoints already accept such a bearer.
    Connections now says that an OAuth client holds what it asked for, and
    that a connector asking only for `search:read` gets every scope except
    `hooks:exec` and `telemetry:write`.
- 2026-11-29, the approval page's interaction contract, recorded before the
  screen was built. To-do todo:tdo_a98f12e2-b3a7-4398-83ea-6cb69f8f68e0.
  - User job: decide whether one proposed version may run on every machine
    the owner signs in from, from what the version contains rather than
    what the proposing agent says about it, and approve it with a passkey,
    so that a browser an agent drives cannot approve with the console
    session alone.
  - Ways in: the `approve_url` that `propose_hook` returns,
    `/hooks?runnable=<name>`; the Runnable hooks list on `/hooks`; and the
    startup brief, which names each entry awaiting approval.
  - Default populated view, `/hooks`: a Runnable hooks section above the
    text entries, one row per entry. Each row shows the name, the event, and
    one state line. Examples: "Runs 3f9c2a1, approved 2 days ago". "Waiting
    for approval: proposed by Claude Code 2 hours ago, expires in 6 days".
    "Nothing runs". The whole row opens the review (P13). With no entries,
    the section says that an agent proposes one with `propose_hook` and that
    it waits here.
  - The review, `/hooks?runnable=<name>` (P3), replaces the list, with a
    link back to all hooks. It reviews the entry's newest pending version,
    or else a suspended one awaiting re-approval, or else what runs. From
    the top:
    - the state, the short version hash, who proposed it (agent, client),
      when, and when it expires
    - the risk flags: each flag's kind, file and line, introduced as
      pattern matches that point the reading, not a verdict
    - what it runs: event, argv, gates, outputs, timeout, daily cap and
      daily run cap, each with old → new when it differs from the version
      that runs now
    - a per-file diff against the last approved version, then every file
      in full with line numbers, flagged lines marked
    - the decision buttons, after the content the owner is deciding on
  - Primary action: "Approve with passkey". It asks the server for a
    challenge bound to the version hash on the page. The browser then asks
    for a passkey with user verification, and the server verifies the
    signature before it appends `approved` with the credential id. The
    first approval of a new version makes it run. The version that ran
    before stays approved underneath it.
  - Secondary actions, under the session alone, because each only removes
    what runs or what waits. Reject a pending version. Revoke the version
    that runs; its button says which earlier approved version runs after,
    or that nothing will. Approving again is the reversal of both (P12).
  - Disclosed secondary details: the full version hash, each file's SHA-256
    and size, the proposing session id, the hash of the version it is
    compared with, and the entry's last ten versions with state and date.
  - Failure states:
    - No passkey: Approve is replaced by a link to the Passkeys section on
      Account.
    - Scripting off, or a browser without WebAuthn: a sentence says
      approving needs a passkey, which needs both. Reject and Revoke stay
      plain forms.
    - The passkey prompt is closed or times out: "Nothing was approved",
      and the button is ready again.
    - The challenge is past its 5 minutes or already used, the signature
      does not verify, or the passkey is not one of the owner's: refused
      with the reason, and nothing is approved.
    - The version stopped waiting between page load and approval (decided
      elsewhere, expired, or superseded by a newer proposal): refused, and
      the page shows the current state.
    - An expired version: shows when it expired and that the agent proposes
      it again; no Approve.
    - A file that cannot be read from storage: shown as unreadable, and the
      version cannot be approved.
    - An unknown name: "No runnable hook named …".
  - Passkeys, on Account:
    - A Passkeys card lists each passkey with its name, creation time and
      last use, and a Remove button (session alone).
    - "Add a passkey" registers the first one only when the console
      sign-in is younger than 5 minutes; otherwise it says to sign out and
      in again.
    - With one already, the browser first asks for an existing passkey and
      then creates the new one.
  - The startup brief names the entries awaiting approval ("1 hook awaiting
    approval in the console: handoff"), and any passkey added in the last 7
    days with its date. Both lines lead the brief, so the length cut never
    drops them.
  - Loading budget:
    - The review reads one entry: one D1 batch, then the files of at most
      two versions from R2, at most 40 objects and 512 KiB.
    - Each file's diff is the console's LCS line diff, capped at 4,000,000
      cells.
    - Server render under 1 s for a 20-file version. The approve round
      trips (challenge, then verification) take under 500 ms of server
      time, not counting the person at the passkey prompt.
    - Files scroll sideways inside their own block; the page never
      scrolls sideways at 390 px.
  - Evidence boundary:
    - A Playwright walkthrough at 1280 and 390 px wide seeds a realistic
      entry: a handoff script, then a second version that adds a `curl`
      call. It approves both through a Chrome DevTools Protocol virtual
      authenticator, and covers reject, revoke and the no-script path.
    - That proves the ceremony, the binding and the layout. It does not
      prove a person was present: a virtual authenticator satisfies `uv`,
      as the Context says.
    - It does not cover a platform authenticator (Touch ID, a phone). The
      owner's first real approval in production is that check. Agents read
      production and never approve there.
- 2026-11-30, run reports in the console and the brief: the interaction
  contract, recorded before the screen. To-do
  todo:tdo_d0bb6de9-3ebe-499c-be76-087320ef441c.
  - Already built: the detached run posts its report (#24 to the endpoint
    of #11). The runner enforces each entry's `daily_cap_usd` and
    `max_runs_per_day` from the manifest's `today` plus its local ledger.
    `hook_runs` keeps every report for 90 days.
  - User job, console: see whether an entry did its job, what it cost and
    how close it is to its caps, without reading a machine's `runs.log`.
  - User job, brief: a new session learns what the hooks produced and what
    broke since the last day, without the owner relaying it. That includes
    a cloud VM's handoff, which exists nowhere else.
  - The view: a Runs section on the entry's review page
    (`/hooks?runnable=<name>`), between the decision and the history. Its
    first line is today's use against the caps, in UTC, across machines:
    "Today: $0.0042 of $0.50, 3 of 20 runs". Under it, for the last 7 days
    with runs, a table of day, runs, failures and cost. Then the last 20
    runs, newest first, each with:
    - time
    - machine
    - repository
    - outcome
    - duration
    - cost
    - result
    
    Results longer than 160 characters show their start, and the full text
    opens in place (`<details>`). A failed, timed-out or violating run is
    marked. With no runs, the section says that runs appear here once a
    machine with the entry runs it. Read-only, so no failure states beyond
    an empty table. The page never scrolls sideways at 390 px: the table
    scrolls in its own block.
  - The brief: after the approval and passkey lines, and still ahead of the
    length cut, it shows three kinds of line:
    - Results: each entry's latest `ok` run with a result in this project
      (the report's `repo`, which is the brief's project name) in the last
      24 hours. For example, "handoff: HANDOFF.md written (09:12 UTC,
      session 1a2b3c4d, on dumky-mbp)". A result is cut to 400 characters,
      and the line says the console holds the rest.
    - Failures: the last three `failed`, `timeout` or `violation` runs in
      this project in the same window, with machine, time and the start of
      the result.
    - Suspensions: every entry suspended in the window, in any project,
      because a suspension stops it on every machine.
    
    With no project, results and failures are not filtered by project.
  - "Since the last brief" is read as the brief's own 24-hour window.
    Valise does not record when each machine last read a brief, and a
    repeat inside a day costs at most three short lines.
  - Loading budget: two indexed reads on `hook_runs`
    (`hook_runs_runnable`) for the page, bounded to 7 days and 20 rows. The
    brief adds two bounded reads and at most about 2 KB of text.
  - Evidence boundary: the Playwright walkthrough at 1280 and 390 px seeds
    reports into `hook_runs` (ok, failed, a long result, two days). Worker
    tests check the brief's lines, the project filter, the cut, and the
    suspension line. Reports from real machines in production are the
    owner's to observe.
- 2026-11-30, the standard handoff entry, and its contract, recorded before
  the control was built. To-do
  todo:tdo_5b17f0ff-e438-4b8a-b418-7c046feb7673.
  - The entry is `handoff`, on `Stop`. Its argv is `["node",
    "./handoff.mjs"]`, and its one file is `app/hooks/standard/handoff.mjs`,
    a port of `handoff-on-stop.sh` from dumkydewilde/tools #107.
    - Gates: `min_context_tokens: 120000`, `changed_since_last_run`,
      `git_repo_only`.
    - Outputs: `HANDOFF.md`. Timeout 300 s, daily cap $0.50, 20 runs a day.
  - What the original did itself, the runner now does: the git and context
    gates, the per-repository lock, detaching, ignoring SIGHUP and the
    recursion guard. The script keeps the rest:
    - skip a stop that follows a blocked stop (`stop_hook_active`)
    - condense the transcript (user and assistant text, tool calls, tool
      errors; tool output dropped; the last 200,000 characters)
    - gather the git state
    - run `claude -p --model haiku --output-format json` with no settings,
      tools or MCP servers
    - write the scripted header and the model's Markdown
    - report `total_cost_usd` as the run's cost
    
    It is Node rather than bash, so it needs no `jq` and no BSD or GNU
    `date` and `stat`. `HANDOFF_MODEL` still picks the model.
  - Locally it writes `HANDOFF.md` at the repository root, through a temp
    file under `.git`, for the Herdr `handoff-md` pane. Its result is
    "HANDOFF.md written, N lines".
  - On a cloud VM (`CLAUDE_CODE_REMOTE=true`) it writes no file. The
    handoff, asked for in under 1,800 characters and cut to 2,000, is the
    run's result. It reaches the next session through the brief.
  - The brief therefore shows the newest result in the session's project
    whole, up to the 2 KiB the server keeps. Other results stay cut to 400
    characters. A local result is one line, so only a cloud handoff is ever
    long.
  - The runner still refuses a declared output that git neither ignores nor
    keeps under `.git/`. On a cloud VM without a global ignore for
    `HANDOFF.md`, the repository must list it in `.gitignore`; otherwise
    the run is refused and the brief names the failure. Whether the runner
    should add such an output to `.git/info/exclude` itself, as the
    original script did, is the owner's decision. It is asked, not taken.
  - Getting it: when no entry is named `handoff`, the Runnable hooks section
    on `/hooks` offers "Propose the standard handoff hook". It is a form
    under the session alone, because it only proposes. It stores the
    version as the console's proposal and opens its review. Approval is the
    passkey flow, as for any proposal.
    - With scripting off, it is the same form.
    - Its failure states are those of `propose_hook`. When an entry named
      `handoff` exists, the control is not shown.
  - Evidence boundary:
    - The script is run by the real runner against a scratch repository,
      with a stand-in `claude` on PATH, locally and as a cloud VM.
    - A worker test checks that the console's proposal carries the file
      byte for byte.
    - A Playwright walkthrough at 1280 and 390 px proposes the entry and
      lands on its review.
    - A real `claude -p` run and its cost are the owner's first session
      after approving it.
- 2026-11-30, the runnable-hooks skill. To-do
  todo:tdo_dccdec53-f9f9-46fa-922c-cd2fb009ed87.
  - `skills/runnable-hooks/SKILL.md` is the second built-in skill, synced
    into every account like `capture-this`. Agents reach it as
    `skill_runnable-hooks`, and `propose_hook`'s description points to it.
  - It covers:
    - what runs and where (stdin, the environment, argv rewriting)
    - that each file is cached alone, so one file cannot import another
    - the events and when each fires
    - the gates
    - the no-noise rules
    - outputs and suspension
    - the report and the caps
    - proposing, and the owner's passkey approval
    - the handoff entry as its worked example
  - `test/mcp/runnable-hooks-skill.worker.test.ts` fails when the skill's
    example stops matching the shipped entry, or when a limit it states
    moves in code.
  - This repository's `.gitignore` now lists `HANDOFF.md`, so the handoff
    entry is accepted on a cloud VM working on valise itself.
- 2026-11-30, the cloud VM journey: transcript upload entries, their offer
  on /hooks, and the cloud setup, recorded before the control was built.
  To-do todo:tdo_7d3019ef-3274-4b29-94ab-075c92adb1e1.
  - Two standard entries share one script:
    - `transcript-upload` on `Stop` with `every_turns: 10`
    - `transcript-upload-end` on `SessionEnd`, the last pass when a clean
      exit fires it
    
    Both run `["node", "./transcript-upload.mjs"]`. Outputs: none. Timeout
    120 s, cap $0, 200 runs a day. A run is an upload and costs nothing at
    list price.
  - The script is generated. `scripts/build-standard-hooks.mjs` bundles
    `app/hooks/standard/transcript-upload.src.mjs` with the CLI's own
    `distill.mjs`, `sync.mjs` and `repoName`, unminified, into one file:
    `transcript-upload.mjs`. Each hook file is cached alone, so it cannot
    import the CLI. A test fails when the committed bundle differs from a
    fresh build. One distiller and one resume protocol serve the CLI and
    the VM, so the server's turn hashes agree with both.
  - It uploads only where `VALISE_TOKEN` is set, which is a cloud VM. On a
    laptop it returns at once, because `valise watch` sends sessions there.
    - It reads the payload's `transcript_path` and distils it as
      `claude-code`.
    - It sends it with the CLI's resume handshake (`pushTurns`), with device
      `VALISE_DEVICE` or the host name, and project from `repoName`.
    - Its result is "N new turns sent (M in Valise)", or "held already".
    - Repeating it is safe (ADR-0022).
  - The token needs `transcripts:write`, besides `hooks:exec` for the
    runner: one console-minted bearer with both.
  - Getting them: the offer on `/hooks` from the handoff amendment becomes a
    "Standard hooks" list.
    - Each standard entry not present by name shows one line on what it
      does and a Propose button. The upload pair is one row, which proposes
      both.
    - Same form, same landing on the review (for the pair, on
      `transcript-upload`), same passkey approval for each version.
    - With scripting off, the same form.
  - Cloud setup is written down in `docs/operations/cloud-vm.md` and marked
    unverified. The Context's rule stands: nobody has seen a cloud session
    load the plugin from a repository's `.claude/settings.json`. The
    document gives the owner the exact steps and what each should show.
    Its "unverified" banner is removed only after those steps pass.
  - Evidence boundary:
    - The bundle is run against a stand-in Valise over HTTP, with a real
      Claude Code transcript fixture: first upload, a repeat that sends
      nothing, an appended turn, the laptop no-op, and a refusal.
    - Through the real runner from a manifest.
    - A Playwright walkthrough at 1280 and 390 px proposes the pair.
    - A real cloud session is the owner's.
  - Correction, from Claude Code's documentation on 2026-11-30: a cloud
    session does not add the marketplaces a repository's
    `.claude/settings.json` lists, because that needs the workspace trust
    dialog it never shows. The route under "Credentials on each kind of
    machine" therefore does not work. The documented route is the claude.ai
    account's plugins (claude.ai/customize/plugins), which sync to cloud
    sessions. `docs/operations/cloud-vm.md` follows it and stays marked
    unverified until the owner's check passes. Two other things are not
    documented: whether `claude` is on a cloud VM's PATH, which the cloud
    handoff needs, and whether SessionEnd fires there.
- 2026-12-08, a cloud session writes to Valise with the plugin alone
  (todo:tdo_ba8463e5-be80-4665-8de6-bf5295d6383a). The marketplace
  installs `clients/valise` only, so a cloud session had no CLI and its
  connector no sign-in it could finish. Plugin 0.14.0:
  - `scripts/valise-headers.mjs` prints `Authorization: Bearer
    $VALISE_TOKEN` when the variable is set. Claude Code's documentation
    says a helper's `Authorization` header replaces OAuth for the server.
    Elsewhere nothing changes; `VALISE_TOKEN` already marks a cloud VM.
  - The CLI is bundled into the plugin as `cli/valise` by
    `scripts/build-plugin-cli.mjs`, committed and checked fresh by
    `test/clients/plugin-cli.test.ts`. SessionStart appends `cli/` to PATH
    through `CLAUDE_ENV_FILE`, after what is there, so an installed `valise`
    wins, and restores the file's executable bit. Not `bin/`: Claude Code
    would add that to PATH itself, but claude.ai and Cowork do not install a
    plugin that has one, and cloud sessions get the plugin from claude.ai.
  - A plugin skill, `valise-interfaces`, says which interface fits which
    job: the MCP tools in the conversation, the CLI for files and scripts,
    the console, the Mac app.
  One token now serves the hooks, the connector and the CLI, so it needs
  the write scopes beside `hooks:exec` and `transcripts:write`.
  Unverified on a real VM: whether `VALISE_TOKEN` reaches a plugin's
  helper (the documentation strips unnamed "credential variables"),
  whether `CLAUDE_ENV_FILE` is honoured there, and whether synced plugin
  skills load there. `docs/operations/cloud-vm.md`, step 5, checks each.
  Owner request of 2026-12-08.
