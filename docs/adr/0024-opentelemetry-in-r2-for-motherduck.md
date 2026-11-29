# 0024. OpenTelemetry for Valise, kept in R2 and read by MotherDuck

Date: 2026-11-29
Status: accepted
Amends: ADR-0004 (`telemetry:write`, a scope consent grants only when it is
named), ADR-0006 (each `mcp_calls` row is also a span), ADR-0022 (the CLI's
grant asks for `telemetry:write`).

## Context

The owner wants OpenTelemetry (OTel) data about Valise and the agents that use
it where DuckDB reads it, for analysis in MotherDuck and for a devrel piece on
tracing MCP servers. Two sources matter now: Valise's own MCP server, one span
per request under the OTel MCP semantic conventions, and Claude Code, which
exports metrics, events and (beta) traces over OTLP/HTTP JSON.

MotherDuck has no OTLP endpoint, so something receives OTLP and lands it where
DuckDB reads it. R2 is bound already, and DuckDB reads R2 through a persistent
`R2` secret. Workers Builds runs one `wrangler deploy`, so a second receiver
Worker would need a laptop deploy, which AGENTS.md forbids. The OAuth provider
protects only routes at or under `/mcp`, so `/otlp` cannot be an API route.

Claude Code attaches `user.email`, `user.account_uuid` and `organization.id`
to every signal and `session.id` to every signal. Prompt text, assistant text
and tool details are redacted unless `OTEL_LOG_USER_PROMPTS` and its siblings
are set. Transcripts (ADR-0022) already hold the conversation.

The proof of concept and its review are in
`docs/plans/2026-11-06-otel-to-motherduck.md`, first built on the private
repository as `dumkydewilde/valise#349`.

## Decision

- Agents send OTLP/HTTP JSON to `POST /mcp/otlp/v1/{traces,logs,metrics}` on
  the main Worker (`workers/otlp.ts`, `app/otel/receiver.ts`), behind the
  OAuth provider with `/mcp` and `/mcp/transcripts`, under `telemetry:write`,
  admitted through `mcpTenantStore` as transcripts are. JSON only (415 names
  `http/json`), gzip accepted, 4 MiB counted after gunzip (413), the body must
  carry its signal's root array (400). The body is stored unchanged at
  `otel/{signal}/source=agent/user=<id>/dt=/hour=/{ms}-{uuid}.json` in
  `BUNDLES`; 503 with `retry-after` when the put fails, so an exporter retries.
  It is plain HTTP, not an MCP path: it writes no `mcp_calls` row, as
  `/mcp/transcripts` writes none, and adds no tool (ADR-0003).
- Every MCP call is a span. `observeCall()` stores `trace_id`, `span_id`,
  `parent_span_id`, `jsonrpc_id` and `protocol_version` on the `mcp_calls`
  row (migration 0070, additive). The parent is `params._meta.traceparent`,
  else the HTTP `traceparent` header, else none and a new trace. The minute
  cron at minute 5 writes the previous UTC hour as one OTLP traces file per
  member at `otel/traces/source=valise/user=<id>/dt=/hour=/mcp.json`
  (`app/otel/export.ts`), metered as `otel_export`. The fixed key makes a
  rerun overwrite. Spans carry no arguments, results or intent.
- `telemetry:write` joins the vocabulary and, like `hooks:exec` (ADR-0023),
  consent never grants it by default: `NAMED_ONLY_SCOPES` in
  `app/auth/scopes.ts` keeps it out of the whole-case grant, so a connector that asks for `search:read` cannot
  write files into R2. The Valise CLI names it in `CLI_SCOPES`;
  `valise otel-headers` prints the bearer header for Claude Code's
  `otelHeadersHelper`, and `valise otel-env` prints the settings block.
- `scripts/otel/motherduck.sql` flattens the files into `spans`, `logs` and
  `metric_points` one UTC day at a time, replacing by file, with views
  `mcp_server_spans`, `agent_tool_calls`, `claude_code_api_requests` and
  `claude_code_sessions`.
- Personal data. `user.email`, `user.account_uuid` and `organization.id` stay
  on Claude Code's signals: the receiver is a pipe and the SQL keeps them.
  Owner decision of 2026-11-29, for a single-owner instance.
- Retention. A 90-day R2 lifecycle rule on the `otel/` prefix of the bucket
  bounds everything; the owner sets it, since a bucket rule is a production
  write. Valise has no member-removal action yet; removing a member means
  deleting their `users` row. The nightly cron's
  `otel_retention` job (`app/otel/retention.ts`) deletes every
  `otel/*/source=*/user=<id>/` prefix whose id has no row, so their
  telemetry goes the night after removal, not 90 days later.
  `user=anonymous`, the spans of calls refused before a member was known, is
  left to the lifecycle rule. Owner decision of 2026-11-29.
- Prompts. `OTEL_LOG_USER_PROMPTS` and tool details stay off. Owner decision
  of 2026-11-29, on the condition that a transcript joins to its signals by
  an id: Claude Code's `session.id` is the `sessionId` on every record of
  `~/.claude/projects/<dir>/<session>.jsonl`, which the CLI stores as
  `transcripts.session_id`. The join is `transcripts.user_id = user=<id>` of
  the key and `transcripts.session_id = attributes['session.id']`, with
  `client = 'claude-code'`. `test/mcp/otel.worker.test.ts` ("joins a stored
  transcript to its Claude Code signals on session.id") sends both through
  their routes and joins them; `claude_code_sessions` in the SQL documents
  the query. On the 2026-11-06 proof of concept, the 44 signals in
  MotherDuck database `valise_otel` all carried `session.id`
  `6c3f7765-1c35-49d4-a661-8f60f5511d11`, and the session file of that name
  carried it as `sessionId` on all 50 records.
- Backups. No new table. `mcp_calls` stays in `OMITTED` in
  `scripts/recovery-policy.mjs`, so the new columns are not backed up, and
  backups copy only R2 keys D1 rows name, so `otel/` is outside them. The
  telemetry is an export for analysis, not a record.

## Consequences

Gained: Valise's MCP spans parent under the calling agent's tool span, so
MotherDuck shows the time an agent saw against the time the server spent;
Claude Code's cost and tokens per session sit beside the transcript of the
same session without storing prompt text twice. One Worker, one deploy, one
grant per machine.

Given up: Claude Code logs every 5 s by default, up to 720 small objects an
hour per machine; compaction or Cloudflare Pipelines waits for a week of
production volume. Workers platform spans (D1, KV, R2, fetch) are not
captured: a Worker cannot receive its own trace export without tracing the
export. Email and account ids sit in R2 and in MotherDuck for 90 days.

Harder: deleting a member now has a second store to clear, handled by the
nightly job only as long as removal deletes the `users` row. MotherDuck keeps
what it loaded until someone deletes it there; the lifecycle rule does not
reach it.

Owner setup, outside the repository: the lifecycle rule
(`npx wrangler r2 bucket lifecycle add valise-bundles otel-90d otel/ --expire-days 90`),
an R2 API token read-only on `valise-bundles`, `CREATE PERSISTENT SECRET ...
IN MOTHERDUCK` from it, a daily MotherDuck Flight running the SQL with
`otel_dt` set to yesterday, and `valise login` again on each machine, then
`valise otel-env`'s block in `~/.claude/settings.json`.
