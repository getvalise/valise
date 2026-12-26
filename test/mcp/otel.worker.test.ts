import { env, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { exportMcpSpans } from "~/otel/export";
import { mcpServerSpan, parseTraceparent, spanContext } from "~/otel/mcp-span";
import { purgeRemovedMembers } from "~/otel/retention";
import { browserSession } from "./browser-session";
import { callMcp } from "./fixture-worker";

/**
 * OpenTelemetry for Valise: agents export OTLP/HTTP JSON to `/mcp/otlp/v1/*`
 * under a grant holding `telemetry:write`, and every MCP call is a span,
 * parented by the caller's `traceparent`, exported once an hour from
 * `mcp_calls`. ADR-0024.
 */

const REDIRECT = "http://127.0.0.1:4567/callback";
const PARENT = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
/** This file's loopback agent, so its reads skip other files' calls. */
const AGENT = "otel-test";
/** 2026-11-08T10:00Z: an hour no live call falls in. */
const SPAN_HOUR = 1_794_132_000_000;

afterEach(async () => {
  for (const table of ["mcp_calls", "search_docs", "transcripts"])
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  const listed = await env.BUNDLES.list();
  if (listed.objects.length)
    await env.BUNDLES.delete(listed.objects.map((object) => object.key));
});

const logs = {
  resourceLogs: [
    {
      resource: {
        attributes: [
          { key: "service.name", value: { stringValue: "claude-code" } },
        ],
      },
      scopeLogs: [
        {
          scope: { name: "com.anthropic.claude_code.events" },
          logRecords: [
            {
              timeUnixNano: "1794000000000000000",
              body: { stringValue: "claude_code.api_request" },
              attributes: [
                { key: "event.name", value: { stringValue: "api_request" } },
                { key: "duration_ms", value: { intValue: "812" } },
              ],
            },
          ],
        },
      ],
    },
  ],
};

describe("POST /mcp/otlp/v1/*", () => {
  it("stores the body unchanged under the member, signal and hour", async () => {
    const token = await grant("search:read telemetry:write");
    const sent = JSON.stringify(logs);
    const response = await otlp(token, "logs", sent);
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).toEqual({});

    const listed = await env.BUNDLES.list({ prefix: "otel/logs/" });
    expect(listed.objects).toHaveLength(1);
    const [object] = listed.objects;
    expect(object.key).toMatch(
      /^otel\/logs\/source=agent\/user=[^/]+\/dt=\d{4}-\d{2}-\d{2}\/hour=\d{2}\/\d+-[0-9a-f-]{36}\.json$/,
    );
    expect(await (await env.BUNDLES.get(object.key))?.text()).toBe(sent);
  });

  it("takes a gzip body", async () => {
    const token = await grant("search:read telemetry:write");
    const gzipped = await new Response(
      new Blob([JSON.stringify(logs)])
        .stream()
        .pipeThrough(new CompressionStream("gzip")),
    ).arrayBuffer();
    const response = await otlp(token, "logs", gzipped, {
      "content-encoding": "gzip",
    });
    expect(response.status).toBe(200);
    const [object] = (await env.BUNDLES.list({ prefix: "otel/logs/" })).objects;
    expect(
      JSON.parse((await (await env.BUNDLES.get(object.key))?.text()) ?? ""),
    ).toEqual(logs);
  });

  it("refuses a grant without telemetry:write, protobuf, and a body of the wrong signal", async () => {
    const narrow = await grant("search:read transcripts:write");
    expect((await otlp(narrow, "logs", JSON.stringify(logs))).status).toBe(403);

    const token = await grant("search:read telemetry:write");
    const protobuf = await otlp(token, "traces", "\x0a\x00", {
      "content-type": "application/x-protobuf",
    });
    expect(protobuf.status).toBe(415);
    expect(await protobuf.text()).toContain("http/json");

    const wrong = await otlp(token, "traces", JSON.stringify(logs));
    expect(wrong.status).toBe(400);
    expect((await env.BUNDLES.list({ prefix: "otel/" })).objects).toHaveLength(
      0,
    );
  });

  it("answers 401 without a token", async () => {
    const response = await SELF.fetch("http://localhost/mcp/otlp/v1/traces", {
      method: "POST",
      headers: { "content-type": "application/json", host: "localhost" },
      body: JSON.stringify({ resourceSpans: [] }),
    });
    expect(response.status).toBe(401);
  });
});

