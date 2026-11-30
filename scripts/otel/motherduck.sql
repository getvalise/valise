-- OpenTelemetry from Valise, flattened for DuckDB and MotherDuck.
-- ADR-0024; docs/plans/2026-11-06-otel-to-motherduck.md.
--
-- The Worker writes raw OTLP/HTTP JSON to R2, one export request per file:
--   otel/{signal}/source={agent|valise}/user={user id}/dt=YYYY-MM-DD/hour=HH/*.json
-- `source=agent` is what a member's Claude Code sent to /mcp/otlp;
-- `source=valise` is the hourly export of Valise's own MCP spans (mcp.json,
-- overwritten when an hour is re-exported).
--
-- Set `otel_root` to the bucket or a local copy, then run this file:
--   SET VARIABLE otel_root = 'r2://valise-bundles';            -- MotherDuck
--   SET VARIABLE otel_root = '/path/to/a/copy';                -- local
-- MotherDuck reads R2 with a persistent secret made once, by hand, from a
-- read-only R2 API token scoped to the bucket:
--   CREATE PERSISTENT SECRET valise_r2 IN MOTHERDUCK (
--     TYPE r2, KEY_ID '…', SECRET '…', ACCOUNT_ID '…');
-- Retention (ADR-0024): a 90-day lifecycle rule on the bucket's `otel/`
-- prefix, set once by the owner; a removed member's `user=` prefixes are
-- deleted by the nightly cron (`app/otel/retention.ts`). The privacy policy
-- promises the same of the copy here (getvalise.dev, `src/pages/privacy.html`), so every
-- load ends by deleting rows from files dated more than 90 days ago, and a
-- deleted member's rows go by hand with their account:
--   DELETE FROM spans WHERE user_id = '…';  -- and logs, metric_points
-- Load at least weekly, or run the three retention DELETEs at the end of
-- this file on their own, or the copy here outlives the policy.
-- `otel_dt` limits a load to one UTC day, so a load lists and reads one day's
-- files rather than the whole bucket; '*' loads everything.
--   SET VARIABLE otel_dt = '2026-11-06';
--
-- Raw text and json_extract rather than read_json_auto: an OTLP AnyValue is a
-- union whose shape differs between files, so inferred schemas drift.
-- intValue and the *UnixNano fields are strings in OTLP JSON.

-- OTLP attributes ([{key, value: {stringValue|intValue|…}}]) as a map of text.
CREATE OR REPLACE MACRO otel_attrs(a) AS
  map_from_entries(
    [{
      'key': x ->> 'key',
      'value': coalesce(
        x -> 'value' ->> 'stringValue',
        x -> 'value' ->> 'intValue',
        x -> 'value' ->> 'doubleValue',
        x -> 'value' ->> 'boolValue',
        (x -> 'value')::VARCHAR)
    } FOR x IN from_json(coalesce(a, '[]'), '["JSON"]')]
  );

CREATE OR REPLACE MACRO otel_time(nanos) AS
  make_timestamp((nanos::UBIGINT // 1000)::BIGINT);

-- The parts of the key: signal, source, member, and the file itself.
CREATE OR REPLACE MACRO otel_source(file) AS
  regexp_extract(file, '/source=([^/]+)/', 1);
CREATE OR REPLACE MACRO otel_user(file) AS
  regexp_extract(file, '/user=([^/]+)/', 1);

-- The UTC day in a file's key, which the R2 lifecycle rule also counts from.
CREATE OR REPLACE MACRO otel_file_dt(file) AS
  regexp_extract(file, '/dt=([0-9]{4}-[0-9]{2}-[0-9]{2})/', 1)::DATE;

CREATE OR REPLACE MACRO otel_glob(signal) AS
  getvariable('otel_root') || '/otel/' || signal || '/*/*/dt='
    || coalesce(getvariable('otel_dt'), '*') || '/*/*.json';

