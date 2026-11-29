import { assetIdOf } from "~/concepts/assets";
import { requireConsoleActor } from "~/console/context.server";
import type { Route } from "./+types/library-page";

/**
 * A published page, for its owner's session: a 303 to a signed view on the
 * pages host. The page renders with an opaque origin and sends no cookie, so
 * the signature in the path is what lets it load. ADR-0026.
 */
export async function loader({ context, request, params }: Route.LoaderArgs) {
  const actor = await requireConsoleActor(context, request);
  const id = assetIdOf(params.assetId);
  const page = id ? await actor.store.library.page(id) : null;
  const location = page
    ? await actor.store.library.pageView(page, new URL(request.url).origin)
    : null;
  if (location === null)
    throw new Response("No page is published from this file.", {
      status: 404,
    });
  return new Response(null, {
    status: 303,
    headers: { location, "cache-control": "private, no-store" },
  });
}
