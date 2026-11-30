import { ApplicationShell } from "~/components/ui";
import {
  action as memoryAction,
  loader as memoryLoader,
} from "~/console/memories.server";
import { MemoryList } from "~/features/memories/list";
import { MemorySections } from "~/features/memories/sections";
import type { Route } from "./+types/memories";

/*
 * The nightly review's `?tab=review` was removed with it (ADR-0025); an old
 * link to it now lands on all memories.
 */

export async function loader(args: Route.LoaderArgs) {
  return memoryLoader(args);
}

export async function action(args: Route.ActionArgs) {
  return memoryAction(args);
}

export default function Memories({ loaderData }: Route.ComponentProps) {
  return (
    <ApplicationShell
      title="Memories"
      lede="Archiving removes a memory from the next agent search without deleting it. Every edit keeps the text it replaced, under History."
      sections={
        <MemorySections current="all" questions={loaderData.questions} />
      }
    >
      <MemoryList loaderData={loaderData} />
    </ApplicationShell>
  );
}
