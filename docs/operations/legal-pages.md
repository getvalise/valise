# Legal pages

The privacy policy, terms of service and support page that the Chrome Web
Store, Anthropic's directory and OpenAI's directory link to
(`chrome-web-store.md`, `claude-plugin-directory.md`,
`openai-plugin-directory.md`) are pages of the getvalise.dev site:

- https://getvalise.dev/privacy/
- https://getvalise.dev/terms/
- https://getvalise.dev/support/

Their source is `src/pages/privacy.html`, `terms.html` and `support.html` in
the `getvalise/getvalise.dev` repository, which Workers Builds deploys from
its own `main`. They describe the hosted service at app.valise.run and the
operator, not the software, so they stay off the Worker: a Valise someone
else hosts would otherwise serve this operator's policy at its own
`/privacy`.

The sign-in and invite forms (`app/routes/login.tsx`, `app/routes/join.tsx`)
link the three under `LEGAL_ORIGIN`, set to `https://getvalise.dev` in
`wrangler.jsonc`. `legalLinks()` in `app/features/legal/legal-footer.tsx`
accepts only an https origin; unset, as in `scripts/self-host.mjs`'s
generated config and on staging, the forms show no links.
`test/ui/legal-pages.spec.ts` checks the links at 1280 and 390 px and
without scripting; `test/mcp/legal-links.worker.test.ts` checks the URLs and
the unset cases. The getvalise.dev pages are checked by that repository's
build and `npm run shots`.

## Placeholders

Facts only the owner can give are written `<mark class="owner">[OWNER: …]</mark>`
in the getvalise.dev pages and render in red. `grep -rn 'class="owner"' src`
there lists them. Fill every one before merging that pull request: effective
date, legal entity, postal address, contact email, governing law, courts
with jurisdiction.

## Owner decisions of 2026-11-30

- No self-service account deletion: the policy promises deletion by hand on
  request, with backups ageing out within about five weeks.
- MotherDuck is named as a recipient of telemetry, and its copy is kept 90
  days like the rest (`scripts/otel/motherduck.sql`).
- Minimum age 13.
- The pages live on getvalise.dev, not app.valise.run.

## Where each claim comes from

A change to any of these files changes what the policy may say. Open the
matching getvalise.dev pull request alongside it, and name it in this
repository's pull request.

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
| No analytics or advertising scripts or cookies in the console | no tracker in `app/`, `public/`; the only cookies are `valise_session`, the short-lived `valise_google_state` during Google sign-in (`app/lib/google.server.ts`), and the console's `sidebar_state` and `valise_theme` preferences |
| Chrome extension: reads the active tab after a click, sends address and title on open, page content on a save, only to the connected endpoint, tokens in `chrome.storage.local` never synced, consent first, optional host per endpoint | `docs/operations/chrome-capture.md` ("Connect and revoke", "Disclosure and consent", "Permissions and transport"), `docs/operations/chrome-web-store.md` |
| Limited Use statement, verbatim | `docs/operations/chrome-web-store.md` ("Policy") |
| Plugin headers and the failed-command search hook | `clients/valise/README.md` ("What the connector tells Valise"), `docs/operations/claude-plugin-directory.md` |
| Transcripts: the CLI, which the Mac app runs too, sends every session on the machine once it is signed in and importing or watching; a cloud session sends its own through approved hooks. Turns carry messages, thinking, tool names with a one-line argument summary, tool and API errors, and system text. Successful tool results and tool definitions are not sent | `clients/valise-cli/README.md` ("What is sent"), `clients/valise-cli/distill.mjs`, ADR-0022 |
| TypeSafe receives the query and each candidate's title, snippet and 2 KiB of body | `app/search/jev.ts`, `app/search/rerank.ts` (`rerankText`, `RERANK_BODY_BYTES`), `wrangler.jsonc` (`VALISE_RERANK: hybrid`), ADR-0013 |
| Resend sends the verification email | `app/lib/email.server.ts`; `app/backup/monitor.ts` mails only the operator |
| Public pages open to anyone with the link | ADR-0026 |
| A bookmark saved without its text: the page fetched from Valise's server, robots.txt not asked; an X post and its photos read from X's embed endpoints | `app/concepts/source-fetch.ts` (`fetchArticle`), `app/concepts/source-images.ts` (`captureImages`), `app/concepts/x-posts.ts`, ADR-0015 amendments of 2026-11-30 |
| Images in a saved article: fetched from the sites that host them, by Valise's server, and kept with the bookmark | `app/concepts/article-images.ts`, ADR-0015 amendment of 2026-12-27 |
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

The "This site" section of the privacy policy describes getvalise.dev
itself: no scripts, cookies or analytics, and the waitlist's email, source
page and time in D1. Its sources are in that repository (`worker/index.js`,
`migrations/0001_waitlist.sql`, `public/_headers`), listed in its
`docs/brief.md`.
