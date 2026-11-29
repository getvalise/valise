/**
 * An `mcp_calls` row as an OTLP/JSON span, named and attributed by the OTel
 * MCP semantic conventions (semantic-conventions-genai, docs/gen-ai/mcp.md,
 * status Development). The ids are fixed when the call is observed
 * (`spanContext`) and stored on the row; the span itself is built later, by
 * the hourly export, from the row. Arguments, results and intent text stay
 * out: the conventions make them opt-in, and they are a member's content.
 * ADR-0024.
 */

export const OTEL_SCOPE = { name: "valise.mcp", version: "1" } as const;

/** OTLP span kind SERVER, and status codes UNSET and ERROR. */
const SPAN_KIND_SERVER = 2;
const STATUS_UNSET = 0;
const STATUS_ERROR = 2;

type AnyValue =
  | { stringValue: string }
  | { intValue: string }
  | { boolValue: boolean };

export type KeyValue = { key: string; value: AnyValue };

export type OtlpSpan = {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: KeyValue[];
  status: { code: number; message?: string };
};

const TRACEPARENT =
  /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

/** W3C trace context, or null for a malformed, version ff or all-zero one. */
export function parseTraceparent(
  value: string | null | undefined,
): { traceId: string; spanId: string } | null {
  if (typeof value !== "string") return null;
  const match = TRACEPARENT.exec(value.trim().toLowerCase());
  if (!match || match[1] === "ff") return null;
  const [, , traceId, spanId] = match;
  if (/^0+$/.test(traceId) || /^0+$/.test(spanId)) return null;
  return { traceId, spanId };
}

function randomHex(bytes: number): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return Array.from(buffer, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

/**
 * The ids a call's span carries: the caller's trace when it sent one, with
 * the caller's span as parent, else a new trace. The span id is always new.
 */
export function spanContext(traceparent: string | null | undefined): {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
} {
  const parent = parseTraceparent(traceparent);
  return {
    traceId: parent?.traceId ?? randomHex(16),
    spanId: randomHex(8),
    parentSpanId: parent?.spanId ?? null,
  };
}

/** The `mcp_calls` columns a span is built from. */
export type CallRow = {
  trace_id: string;
  span_id: string;
  parent_span_id: string | null;
  at: number;
  duration_ms: number;
  method: string;
  tool: string | null;
  http_method: string | null;
  args_json: string | null;
  jsonrpc_id: string | null;
  protocol_version: string | null;
  transport: string;
  user_id: string | null;
  agent: string | null;
  client: string | null;
  session: string | null;
  session_name: string | null;
  client_info: string | null;
  required_scope: string | null;
  outcome: string;
  error_code: string | null;
  status: number;
  result_bytes: number | null;
  target_id: string | null;
};

/**
 * `error.type`: `tool_error` for an `isError` result, else the error code the
 * row names, else the HTTP status. A successful call has none.
 */
function errorType(row: CallRow): string | null {
  if (row.outcome === "ok") return null;
  if (row.outcome === "tool_error") return "tool_error";
  return (
    row.error_code ?? (row.status >= 400 ? String(row.status) : row.outcome)
  );
}

/**
 * A request with no JSON-RPC body is logged under its HTTP verb (a GET
 * stream probe, ADR-0006). That is not an MCP method, so the span takes the
 * HTTP verb as its name and carries no `mcp.method.name`.
 */
function isRpcMethod(row: CallRow): boolean {
  return row.method !== row.http_method;
}

function resourceUri(row: CallRow): string | null {
  if (row.method !== "resources/read" || !row.args_json) return null;
  try {
    const params = JSON.parse(row.args_json) as { uri?: unknown };
    return typeof params.uri === "string" ? params.uri : null;
  } catch {
    return null;
  }
}

function nanos(ms: number): string {
  return `${BigInt(Math.round(ms)) * 1_000_000n}`;
}

export function mcpServerSpan(row: CallRow): OtlpSpan {
  const attributes: KeyValue[] = [];
  const put = (key: string, value: string | number | null) => {
    if (value === null || value === "") return;
    attributes.push({
      key,
      value:
        typeof value === "number"
          ? { intValue: String(Math.trunc(value)) }
          : { stringValue: value },
    });
  };

  const rpc = isRpcMethod(row);
  if (rpc) put("mcp.method.name", row.method);
  put("gen_ai.tool.name", row.tool);
  if (row.method === "tools/call") put("gen_ai.operation.name", "execute_tool");
  put("mcp.resource.uri", resourceUri(row));
  put("jsonrpc.request.id", row.jsonrpc_id);
  put("mcp.session.id", row.session);
  put("mcp.protocol.version", row.protocol_version);
  put("network.transport", "tcp");
  put("network.protocol.name", "http");
  put("http.request.method", row.http_method);
  put("http.response.status_code", row.status);
  const error = errorType(row);
  put("error.type", error);

  put("valise.transport", row.transport);
  put("valise.user_id", row.user_id);
  put("valise.agent", row.agent);
  put("valise.client", row.client);
  put("valise.client_info", row.client_info);
  put("valise.session_name", row.session_name);
  put("valise.required_scope", row.required_scope);
  put("valise.outcome", row.outcome);
  put("valise.error_code", row.error_code);
  put("valise.target_id", row.target_id);
  put("valise.result_bytes", row.result_bytes);

  const span: OtlpSpan = {
    traceId: row.trace_id,
    spanId: row.span_id,
    name: !rpc
      ? (row.http_method ?? row.method)
      : row.tool
        ? `${row.method} ${row.tool}`
        : row.method,
    kind: SPAN_KIND_SERVER,
    startTimeUnixNano: nanos(row.at),
    endTimeUnixNano: nanos(row.at + Math.max(0, row.duration_ms)),
    attributes,
    status:
      error === null
        ? { code: STATUS_UNSET }
        : { code: STATUS_ERROR, message: error },
  };
  if (row.parent_span_id) span.parentSpanId = row.parent_span_id;
  return span;
}

/** An `ExportTraceServiceRequest` holding the given spans. */
export function exportTraceRequest(
  spans: OtlpSpan[],
  resource: KeyValue[],
): { resourceSpans: unknown[] } {
  return {
    resourceSpans: [
      {
        resource: { attributes: resource },
        scopeSpans: [{ scope: OTEL_SCOPE, spans }],
      },
    ],
  };
}
