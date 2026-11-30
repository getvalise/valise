# Legal pages

`/privacy`, `/terms` and `/support` on app.valise.run are the public documents
the Chrome Web Store, Anthropic's directory and OpenAI's directory link to
(`chrome-web-store.md`, `claude-plugin-directory.md`,
`openai-plugin-directory.md`). The routes are `app/routes/privacy.tsx`,
`terms.tsx` and `support.tsx`; the layout and the owner placeholder are
`app/features/legal/legal-page.tsx`. They replace the getvalise.dev pages the
to-dos first named: the Worker already serves app.valise.run, so the pages
ship and deploy with the code they describe.

## Interaction contract

- User job: a store reviewer, a directory user or a member reads what Valise
  collects, why, who receives it and how long it is kept, the terms of use,
  and how to get help, without an account.
- Default view: one document in a single 46rem card on the sand ground,
  without the console frame. Eyebrow "Valise" linking home, the title, a
  one-line lede, "Last updated", then sections under hairlines. Tables in
  the privacy policy stack into labelled cells below 48rem.
- Primary action: none; it is a document. The footer of each page and of the
  sign-in and invite forms links Privacy, Terms and Support, the current one
  marked.
- Disclosed secondary details: none. Each page is complete as served.
- Failure states: none of its own. The routes have no loader and read no
  session, so a signed-out request gets 200, never a redirect to `/login`.
  The root loader's identity read is the only database read.
- Loading budget: the root loader only; the text is static.
- Evidence boundary: `test/ui/legal-pages.spec.ts` opens each page from the
  sign-in footer at 1280 and 390 px signed out, checks the titles, the
  current-page mark, no sideways scroll, the Limited Use statement and the
  five named recipients, and renders all three without scripting.
  `scripts/smoke.sh` checks the three answer 200 on a deployed origin and
  that `/privacy` carries the Limited Use statement.

## Placeholders

Facts only the owner can give are written `<Owner>…</Owner>` and render as a
red bracketed `[OWNER: …]`. `grep -rn "<Owner>" app` lists them. Fill every
one before merging: effective date, legal entity, postal address, contact
email, governing law, courts with jurisdiction.

## Where each claim comes from

A change to any of these files changes what the policy may say. Update the
page in the same pull request.