CREATE OR REPLACE MACRO otel_spans_from(pattern) AS TABLE
  WITH f AS (
    SELECT filename AS file, content::JSON AS j FROM read_text(pattern)
  ),
  rs AS (
    SELECT file, unnest(from_json(j -> 'resourceSpans', '["JSON"]')) AS r
    FROM f
  ),
  ss AS (
    SELECT file, r -> 'resource' -> 'attributes' AS resource_attributes,
           unnest(from_json(r -> 'scopeSpans', '["JSON"]')) AS s
    FROM rs
  ),
  sp AS (
    SELECT file, resource_attributes, s -> 'scope' ->> 'name' AS scope_name,
           unnest(from_json(s -> 'spans', '["JSON"]')) AS span
    FROM ss
  )
  SELECT
    file,
    otel_source(file) AS source,
    otel_user(file) AS user_id,
    span ->> 'traceId' AS trace_id,
    span ->> 'spanId' AS span_id,
    nullif(span ->> 'parentSpanId', '') AS parent_span_id,
    span ->> 'name' AS name,
    (span ->> 'kind')::INTEGER AS kind,
    otel_time(span ->> 'startTimeUnixNano') AS start_time,
    otel_time(span ->> 'endTimeUnixNano') AS end_time,
    ((span ->> 'endTimeUnixNano')::UBIGINT
      - (span ->> 'startTimeUnixNano')::UBIGINT) / 1e6 AS duration_ms,
    coalesce((span -> 'status' ->> 'code')::INTEGER, 0) AS status_code,
    span -> 'status' ->> 'message' AS status_message,
    scope_name,
    otel_attrs(resource_attributes) AS resource,
    otel_attrs(span -> 'attributes') AS attributes
  FROM sp;

CREATE OR REPLACE MACRO otel_logs_from(pattern) AS TABLE
  WITH f AS (
    SELECT filename AS file, content::JSON AS j FROM read_text(pattern)
  ),
  rl AS (
    SELECT file, unnest(from_json(j -> 'resourceLogs', '["JSON"]')) AS r
    FROM f
  ),
  sl AS (
    SELECT file, r -> 'resource' -> 'attributes' AS resource_attributes,
           unnest(from_json(r -> 'scopeLogs', '["JSON"]')) AS s
    FROM rl
  ),
  lr AS (
    SELECT file, resource_attributes, s -> 'scope' ->> 'name' AS scope_name,
           unnest(from_json(s -> 'logRecords', '["JSON"]')) AS rec
    FROM sl
  )
  SELECT
    file,
    otel_source(file) AS source,
    otel_user(file) AS user_id,
    otel_time(coalesce(rec ->> 'timeUnixNano', rec ->> 'observedTimeUnixNano'))
      AS time,
    rec ->> 'severityText' AS severity,
    coalesce(rec -> 'body' ->> 'stringValue', (rec -> 'body')::VARCHAR) AS body,
    otel_attrs(rec -> 'attributes')['event.name'] AS event_name,
    nullif(rec ->> 'traceId', '') AS trace_id,
    nullif(rec ->> 'spanId', '') AS span_id,
    scope_name,
    otel_attrs(resource_attributes) AS resource,
    otel_attrs(rec -> 'attributes') AS attributes
  FROM lr;

