import { dropRefusedBody } from "~/lib/refused-body";
import { hourKey, otelPrefix } from "./export";

/**
 * `POST /mcp/otlp/v1/{traces,logs,metrics}`: OTLP/HTTP JSON from a member's
 * agents (Claude Code with `OTEL_EXPORTER_OTLP_PROTOCOL=http/json`). Behind
 * the OAuth provider with `/mcp` and `/mcp/transcripts`, so the Valise CLI's
 * grant opens it once it holds `telemetry:write`. The receiver is a pipe:
 * the body lands in R2 unchanged, under a key naming the member, signal and
 * hour, and MotherDuck flattens it later (`scripts/otel/motherduck.sql`).
 * ADR-0024.
 */

export const OTLP_PREFIX = "/mcp/otlp";

export const OTLP_PATHS = {
  "/mcp/otlp/v1/traces": "traces",
  "/mcp/otlp/v1/logs": "logs",
  "/mcp/otlp/v1/metrics": "metrics",
} as const;

export type OtlpSignal = (typeof OTLP_PATHS)[keyof typeof OTLP_PATHS];

/** OTLP exporters batch far below this; counted after gunzip. */
export const MAX_BODY_BYTES = 4 * 1024 * 1024;

const ROOT_KEY: Record<OtlpSignal, string> = {
  traces: "resourceSpans",
  logs: "resourceLogs",
  metrics: "resourceMetrics",
};

export function otlpSignal(pathname: string): OtlpSignal | null {
  return OTLP_PATHS[pathname as keyof typeof OTLP_PATHS] ?? null;
}

/**
 * Stores one export request for an authenticated member. The caller has
 * already checked the token and its `telemetry:write` scope.
 */
export async function receiveOtlp(
  request: Request,
  env: { BUNDLES: R2Bucket },
  userId: string,
  now: () => number = Date.now,
): Promise<Response> {
  const signal = otlpSignal(new URL(request.url).pathname);
  if (signal === null) return answer(404, { error: "not_found" });
  if (request.method !== "POST") {
    return answer(405, { error: "method_not_allowed" }, { allow: "POST" });
  }
  const type = (request.headers.get("content-type") ?? "").toLowerCase();
  if (!type.startsWith("application/json")) {
    return answer(415, {
      error: "unsupported_media_type",
      message:
        "Valise takes OTLP/HTTP JSON only; set OTEL_EXPORTER_OTLP_PROTOCOL=http/json.",
    });
  }

  let text: string | null;
  try {
    text = await readBody(request);
  } catch {
    return answer(400, { error: "invalid_body" });
  }
  if (text === null) return answer(413, { error: "too_large" });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return answer(400, { error: "invalid_json" });
  }
  if (
    body === null ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    !Array.isArray((body as Record<string, unknown>)[ROOT_KEY[signal]])
  ) {
    return answer(400, {
      error: "invalid_otlp",
      message: `A ${signal} export request carries a ${ROOT_KEY[signal]} array.`,
    });
  }

  const at = now();
  const { dt, hour } = hourKey(at);
  const key = `${otelPrefix(signal, "agent", userId)}/dt=${dt}/hour=${hour}/${at}-${crypto.randomUUID()}.json`;
  try {
    await env.BUNDLES.put(key, text, {
      httpMetadata: { contentType: "application/json" },
      customMetadata: { source: "agent", signal, user: userId },
    });
  } catch (error) {
    console.error("otel: R2 put failed", error);
    // Retryable for an OTLP exporter; a 200 would tell it the data landed.
    return answer(503, { error: "unavailable" }, { "retry-after": "30" });
  }
  // The OTLP success body: an empty ExportServiceResponse.
  return answer(200, {});
}

/** The body as text, gunzipped when sent gzip, or null past the cap. */
async function readBody(request: Request): Promise<string | null> {
  if (!request.body) return "";
  const encoding = (request.headers.get("content-encoding") ?? "")
    .trim()
    .toLowerCase();
  const stream =
    encoding === "gzip"
      ? request.body.pipeThrough(new DecompressionStream("gzip"))
      : request.body;
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await dropRefusedBody(reader, MAX_BODY_BYTES, size);
      return null;
    }
    chunks.push(value);
  }
  const joined = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(joined);
}

function answer(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}
