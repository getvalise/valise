# OpenTelemetry for Valise, kept in MotherDuck

Date: 2026-11-06
Status: phase 1 ported to getvalise/valise on 2026-11-29 with the owner's
answers; ADR-0024 is the decision. Built first as `dumkydewilde/valise#349`
(commit 8b5ac56) on the private repository.
To-do: `todo:tdo_66ac9f4c-4258-4041-9cc5-63221a8a4de7`

## Goal

Keep OpenTelemetry (OTel) data about Valise and the agents that use it where
DuckDB reads it, for analysis in MotherDuck. Three sources:

1. Valise's MCP server: one span per MCP request, named and attributed by
   the OTel MCP semantic conventions, parented by the calling agent's span.
2. The agents: Claude Code exports metrics, events and (beta) traces over
   OTLP/HTTP JSON. Codex and OpenCode where they speak OTLP; untested.
3. Later, the Worker's platform spans (D1, KV, R2, Durable Object, fetch)
   from Cloudflare Workers tracing.

`mcp_calls` (ADR-0006) stays the console's log and becomes the source of the
MCP spans. OTel is an export for analysis, not a second log.

## Constraints that shaped it

- MotherDuck has no OTLP endpoint. Something receives OTLP and lands it where
  MotherDuck reads it; R2 is bound already, and DuckDB reads R2 through a
  persistent `R2` secret.
- Cloudflare exports Workers traces and logs to an OTLP destination made in
  the dashboard, JSON only, never protobuf. A destination named in
  `observability.traces.destinations` that does not exist fails the deploy.
  Persisted traces and logs are billed from 2026-12-01; `persist: false`
  exports without storing. Custom spans exist (`tracing.enterSpan`).
- A Worker that receives its own Workers trace export traces each export:
  a loop. That only matters for source 3.
- The OAuth provider only protects routes at or under the resource path,
  `/mcp`; `/otlp` is refused at startup. Hence `/mcp/otlp`.
- Claude Code: `CLAUDE_CODE_ENABLE_TELEMETRY=1`, `OTEL_METRICS_EXPORTER`,
  `OTEL_LOGS_EXPORTER`, `OTEL_EXPORTER_OTLP_PROTOCOL=http/json`,
  `OTEL_EXPORTER_OTLP_ENDPOINT` (it appends `/v1/{signal}`), and
  `OTEL_EXPORTER_OTLP_HEADERS` or the `otelHeadersHelper` setting. Traces need
  `CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1` and `OTEL_TRACES_EXPORTER=otlp`;
  then HTTP MCP requests carry `traceparent`, except behind a non-Anthropic
  `ANTHROPIC_BASE_URL` (`valise proxy`) unless
  `CLAUDE_CODE_PROPAGATE_TRACEPARENT=1`. Prompt text, assistant text and tool
  details are redacted by default. Every metric, event and span carries
  `user.email`, `user.account_uuid`, `organization.id` regardless.
- MCP conventions (`semantic-conventions-genai`, `docs/gen-ai/mcp.md`, status
  Development): span kind SERVER, name `{mcp.method.name} {gen_ai.tool.name}`
  or the method alone; `mcp.method.name` required; `gen_ai.tool.name`,
  `jsonrpc.request.id`, `mcp.resource.uri`, `error.type` (`tool_error` for an
  `isError` result) conditional; `mcp.session.id`, `mcp.protocol.version`,
  `gen_ai.operation.name = execute_tool` recommended. Context arrives in
  `params._meta.traceparent` and parents the server span. Arguments and
  results are opt-in.

## What was built

```
Claude Code ──OTLP/HTTP JSON, OAuth bearer──▶ /mcp/otlp/v1/{traces,logs,metrics}
                                               │  (main Worker, telemetry:write)
                                               ▼
                                     R2 BUNDLES  otel/{signal}/source=agent/user=…/dt=/hour=/{ms}-{uuid}.json
MCP request ─▶ observeCall() ─▶ mcp_calls (+ trace_id, span_id, parent_span_id, jsonrpc_id, protocol_version)
                                               │  minute cron at :05, previous UTC hour
                                               ▼
                                     R2 BUNDLES  otel/traces/source=valise/user=…/dt=/hour=/mcp.json
                                               │
                                               ▼
               MotherDuck: scripts/otel/motherduck.sql → spans, logs, metric_points + views
```