-- One row per data point. Sums keep their temporality (1 delta, 2
-- cumulative) and start time, so cumulative points are not added up as if
-- they were deltas. Histograms keep count and sum, not their buckets.
CREATE OR REPLACE MACRO otel_metric_points_from(pattern) AS TABLE
  WITH f AS (
    SELECT filename AS file, content::JSON AS j FROM read_text(pattern)
  ),
  rm AS (
    SELECT file, unnest(from_json(j -> 'resourceMetrics', '["JSON"]')) AS r
    FROM f
  ),
  sm AS (
    SELECT file, r -> 'resource' -> 'attributes' AS resource_attributes,
           unnest(from_json(r -> 'scopeMetrics', '["JSON"]')) AS s
    FROM rm
  ),
  m AS (
    SELECT file, resource_attributes, s -> 'scope' ->> 'name' AS scope_name,
           unnest(from_json(s -> 'metrics', '["JSON"]')) AS metric
    FROM sm
  ),
  typed AS (
    SELECT *,
      CASE
        WHEN (metric -> 'sum') IS NOT NULL THEN 'sum'
        WHEN (metric -> 'gauge') IS NOT NULL THEN 'gauge'
        WHEN (metric -> 'histogram') IS NOT NULL THEN 'histogram'
        WHEN (metric -> 'exponentialHistogram') IS NOT NULL
          THEN 'exponentialHistogram'
        ELSE 'summary'
      END AS metric_type
    FROM m
  ),
  dp AS (
    SELECT file, resource_attributes, scope_name, metric, metric_type,
           (metric -> metric_type ->> 'aggregationTemporality')::INTEGER
             AS temporality,
           (metric -> metric_type ->> 'isMonotonic')::BOOLEAN AS is_monotonic,
           unnest(from_json(metric -> metric_type -> 'dataPoints', '["JSON"]'))
             AS point
    FROM typed
  )
  SELECT
    file,
    otel_source(file) AS source,
    otel_user(file) AS user_id,
    metric ->> 'name' AS name,
    metric ->> 'unit' AS unit,
    metric_type,
    temporality,
    is_monotonic,
    otel_time(point ->> 'startTimeUnixNano') AS start_time,
    otel_time(point ->> 'timeUnixNano') AS time,
    coalesce((point ->> 'asDouble')::DOUBLE, (point ->> 'asInt')::DOUBLE)
      AS value,
    (point ->> 'count')::UBIGINT AS count,
    (point ->> 'sum')::DOUBLE AS sum,
    scope_name,
    otel_attrs(resource_attributes) AS resource,
    otel_attrs(point -> 'attributes') AS attributes
  FROM dp;

-- Tables, loaded per file: a file already loaded is replaced, so a
-- re-exported Valise hour (same key, new content) is not counted twice.
CREATE TABLE IF NOT EXISTS spans AS
  FROM otel_spans_from(otel_glob('traces')) LIMIT 0;
CREATE TABLE IF NOT EXISTS logs AS
  FROM otel_logs_from(otel_glob('logs')) LIMIT 0;
CREATE TABLE IF NOT EXISTS metric_points AS
  FROM otel_metric_points_from(otel_glob('metrics')) LIMIT 0;

CREATE OR REPLACE TEMP TABLE batch_spans AS
  FROM otel_spans_from(otel_glob('traces'));
DELETE FROM spans WHERE file IN (SELECT DISTINCT file FROM batch_spans);
INSERT INTO spans FROM batch_spans;

CREATE OR REPLACE TEMP TABLE batch_logs AS
  FROM otel_logs_from(otel_glob('logs'));
DELETE FROM logs WHERE file IN (SELECT DISTINCT file FROM batch_logs);
INSERT INTO logs FROM batch_logs;

CREATE OR REPLACE TEMP TABLE batch_metric_points AS
  FROM otel_metric_points_from(otel_glob('metrics'));
DELETE FROM metric_points
  WHERE file IN (SELECT DISTINCT file FROM batch_metric_points);
INSERT INTO metric_points FROM batch_metric_points;

-- Retention: 90 days, as in R2 and the privacy policy.
DELETE FROM spans WHERE otel_file_dt(file) < current_date - INTERVAL 90 DAY;
DELETE FROM logs WHERE otel_file_dt(file) < current_date - INTERVAL 90 DAY;
DELETE FROM metric_points
  WHERE otel_file_dt(file) < current_date - INTERVAL 90 DAY;

-- Valise's MCP server spans, one per request.
CREATE OR REPLACE VIEW mcp_server_spans AS
SELECT
  trace_id, span_id, parent_span_id, start_time, duration_ms, name,
  attributes['mcp.method.name'] AS method,
  attributes['gen_ai.tool.name'] AS tool,
  attributes['valise.outcome'] AS outcome,
  attributes['error.type'] AS error_type,
  attributes['valise.client_info'] AS client_info,
  attributes['valise.agent'] AS agent,
  attributes['mcp.session.id'] AS mcp_session,
  attributes['valise.target_id'] AS target_id,
  user_id
FROM spans
WHERE source = 'valise';

