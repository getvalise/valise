# Valise on a cloud VM (Claude Code on the web)

> **Unverified.** Nobody has yet seen a cloud session load the Valise plugin
> and run its hooks. The steps below follow Claude Code's documentation as
> of 2026-11-30, and each says what it should show. Remove this banner only
> after the owner has run them and every check passed. ADR-0023, amendment
> of 2026-11-30.

A cloud session runs in a VM that is discarded when it ends. Nothing on the
owner's laptop is there: no `valise` CLI sign-in, no `valise watch`, and no
global git ignore. Valise reaches it through three things:

- the plugin, which brings the hook runner
- one bearer token in the environment
- three approved runnable entries:
  - `transcript-upload` and `transcript-upload-end` send the session
  - `handoff` leaves a note for the next session

## 1. Load the plugin from the claude.ai account

A repository's `.claude/settings.json` cannot do this. Cloud sessions do not
add the marketplaces a repository lists under `extraKnownMarketplaces`,
because that needs the workspace trust dialog they never show
(<https://code.claude.com/docs/en/cloud-environments.md>, "What carries over
from your setup"). A plugin enabled only in project settings shows as "isn't
installed here" and does not load. ADR-0023 assumed the repository route;
the documentation rules it out.

The documented route is the account:

1. Open <https://claude.ai/customize/plugins>.
2. Add the marketplace `getvalise/valise` and the plugin `valise@valise`.
3. Start a **new** cloud session. A running one does not pick it up.

Plugins added this way are synced to cloud sessions
(<https://code.claude.com/docs/en/plugins/loading.md>, "Synced plugins"). The
documentation states that their hooks load for terminal sessions. It does not
say so explicitly for cloud sessions, which is what this step checks.

**Check:** in the new session, `/plugin` lists `valise`. Ask Claude to run
`echo $CLAUDE_CODE_REMOTE`; it prints `true`.

## 2. Mint one token, and give the session network access to Valise

1. On the console's **Connections** page, create a bearer token named for
   the environment (for example "Cloud VM"). Tick `hooks:exec`, so the
   runner can read the approved hooks and post run reports, and
   `transcripts:write`, so the upload entries can send the session. To let
   the session write to Valise as well, tick the scopes in step 5 now.
   Copy it. It is shown once.
2. At <https://claude.ai/code>, open the environment selector and edit the
   environment:
   - **Environment variables:**

     ```
     VALISE_TOKEN=<the token>
     VALISE_DEVICE=cloud-vm
     ```

     Add `VALISE_ORIGIN=https://<host>` only for a deployment other than
     `https://app.valise.run`. Anyone who can use this environment can read
     these values.
   - **Network access:** choose Limited and add `app.valise.run` (or your
     host) under Allowed domains, or choose Full. The documentation's
     default allowlist does not list it.

**Check:** ask Claude to run
`curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $VALISE_TOKEN" https://app.valise.run/mcp/hooks/manifest`.
It prints `200`. `401` means the token is wrong, `403` means it lacks
`hooks:exec`, and a connection error means the network allowlist.

## 3. Approve the standard hooks

On the console's **Hooks** page, under Standard hooks:

1. **Propose the transcript upload hooks.** This proposes
   `transcript-upload` (on Stop, every 10 turns) and `transcript-upload-end`
   (on SessionEnd). Open each, read it, and approve it with your passkey.
   Both run one bundled script. It does nothing where `VALISE_TOKEN` is
   unset, so approving it changes nothing on a laptop, where `valise watch`
   sends sessions.
2. **Propose the standard handoff hook**, if you want it there too. On a
   cloud VM it sends its note as the run's result, which the next session's
   brief shows, instead of writing `HANDOFF.md`. Two conditions:
   - The repository must list `HANDOFF.md` in its own `.gitignore`. This
     repository does. The runner refuses an output git would track, and a
     VM has no global ignore.
   - `claude` must be on the VM's PATH. The documentation does not say that
     it is. If it is not, the run fails, and the brief names the failure.

## 4. What a working session shows

Run a cloud session of at least ten turns in a repository, then check in the
console:

- **Logs:** a `hooks/manifest` call from the session's start, under the
  token's name. This means the plugin loaded and its SessionStart hook ran
  the runner's sync.
- **Activity › Transcripts:** the session, from device `cloud-vm`, after
  the tenth turn. A clean exit (`/exit`) sends the rest. A session closed
  any other way loses at most its last nine turns.
- **Hooks › transcript-upload › Runs:** a run with a result like
  "24 new turns sent (24 in Valise)".
- **The next session's brief:** with the handoff approved, after a long
  session on that repository, "Hook results in the last day" leads with the
  note.

If none of these appear, step 1 did not load the plugin's hooks. Nothing
else here can work without them. Record what `/plugin` showed, and keep this
document marked unverified.

## 5. Write to-dos, memories, bookmarks and files from the session

From plugin 0.14.0 the session needs nothing installed for this:

- The plugin's MCP connector signs in with `VALISE_TOKEN`. Its
  `headersHelper` (`scripts/valise-headers.mjs`) sends the token as
  `Authorization`, and Claude Code then skips the OAuth sign-in, which
  cannot finish on a VM. The agent gets Valise's tools: `create_todo`,
  `save_memory`, `save_source`, `upload_asset`, `search` and the rest.
- The plugin carries the CLI, bundled as `cli/valise`. Its SessionStart hook
  adds that folder to the end of PATH through `CLAUDE_ENV_FILE`, so `valise`
  runs in the session's shell with the same token.
- The plugin's `valise-interfaces` skill tells the agent which to use: the
  tools inside the conversation, the CLI for files on disk and scripts.

Steps:

1. Tick these scopes on the token from step 2 as well. The connector and
   the CLI read the same `VALISE_TOKEN`, so it is one token:
   `todos:read todos:write memories:write sources:write assets:write`, and
   `search:read` for search.
2. For a deployment other than `https://app.valise.run`, set
   `VALISE_MCP_URL=https://<host>/mcp` beside `VALISE_ORIGIN`.
3. Start a new session and ask for, for example:

   ```sh
   valise upload notes/*.md --project notes --tag notes
   valise todo add "Review the imported notes" --project notes
   valise memory add --body-file decision.md --tag notes --type decision
   valise bookmark add https://example.com/post --notes "Why it matters."
   ```

**Check:**

- `/mcp` shows the `valise` server connected, not "needs authentication".
- `command -v valise` prints a path inside the plugin's cache.
- `valise upload` prints one JSON line per file with an `asset:ast_…` id and
  `"state":"ready"`, and the files are in the console's Library.
- A 403 names the scope the token lacks.

Three things the documentation does not settle, which this check does:

- A plugin's `headersHelper` runs "without the credential variables from
  your environment, such as `ANTHROPIC_API_KEY`". The documentation does not
  list them, so `VALISE_TOKEN` might not reach it. Then `/mcp` shows the
  server failed or needs authentication. The CLI still works.
- Whether `CLAUDE_ENV_FILE` is honoured in cloud sessions. If `valise` is not
  found, install it from a clone instead: `git clone --depth 1
  https://github.com/getvalise/valise /tmp/valise && npm install -g
  --install-links /tmp/valise/clients/valise-cli` (Node 22 or later,
  `github.com` reachable).
- Whether a synced plugin's skills load in cloud sessions. The documentation
  says so for terminal sessions only.

The folder is `cli/`, not `bin/`. Claude Code puts a plugin's `bin/` on PATH
by itself, but claude.ai and Cowork do not install a plugin that has one, and
a cloud session gets the plugin through claude.ai
(<https://code.claude.com/docs/en/plugins/manifest-reference.md>).

## Not covered

- **Sessions with several repositories, and project cloud threads.** The
  documentation says repository hooks do not run there. Whether synced
  plugin hooks do is not documented.
- **Network secrets.** The agent proxy can attach a key to requests for a
  host, keeping it out of the VM. The runner reads `VALISE_TOKEN` from the
  environment to decide that it has credentials, so this setup uses an
  environment variable.