- `workers/otlp.ts`, `app/otel/receiver.ts`. `POST /mcp/otlp/v1/{signal}`
  behind the OAuth provider with `/mcp` and `/mcp/transcripts`. Scope
  `telemetry:write`, admission through `mcpTenantStore` as transcripts do.
  JSON only (415 names `http/json`), gzip accepted, 4 MiB counted after
  gunzip (413), body must carry its signal's root array (400). The body is
  stored unchanged; source, member, signal and hour are in the key. 200 with
  `{}` on success, 503 with `retry-after` when the R2 put fails, so an
  exporter retries rather than dropping.
- `app/otel/mcp-span.ts`. `observeCall()` fixes the ids when it writes the
  row: the caller's trace and span from `params._meta.traceparent`, else the
  HTTP `traceparent` header, else a new trace; the span id is always new.
  `mcpServerSpan()` builds the OTLP span from a row later. A bodyless GET is
  named by its verb and carries no `mcp.method.name`. Attributes are the
  conventions above plus `valise.*` (transport, user id, agent, client,
  client info, session name, required scope, outcome, error code, target id,
  result bytes). No arguments, results or intent.
- `app/otel/export.ts`. The minute cron at minute 5 exports the previous UTC
  hour, one file per member at a fixed key, so a rerun overwrites. No
  watermark. Rows from before migration 0070 have no trace id and are skipped.
  `/__dev/otel-export?at=<ms>` runs it on loopback.
- `drizzle/0070_mcp_call_trace.sql`: five nullable columns, additive (0064
  on the private repository, renumbered in the port).
- `telemetry:write` in `app/auth/scopes.ts`, its consent sentence, and in the
  CLI's `CLI_SCOPES`. `valise otel-headers` prints the bearer header for
  `otelHeadersHelper`; `valise otel-env` prints the settings block.
- `scripts/otel/motherduck.sql`: macros that flatten OTLP JSON with
  `read_text` and `json_extract` (an `AnyValue` union drifts between files,
  so `read_json_auto` does not hold), attributes as `MAP(VARCHAR, VARCHAR)`,
  nanosecond strings to timestamps, metric points keeping temporality and
  start time. Loads one UTC day (`otel_dt`) and replaces by file. Views
  `mcp_server_spans`, `agent_tool_calls`, `claude_code_api_requests`.

Not built: no second Worker, no service binding, no Workers tracing, no
backup of `otel/` (backups copy only keys D1 rows name, so the prefix is
already outside them).

## Evidence

- `test/mcp/otel.worker.test.ts`, 8 cases: stored body unchanged under the
  member key; gzip; 403 without the scope; 415 for protobuf; 400 for the wrong
  signal; 401 without a token; `_meta.traceparent` parenting and the hourly
  export with its overwrite; header fallback and a fresh trace.
- `npm run verify:ci` green on this branch.
- Local end-to-end, 2026-11-06: `npm run dev` on :5191, a grant with
  `search:read`, and Claude Code 2.1.319 (`claude -p`, Haiku) connected to the
  local `/mcp` with telemetry pointed at `/mcp/otlp`. Five OTLP files arrived
  (traces, metrics, three logs). The two `tools/call` rows in `mcp_calls`
  carried Claude Code's trace ids with parents `708ddc0ac43df995` and
  `3bd0a7951b78c38b`, which are the `claude_code.tool.execution` span ids in
  Claude Code's own traces file; discovery calls (`tools/list` and the rest)
  carried none. Flattened by `scripts/otel/motherduck.sql`: 18 spans, 20 log
  events, 12 metric points; `agent_tool_calls` gives `list_ready` 51.8 ms seen
  by the agent against 22 ms in the server, `search` 23.5 against 10. Loaded
  twice; counts unchanged. Copied into MotherDuck database `valise_otel`.