describe("transcripts and telemetry", () => {
  it("joins a stored transcript to its Claude Code signals on session.id", async () => {
    // Claude Code names a session once: the `sessionId` on every record of
    // ~/.claude/projects/<dir>/<session>.jsonl, which the CLI sends as the
    // transcript's session_id, and `session.id` on every metric, event and
    // span it exports. Prompts stay out of OTel (OTEL_LOG_USER_PROMPTS off);
    // this id is how the two meet. ADR-0024.
    const session = "6c3f7765-1c35-49d4-a661-8f60f5511d11";
    const cli = await grant(
      "search:read transcripts:write transcripts:read telemetry:write",
    );
    const event = structuredClone(logs);
    event.resourceLogs[0].scopeLogs[0].logRecords[0].attributes.push({
      key: "session.id",
      value: { stringValue: session },
    } as never);
    expect((await otlp(cli, "logs", JSON.stringify(event))).status).toBe(200);
    const sent = await SELF.fetch("http://localhost/mcp/transcripts", {
      method: "POST",
      headers: {
        authorization: `Bearer ${cli}`,
        "content-type": "application/json",
        host: "localhost",
      },
      body: JSON.stringify({
        client: "claude-code",
        device: "laptop",
        session_id: session,
        from: 0,
        turns: [{ kind: "human", text: "Fix the hedgerow flake", at: 1 }],
      }),
    });
    expect(sent.status, await sent.clone().text()).toBe(200);

    // What MotherDuck reads: the stored export request and its key.
    const [object] = (await env.BUNDLES.list({ prefix: "otel/logs/" })).objects;
    const userId = /\/user=([^/]+)\//.exec(object.key)?.[1];
    const stored = JSON.parse(
      (await (await env.BUNDLES.get(object.key))?.text()) ?? "",
    );
    const attributes: { key: string; value: { stringValue?: string } }[] =
      stored.resourceLogs[0].scopeLogs[0].logRecords[0].attributes;
    const otelSession = attributes.find((kv) => kv.key === "session.id")?.value
      .stringValue;

    // The documented join, scripts/otel/motherduck.sql, run on D1's side.
    const joined = await env.DB.prepare(
      "SELECT transcript_id FROM transcripts WHERE user_id = ? AND client = 'claude-code' AND session_id = ?",
    )
      .bind(userId ?? "", otelSession ?? "")
      .all<{ transcript_id: string }>();
    expect(otelSession).toBe(session);
    expect(joined.results).toHaveLength(1);
    expect(`transcript:${joined.results[0].transcript_id}`).toBe(
      (await sent.json<{ id: string }>()).id,
    );
  });
});

describe("retention", () => {
  it("deletes a removed member's otel/ prefixes and keeps everyone else's", async () => {
    const token = await grant("search:read telemetry:write");
    expect((await otlp(token, "logs", JSON.stringify(logs))).status).toBe(200);
    const [kept] = (await env.BUNDLES.list({ prefix: "otel/logs/" })).objects;
    const gone = "usr_removed";
    const keys = [
      `otel/logs/source=agent/user=${gone}/dt=2026-11-28/hour=10/1-a.json`,
      `otel/metrics/source=agent/user=${gone}/dt=2026-11-28/hour=10/1-b.json`,
      `otel/traces/source=valise/user=${gone}/dt=2026-11-28/hour=10/mcp.json`,
      "otel/traces/source=valise/user=anonymous/dt=2026-11-28/hour=10/mcp.json",
    ];
    for (const key of keys) await env.BUNDLES.put(key, "{}");

    const report = await purgeRemovedMembers(env);
    expect(report).toEqual({ members: 1, objects: 3, errors: [] });
    const left = (await env.BUNDLES.list({ prefix: "otel/" })).objects
      .map((object) => object.key)
      .sort();
    expect(left).toEqual([kept.key, keys[3]].sort());
  });
});

