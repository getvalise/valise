import { mcpPrincipal } from "~/auth/principal";
import { OTLP_PREFIX, receiveOtlp } from "~/otel/receiver";
import { mcpTenantStore } from "~/store/tenant.server";

/**
 * `POST /mcp/otlp/v1/{traces,logs,metrics}`: a member's agents export OTLP/HTTP
 * JSON here. Behind the OAuth provider with `/mcp`, like `/mcp/transcripts`:
 * the Valise CLI's grant opens it once it holds `telemetry:write`, and so
 * does a console-minted bearer token with that scope. Plain HTTP, not MCP:
 * the writer is an exporter, not a model, and ADR-0003 adds no tool without a
 * user intent. ADR-0024.
 */

export { OTLP_PREFIX };

type OtlpEnv = Parameters<typeof mcpTenantStore>[0] & { BUNDLES: R2Bucket };

export async function handleOtlp(
  request: Request,
  env: OtlpEnv,
  ctx: ExecutionContext,
): Promise<Response> {
  const principal = mcpPrincipal(ctx);
  if (principal === null) {
    return refuse(
      401,
      { error: "invalid_token" },
      'Bearer error="invalid_token"',
    );
  }
  const scope = "telemetry:write";
  if (!principal.scopes.includes(scope)) {
    return refuse(
      403,
      { error: "insufficient_scope", scope },
      `Bearer error="insufficient_scope", scope="${scope}"`,
    );
  }
  // Admission: a member whose account is not verified has no tenant, and no
  // telemetry is kept for them.
  const bound = await mcpTenantStore(env, ctx);
  if (bound === null) {
    return refuse(
      401,
      { error: "invalid_token" },
      'Bearer error="invalid_token"',
    );
  }
  return receiveOtlp(request, env, principal.userId);
}

function refuse(status: number, body: unknown, challenge: string): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "www-authenticate": challenge,
    },
  });
}