- What the POC did not prove: MotherDuck reading `r2://` directly (needs the
  bucket's read token, an owner step), production volume, Codex or OpenCode.

## Review, 2026-11-06, and what changed

An independent review of the first draft found:

- The draft's separate receiver Worker does not fit the deploy. Workers
  Builds runs one `wrangler deploy` on the config Vite flattens from
  `wrangler.jsonc` (`scripts/deploy.sh`), so a second Worker means a laptop
  deploy, which AGENTS.md forbids. Previews, staging and self-host configs
  would each need it. Changed: the receiver is a route on the main Worker.
- The draft's service-binding path skipped the bearer. Changed: no binding;
  agents authenticate with an OAuth grant.
- One R2 object per MCP call is a Class A write per call and small files
  from day one. Changed: spans come from `mcp_calls` rows, one file per
  member per hour.
- 200 on every outcome drops data on a failed put. Changed: 503.
- The size cap has to count after gunzip. Done.
- A GET stream probe has no MCP method. Handled.
- The secret must be `PERSISTENT ... IN MOTHERDUCK`, and an unbounded glob
  lists the whole bucket on every load. Both are in the SQL.
- Metric temporality must survive flattening. Kept.
- "Content-free" was wrong: Claude Code sends `user.email` on everything.
  Recorded under open questions.

Kept against the review: the stored file stays raw OTLP JSON rather than
flattened rows, so flattening can be redone over old files.

## Next phases

1. **Production.** Merge applies migration 0070 additively and starts the
   hourly export into `BUNDLES` under `otel/`. The owner then creates an R2
   API token, read-only on `valise-bundles`, and the persistent secret in
   MotherDuck; schedules the SQL (a MotherDuck Flight, daily, `otel_dt` =
   yesterday); and runs `valise login` again on each machine for
   `telemetry:write` and puts `valise otel-env`'s block into
   `~/.claude/settings.json`. An R2 lifecycle rule on `otel/` (90 days)
   bounds the bucket; the owner sets it with
   `npx wrangler r2 bucket lifecycle add valise-bundles otel-90d otel/ --expire-days 90`.
2. **Platform spans.** Dashboard destination, then `observability.traces`
   with `persist: false`. The destination cannot be this Worker (the loop),
   so it needs a receiver that is not traced: a second Worker deployed by its
   own Workers Build, or a third-party OTLP store. Open whether Workers
   tracing adopts an inbound `traceparent`; if not, join on a request id set
   as a custom span attribute.
3. **Small files from agents.** Claude Code exports logs every 5 s by
   default; that is up to 720 objects an hour per machine. Measure a week of
   phase 1, then choose between hourly compaction in the cron and Cloudflare
   Pipelines writing Parquet to R2 Data Catalog (Iceberg), which DuckDB reads
   natively.

## Owner answers, 2026-11-29

The questions this plan left open, as the owner answered them. ADR-0024
records each as a decision.

- Personal data in agent telemetry: keep `user.email`, `user.account_uuid`
  and `organization.id` on Claude Code's signals, for a single-owner
  instance. The receiver stays a pipe and the SQL strips nothing.
- Retention and deletion: a 90-day lifecycle rule on `otel/`, set by the
  owner; a removed member's prefixes deleted. Built as the nightly
  `otel_retention` job (`app/otel/retention.ts`): every
  `otel/*/source=*/user=<id>/` whose id has no `users` row is deleted the
  night after the row goes. Deletion at the moment of removal was not built,
  because Valise has no removal action to hang it on; the nightly sweep does
  not wait 90 days.
- `OTEL_LOG_USER_PROMPTS` stays off, on condition that a transcript joins its
  signals by an id. It does: Claude Code's `session.id` is the transcript's
  `session_id`. `test/mcp/otel.worker.test.ts` sends a log event and a
  transcript through their routes and joins them in D1; `claude_code_sessions`
  in `scripts/otel/motherduck.sql` documents the query. On the 2026-11-06 POC
  data, the 44 signals in MotherDuck `valise_otel` and the 50 records of the
  session file `6c3f7765-1c35-49d4-a661-8f60f5511d11.jsonl` carry the same id.

The port also keeps `telemetry:write` out of the whole-case consent grant
(`NAMED_ONLY_SCOPES`), which the POC did not: on a public repository, a
connector asking for `search:read` should not be able to write into R2.

## Questions this plan raised, now closed

- Personal data in agent telemetry. Claude Code attaches `user.email`,
  `user.account_uuid` and `organization.id` to every signal. Strip them in
  the receiver (it would no longer be a pipe), in the SQL, or keep them for a
  single-owner instance. Forced before a second member sends telemetry.
- Retention and deletion. `mcp_calls` keeps 30 days; nothing yet trims
  `otel/`, and deleting a member does not delete `otel/*/user=<id>/`. Forced
  by phase 1 in production.
- Whether `OTEL_LOG_USER_PROMPTS` and tool details are ever turned on.
  Transcripts (ADR-0022) already hold the distilled conversation; the OTel
  side can stay without content.
- ADR. Phase 1 is ADR-0024 (0023 became runnable hooks). ADR-0004, ADR-0006
  and ADR-0022 carry amendments.