-- Claude Code's tool execution beside the Valise span it caused: the time
-- the agent saw against the time the server spent, and what lies between.
-- Joined on parent_span_id = span_id, which needs Claude Code's
-- CLAUDE_CODE_ENHANCED_TELEMETRY_BETA traces (and, behind `valise proxy`,
-- CLAUDE_CODE_PROPAGATE_TRACEPARENT=1).
CREATE OR REPLACE VIEW agent_tool_calls AS
SELECT
  v.trace_id,
  c.resource['service.name'] AS agent_service,
  c.resource['service.version'] AS agent_version,
  c.attributes['session.id'] AS agent_session,
  v.tool,
  v.outcome,
  c.start_time AS agent_start,
  c.duration_ms AS agent_ms,
  v.duration_ms AS server_ms,
  c.duration_ms - v.duration_ms AS outside_server_ms
FROM mcp_server_spans v
JOIN spans c
  ON c.source = 'agent'
 AND c.trace_id = v.trace_id
 AND c.span_id = v.parent_span_id;

-- Claude Code's API requests, from its events.
CREATE OR REPLACE VIEW claude_code_api_requests AS
SELECT
  time,
  user_id,
  attributes['session.id'] AS session_id,
  attributes['model'] AS model,
  try_cast(attributes['duration_ms'] AS DOUBLE) AS duration_ms,
  try_cast(attributes['input_tokens'] AS BIGINT) AS input_tokens,
  try_cast(attributes['output_tokens'] AS BIGINT) AS output_tokens,
  try_cast(attributes['cache_read_tokens'] AS BIGINT) AS cache_read_tokens,
  try_cast(attributes['cost_usd'] AS DOUBLE) AS cost_usd
FROM logs
WHERE event_name = 'api_request';

-- One row per Claude Code session, keyed by the id its transcript carries.
-- Claude Code puts `session.id` on every metric, event and span it exports,
-- and the same UUID is the `sessionId` on every record of
-- ~/.claude/projects/<dir>/<session>.jsonl, which the Valise CLI stores as
-- `transcripts.session_id`. OTEL_LOG_USER_PROMPTS stays off: the
-- conversation is in the transcript, the numbers are here, and this id joins
-- them (ADR-0024; test/mcp/otel.worker.test.ts proves the join). In Valise's
-- D1, from a row here:
--   SELECT transcript_id FROM transcripts
--    WHERE client = 'claude-code' AND user_id = ? AND session_id = ?;
-- then `fetch transcript:<transcript_id>` over MCP. With transcripts copied
-- into this database as `transcripts`:
--   FROM claude_code_sessions s
--   JOIN transcripts t
--     ON t.client = 'claude-code'
--    AND t.user_id = s.user_id
--    AND t.session_id = s.session_id;
CREATE OR REPLACE VIEW claude_code_sessions AS
WITH signals AS (
  SELECT user_id, attributes['session.id'] AS session_id, time AS at
    FROM logs WHERE source = 'agent'
  UNION ALL
  SELECT user_id, attributes['session.id'], start_time
    FROM spans WHERE source = 'agent'
  UNION ALL
  SELECT user_id, attributes['session.id'], time
    FROM metric_points WHERE source = 'agent'
),
requests AS (
  SELECT user_id, session_id,
         count(*) AS api_requests,
         sum(input_tokens) AS input_tokens,
         sum(output_tokens) AS output_tokens,
         sum(cost_usd) AS cost_usd
    FROM claude_code_api_requests
   GROUP BY ALL
),
tools AS (
  SELECT v.user_id, t.agent_session AS session_id,
         count(*) AS valise_tool_calls
    FROM agent_tool_calls t
    JOIN mcp_server_spans v USING (trace_id)
   GROUP BY ALL
)
SELECT
  s.user_id,
  s.session_id,
  min(s.at) AS first_at,
  max(s.at) AS last_at,
  count(*) AS signals,
  any_value(r.api_requests) AS api_requests,
  any_value(r.input_tokens) AS input_tokens,
  any_value(r.output_tokens) AS output_tokens,
  any_value(r.cost_usd) AS cost_usd,
  coalesce(any_value(t.valise_tool_calls), 0) AS valise_tool_calls
FROM signals s
LEFT JOIN requests r USING (user_id, session_id)
LEFT JOIN tools t USING (user_id, session_id)
WHERE s.session_id IS NOT NULL
GROUP BY s.user_id, s.session_id;
