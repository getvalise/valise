import { type CallRow, exportTraceRequest, mcpServerSpan } from "./mcp-span";

/**
 * The hourly export of Valise's own MCP spans: every `mcp_calls` row of one
 * UTC hour that carries a trace id, one OTLP/JSON traces file per member,
 * written to R2 where MotherDuck reads it (`scripts/otel/motherduck.sql`).
 * The key names the hour, so a rerun overwrites rather than duplicates, and
 * no watermark is kept. Runs at minute 5 for the hour before, so rows written
 * in a late `waitUntil` are in. ADR-0024.
 */

const HOUR_MS = 3_600_000;

/** A member's telemetry lives under their own prefix, so it can be deleted. */
export function otelPrefix(signal: string, source: string, userId: string) {
  return `otel/${signal}/source=${source}/user=${userId}`;
}

export function hourKey(at: number): { dt: string; hour: string } {
  const iso = new Date(at).toISOString();
  return { dt: iso.slice(0, 10), hour: iso.slice(11, 13) };
}

export async function exportMcpSpans(
  env: { DB: D1Database; BUNDLES: R2Bucket },
  hourStart: number,
): Promise<{ files: number; spans: number }> {
  const start = Math.floor(hourStart / HOUR_MS) * HOUR_MS;
  const { results } = await env.DB.prepare(
    `SELECT trace_id, span_id, parent_span_id, at, duration_ms, method, tool,
            http_method, args_json, jsonrpc_id, protocol_version, transport,
            user_id, agent, client, session, session_name, client_info,
            required_scope, outcome, error_code, status, result_bytes, target_id
       FROM mcp_calls
      WHERE at >= ? AND at < ? AND trace_id IS NOT NULL
      ORDER BY at`,
  )
    .bind(start, start + HOUR_MS)
    .all<CallRow>();

  const byUser = new Map<string, CallRow[]>();
  for (const row of results) {
    const user = row.user_id ?? "anonymous";
    const rows = byUser.get(user) ?? [];
    rows.push(row);
    byUser.set(user, rows);
  }

  const { dt, hour } = hourKey(start);
  for (const [user, rows] of byUser) {
    const body = exportTraceRequest(rows.map(mcpServerSpan), [
      { key: "service.name", value: { stringValue: "valise" } },
    ]);
    await env.BUNDLES.put(
      `${otelPrefix("traces", "valise", user)}/dt=${dt}/hour=${hour}/mcp.json`,
      JSON.stringify(body),
      {
        httpMetadata: { contentType: "application/json" },
        customMetadata: { source: "valise", signal: "traces", user },
      },
    );
  }
  return { files: byUser.size, spans: results.length };
}
