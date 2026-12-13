import { inspectable } from "~/concepts/mentions";
import { requireConsoleActor } from "~/console/context.server";
import { readInspected } from "~/console/inspect.server";
import type { Route } from "./+types/inspect";

/**
 * One `?id=todo:tdo_…` or `?id=memory:mem_…` as the pane beside a doc shows
 * it, as JSON. A resource route, loaded by a fetcher when a card on a doc is
 * clicked, so opening the pane never re-runs the doc's loader. ADR-0029,
 * amendment of 2026-12-13.
 */
export async function loader({ context, request }: Route.LoaderArgs) {
  const actor = await requireConsoleActor(context, request);
  const id = inspectable(new URL(request.url).searchParams.get("id"));
  if (!id) throw new Response("A todo: or memory: id.", { status: 400 });
  return Response.json({
    inspected: await readInspected(actor.store, id),
  });
}