| Claim | Source |
|---|---|
| Hosted on Cloudflare Workers; D1, R2, Workers KV, Durable Objects, Vectorize, Workers AI; Worker logs on | `wrangler.jsonc` (`d1_databases`, `r2_buckets`, `kv_namespaces`, `durable_objects`, `vectorize`, `ai`, `observability`) |
| Account: email, display name, password hash, Google-verified email, passkeys, invite | `app/routes/join.tsx`, `app/lib/password.server.ts`, `app/lib/google.server.ts` (scope `openid email`), `app/routes/passkeys.tsx`, ADR-0016 |
| Skill versions and memory revisions are kept; deleting a skill, memory or bookmark sets `deleted_at` or `archived_at` | AGENTS.md (append-only tables), `app/db/schema.ts` (`skills`, `memories`, `sources`), `app/concepts/sources.ts` |
| Deleting a file removes its bytes | `deleteAsset` and `purgeAsset` in `app/concepts/library.ts` |
| No console delete for to-dos or transcripts | no delete path in `app/routes/todos.tsx`, `app/routes/activity.transcripts.tsx` or `app/concepts` |
| Deleting a `users` row does not cascade to content; no self-service account deletion | `app/db/schema.ts` (one `users` cascade), ADR-0024 ("Valise has no member-removal action yet") |
| Embeddings (`@cf/baai/bge-m3`), summaries and key concepts (`SUMMARY_MODEL`) by Workers AI | `app/search/vectors.ts`, `app/concepts/summary-model.ts`, `app/concepts/source-enrichment.ts`, `app/concepts/asset-processing.ts` |
| Access token 1 h, refresh token 30 days, client registration 90 days | `workers/oauth.ts` (`accessTokenTTL`, `refreshTokenTTL`, `clientRegistrationTTL`) |
| Call log: tool, arguments to 8 KB, intent, client, user agent, session name, host, outcome; 30 days | `app/concepts/activity.ts` (`McpCallRecord`, `ARGS_CAP`, `CALL_RETENTION_MS`) |
| Sign-in trail with IP and user agent; 90 days | `app/concepts/activity.ts` (`auth_events` insert, `AUTH_RETENTION_MS`) |
| Hook run reports 90 days | `app/concepts/activity.ts` (`HOOK_RUN_RETENTION_MS`) |
| Embedding volume 90 days, spend 400 days | `app/search/embedding-budget.ts` (`EMBEDDING_USAGE_RETENTION_DAYS`), `app/concepts/spend.ts` (`SPEND_RETENTION_DAYS`) |
| Session cookie 30 days | `app/lib/auth.server.ts` (`SESSION_TTL_SECONDS`) |
| Telemetry: spans without arguments, OTLP from agents under `telemetry:write`, Claude Code's email and account ids, 90-day R2 rule, removal the night after the `users` row goes | ADR-0024, `app/otel/retention.ts`, `app/auth/scopes.ts` (`NAMED_ONLY_SCOPES`) |
| MotherDuck copy of telemetry kept 90 days; a deleted member's rows removed by hand | `scripts/otel/motherduck.sql` (retention `DELETE`s at the end of each load, the per-member `DELETE` in its header); owner decision of 2026-11-30 |
| Daily backups: 7 daily and 4 weekly snapshots kept, Bucket Lock 30 days, so the oldest kept copy is about five weeks old | ADR-0019 and its amendment of 2026-11-30, `keptSnapshots()` in `app/backup/snapshot.ts`, `wrangler.jsonc` (`VALISE_BACKUP_KEEP`, `VALISE_BACKUP_WEEKLY`) |
| No analytics or advertising scripts or cookies | no tracker in `app/`, `public/`; the only cookies are `valise_session`, the short-lived `valise_google_state` during Google sign-in (`app/lib/google.server.ts`), and the console's `sidebar_state` and `valise_theme` preferences |
| Chrome extension: reads the active tab after a click, sends address and title on open, page content on a save, only to the connected endpoint, tokens in `chrome.storage.local` never synced, consent first, optional host per endpoint | `docs/operations/chrome-capture.md` ("Connect and revoke", "Disclosure and consent", "Permissions and transport"), `docs/operations/chrome-web-store.md` |
| Limited Use statement, verbatim | `docs/operations/chrome-web-store.md` ("Policy") |
| Plugin headers and the failed-command search hook | `clients/valise/README.md` ("What the connector tells Valise"), `docs/operations/claude-plugin-directory.md` |
| Transcripts: CLI only, per-project allowlist empty by default, distilled turns, no tool results, thinking or system prompts | ADR-0022 |
| TypeSafe receives the query and each candidate's title, snippet and 2 KiB of body | `app/search/jev.ts`, `app/search/rerank.ts` (`rerankText`, `RERANK_BODY_BYTES`), `wrangler.jsonc` (`VALISE_RERANK: hybrid`), ADR-0013 |
| Resend sends the verification email | `app/lib/email.server.ts`; `app/backup/monitor.ts` mails only the operator |
| Public pages open to anyone with the link | ADR-0026 |
| A bookmark's page is fetched once, robots.txt respected | `app/concepts/sources.ts`, `app/mcp/source-tools.ts` |
| Skills downloaded from skills.sh and GitHub | `app/concepts/skills-registry.ts`, `app/concepts/skills-github.ts` |
| Library export | `docs/operations/library-export.md` |
| Vulnerability reports through GitHub's private reporting; one maintainer, no response deadline | `SECURITY.md` |
| Server AGPL-3.0, clients Apache-2.0 | ADR-0021 |
| Invitation-only accounts | `app/routes/login.tsx` (`not-invited`), ADR-0016 |
| MCP rate limit and spending cap | `wrangler.jsonc` (`MCP_LIMITER`), `app/store/tenant.server.ts` (`VALISE_MEMBER_ALLOWANCE`, `VALISE_SOURCE_DAILY_USD`) |

`OPENROUTER_API_KEY` is still read into the environment
(`app/store/tenant.server.ts`) but nothing calls OpenRouter since ADR-0025
removed the nightly memory review, so the policy does not name it. Name it
again before any code sends it data.