describe("MCP calls as spans", () => {
  it("parents a call on params._meta.traceparent and exports it for its hour", async () => {
    // Another file's call, logged late into this shared runtime (#36).
    await env.DB.prepare(
      `INSERT INTO mcp_calls (call_id, at, transport, user_id, agent, method, tool,
         outcome, status, duration_ms, trace_id, span_id)
       VALUES ('cal_late', ?, 'oauth', 'local', 'another-file', 'tools/call',
         'search', 'ok', 200, 1, ?, '1111111111111111')`,
    )
      .bind(Date.now(), "f".repeat(32))
      .run();
    await callMcp(
      "tools/call",
      { name: "list_ready", arguments: {}, _meta: { traceparent: PARENT } },
      AGENT,
    );
    // Since #36 another file's late call log can land in this runtime, so
    // every read here is this file's own calls. Moving the row to an hour of
    // its own keeps the export's counts exact even then.
    await env.DB.prepare("UPDATE mcp_calls SET at = ? WHERE agent = ?")
      .bind(SPAN_HOUR, AGENT)
      .run();
    const row = await env.DB.prepare(
      "SELECT at, trace_id, span_id, parent_span_id, jsonrpc_id, protocol_version FROM mcp_calls WHERE agent = ?",
    )
      .bind(AGENT)
      .first<{
        at: number;
        trace_id: string;
        span_id: string;
        parent_span_id: string;
        jsonrpc_id: string;
        protocol_version: string;
      }>();
    expect(row).toMatchObject({
      trace_id: "4bf92f3577b34da6a3ce929d0e0e4736",
      parent_span_id: "00f067aa0ba902b7",
      protocol_version: "2025-11-25",
    });
    expect(row?.span_id).toMatch(/^[0-9a-f]{16}$/);
    expect(row?.jsonrpc_id).toMatch(/^[0-9a-f-]{36}$/);

    const report = await exportMcpSpans(env, row?.at ?? 0);
    expect(report).toEqual({ files: 1, spans: 1 });
    const [object] = (await env.BUNDLES.list({ prefix: "otel/traces/" }))
      .objects;
    expect(object.key).toMatch(
      /^otel\/traces\/source=valise\/user=[^/]+\/dt=\d{4}-\d{2}-\d{2}\/hour=\d{2}\/mcp\.json$/,
    );
    const body = JSON.parse(
      (await (await env.BUNDLES.get(object.key))?.text()) ?? "",
    );
    const span = body.resourceSpans[0].scopeSpans[0].spans[0];
    expect(span).toMatchObject({
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      parentSpanId: "00f067aa0ba902b7",
      spanId: row?.span_id,
      name: "tools/call list_ready",
      kind: 2,
      status: { code: 0 },
    });
    const attributes = Object.fromEntries(
      span.attributes.map((kv: { key: string; value: unknown }) => [
        kv.key,
        kv.value,
      ]),
    );
    expect(attributes).toMatchObject({
      "mcp.method.name": { stringValue: "tools/call" },
      "gen_ai.tool.name": { stringValue: "list_ready" },
      "gen_ai.operation.name": { stringValue: "execute_tool" },
      "valise.outcome": { stringValue: "ok" },
    });
    // Arguments are a member's content; the span never carries them.
    expect(JSON.stringify(span)).not.toContain("arguments");

    // A rerun of the same hour overwrites rather than duplicates.
    await exportMcpSpans(env, row?.at ?? 0);
    expect(
      (await env.BUNDLES.list({ prefix: "otel/traces/" })).objects,
    ).toHaveLength(1);
  });

  it("falls back to the HTTP traceparent header, then to a new trace", async () => {
    await callMcp("tools/list", {}, AGENT, undefined, {
      traceparent: PARENT,
    });
    await callMcp("tools/list", {}, AGENT);
    const { results } = await env.DB.prepare(
      "SELECT trace_id, parent_span_id FROM mcp_calls WHERE agent = ? ORDER BY at, rowid",
    )
      .bind(AGENT)
      .all<{ trace_id: string; parent_span_id: string | null }>();
    expect(results[0]).toEqual({
      trace_id: "4bf92f3577b34da6a3ce929d0e0e4736",
      parent_span_id: "00f067aa0ba902b7",
    });
    expect(results[1].trace_id).toMatch(/^[0-9a-f]{32}$/);
    expect(results[1].trace_id).not.toBe("4bf92f3577b34da6a3ce929d0e0e4736");
    expect(results[1].parent_span_id).toBeNull();
  });
});

