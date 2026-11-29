import {
  consoleCeremony,
  requireSameOriginAction,
} from "~/console/context.server";
import {
  authorizeRegistration,
  beginApproval,
  beginRegistration,
  finishApproval,
  finishRegistration,
} from "~/console/passkeys.server";
import type { Route } from "./+types/passkeys";

/**
 * The passkey ceremonies' round trips, as JSON (ADR-0023). A resource route:
 * the page's script posts each step here and hands the options to
 * `navigator.credentials`. Only the console's cookie session, from the
 * console's own origin, reaches it.
 */

const MAX_BODY_BYTES = 32 * 1024;

export async function action({ context, request }: Route.ActionArgs) {
  requireSameOriginAction(request);
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) {
    return Response.json({ ok: false, error: "Too large." }, { status: 413 });
  }
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw);
  } catch {
    return Response.json({ ok: false, error: "Not JSON." }, { status: 400 });
  }
  const ceremony = await consoleCeremony(context, request);
  const challengeId = String(body.challengeId ?? "");
  const result = await (async () => {
    switch (body.step) {
      case "register-begin":
        return beginRegistration(ceremony);
      case "register-authorize":
        return authorizeRegistration(
          ceremony,
          challengeId,
          body.assertion as never,
        );
      case "register-finish":
        return finishRegistration(
          ceremony,
          challengeId,
          body.credential as never,
          body.name,
        );
      case "approve-begin":
        return beginApproval(ceremony, body.versionHash);
      case "approve-finish":
        return finishApproval(
          ceremony,
          challengeId,
          body.versionHash,
          body.assertion as never,
        );
      default:
        return { ok: false as const, code: "step", error: "Unknown step." };
    }
  })();
  return Response.json(result, {
    status: result.ok ? 200 : 409,
    headers: { "cache-control": "no-store" },
  });
}
