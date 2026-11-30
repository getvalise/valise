import { assetIdOf } from "~/concepts/assets";
import { requireConsoleActor } from "~/console/context.server";
import type { Route } from "./+types/library-page";

/**
 * Any HTML file of the owner's, opened as a page: a 303 to a signed view on
 * the pages host, of the current version or of `?version=`. The page
 * renders with an opaque origin and sends no cookie, so the signature in the
 * path is what lets it load. Every HTML file opens this way, shared or not;
 * a bookmark's snapshot opens in the archive viewer instead. ADR-0026,
 * amendment of 2026-11-30.
 */
export async function loader({ context, request, params }: Route.LoaderArgs) {
  const actor = await requireConsoleActor(context, request);
  const id = assetIdOf(params.assetId);
  const url = new URL(request.url);
  const asked = url.searchParams.get("version");
  const version = asked && /^\d{1,6}$/.test(asked) ? Number(asked) : undefined;
  const location = id
    ? await actor.store.library.pageView(id, url.origin, version)
    : null;
  if (location === null)
    throw new Response("This file is no longer available as a page.", {
      status: 404,
    });
  return new Response(null, {
    status: 303,
    headers: { location, "cache-control": "private, no-store" },
  });
}