describe("the span shape", () => {
  it("rejects malformed and all-zero trace context", () => {
    expect(parseTraceparent("00-abc-def-01")).toBeNull();
    expect(
      parseTraceparent(
        "00-00000000000000000000000000000000-00f067aa0ba902b7-01",
      ),
    ).toBeNull();
    expect(spanContext("garbage").parentSpanId).toBeNull();
  });

  it("marks a tool error and names a bodyless GET by its verb", () => {
    const base = {
      trace_id: "4bf92f3577b34da6a3ce929d0e0e4736",
      span_id: "00f067aa0ba902b7",
      parent_span_id: null,
      at: 1_794_000_000_000,
      duration_ms: 12,
      tool: null,
      args_json: null,
      jsonrpc_id: null,
      protocol_version: null,
      transport: "oauth",
      user_id: "u1",
      agent: null,
      client: null,
      session: null,
      session_name: null,
      client_info: null,
      required_scope: null,
      error_code: null,
      result_bytes: null,
      target_id: null,
    };
    const failed = mcpServerSpan({
      ...base,
      method: "tools/call",
      tool: "fetch",
      http_method: "POST",
      outcome: "tool_error",
      status: 200,
    });
    expect(failed.status).toEqual({ code: 2, message: "tool_error" });
    expect(failed.endTimeUnixNano).toBe("1794000000012000000");

    const probe = mcpServerSpan({
      ...base,
      method: "GET",
      http_method: "GET",
      outcome: "ok",
      status: 405,
    });
    expect(probe.name).toBe("GET");
    expect(probe.attributes.map((kv) => kv.key)).not.toContain(
      "mcp.method.name",
    );
  });
});

async function otlp(
  token: string,
  signal: string,
  body: BodyInit,
  headers: Record<string, string> = {},
): Promise<Response> {
  return SELF.fetch(`http://localhost/mcp/otlp/v1/${signal}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      host: "localhost",
      ...headers,
    },
    body,
  });
}

async function grant(scope: string): Promise<string> {
  const registered = await SELF.fetch("http://localhost/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Valise CLI test",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(registered.status).toBe(201);
  const client = await registered.json<{ client_id: string }>();
  const verifier = "t".repeat(64);
  const authorize = new URL("http://localhost/authorize");
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: REDIRECT,
    scope,
    resource: "http://localhost/mcp",
    code_challenge: await pkceChallenge(verifier),
    code_challenge_method: "S256",
    state: "cli-state",
  }).toString();
  const session = await browserSession();
  const consent = await SELF.fetch(authorize, {
    headers: { cookie: session },
  });
  expect(consent.status).toBe(200);
  const page = await consent.text();
  const approved = await SELF.fetch("http://localhost/authorize", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie: `${session}; ${consent.headers.get("set-cookie")?.split(";")[0]}`,
    },
    body: new URLSearchParams({
      handle: /name="handle" value="([^"]+)"/.exec(page)?.[1] ?? "",
      decision: "approve",
    }),
    redirect: "manual",
  });
  expect(approved.status).toBe(302);
  const redirected = new URL(approved.headers.get("location") ?? "");
  const token = await SELF.fetch("http://localhost/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: redirected.searchParams.get("code") ?? "",
      redirect_uri: REDIRECT,
      client_id: client.client_id,
      code_verifier: verifier,
      resource: "http://localhost/mcp",
    }),
  });
  expect(token.status).toBe(200);
  return (await token.json<{ access_token: string }>()).access_token;
}

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
