import { mentionKind } from "~/concepts/mentions";
import { statusEntry } from "~/concepts/todo-activity";
import type { TodoRef } from "~/concepts/todo-contracts";
import type { TodoState, TodoUpdate } from "~/concepts/todos";
import type { ConsoleActor } from "~/console/context.server";

/**
 * What the pane beside a doc shows for one mentioned id, ADR-0029 amendment
 * of 2026-12-13. Read-only: the item is edited in its own pane.
 */
export type Inspected =
  | {
      kind: "todo";
      id: string;
      title: string;
      state: TodoState;
      project: string | null;
      tags: string[];
      refs: TodoRef[];
      body: string;
      blockedOn: string | null;
      /** The update the status line reads, its body left out. */
      status: TodoUpdate | null;
    }
  | {
      kind: "memory";
      id: string;
      title: string;
      type: string;
      project: string | null;
      tags: string[];
      body: string;
      updatedAt: number;
    }
  /** Archived is deleted for the console: it has no pane to open it in. */
  | { kind: "archived"; id: string; title: string }
  | { kind: "missing"; id: string; of: "todo" | "memory" };

/**
 * One to-do (the row, then its log for the status line) or one memory (the
 * row, or its card's title once archived). An id the reader does not own
 * reads as missing, as a deleted one does, so the pane says the same thing
 * for both.
 */
export async function readInspected(
  store: Pick<ConsoleActor["store"], "todos" | "memories" | "mentions">,
  id: string,
): Promise<Inspected> {
  const bare = id.slice(id.indexOf(":") + 1);
  if (mentionKind(id) === "memory") {
    const memory = await store.memories.get(bare);
    if (!memory) {
      // The card reads "archived" for one; the pane says the same.
      const card = (await store.mentions([id]))[id];
      return card?.state === "archived"
        ? { kind: "archived", id, title: card.title }
        : { kind: "missing", id, of: "memory" };
    }
    return {
      kind: "memory",
      id,
      title: memory.title || firstLine(memory.body),
      type: memory.type,
      project: memory.project,
      tags: memory.tags,
      body: memory.body,
      updatedAt: memory.updatedAt,
    };
  }
  const todo = await store.todos.get(bare);
  if (!todo) return { kind: "missing", id, of: "todo" };
  const entry = statusEntry(await store.todos.thread(bare));
  return {
    kind: "todo",
    id,
    title: todo.title,
    state: todo.state,
    project: todo.project,
    tags: todo.tags,
    refs: todo.refs,
    body: todo.body,
    blockedOn: todo.blockedOn,
    status: entry ? { ...entry, body: "" } : null,
  };
}

function firstLine(body: string): string {
  return (
    body
      .split("\n")
      .map((line) => line.replace(/^#+\s*/, "").trim())
      .find(Boolean) ?? "Untitled memory"
  );
}
