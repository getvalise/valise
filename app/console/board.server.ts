import {
  BOARD_LIMIT,
  type BoardColumn,
  type BoardView,
  catchAllIndex,
  DONE_WINDOW_DAYS,
  doneIndex,
  moveTags,
  parseColumns,
} from "~/concepts/board";
import type { ListFilters } from "~/concepts/list-filters";
import type { ConsoleActor } from "~/console/context.server";

/** The console's store or a first-party app's (ADR-0028): both carry these. */
type Store = Pick<ConsoleActor["store"], "board" | "todos">;

/**
 * The board's columns and cards for these filters: the person's columns for
 * the project (or their default), and every card in scope in board order.
 * docs/design/board.md.
 */
export async function readBoard(
  store: Store,
  filters: ListFilters,
): Promise<BoardView> {
  const since = Math.floor(Date.now() / 1000) - DONE_WINDOW_DAYS * 86_400;
  const [config, found] = await Promise.all([
    store.board.config(filters.project ?? null),
    store.board.cards({ ...filters, page: undefined }, since, BOARD_LIMIT),
  ]);
  // Without a Done column no foot names what left the board.
  const hasDone = doneIndex(config.columns) >= 0;
  return {
    columns: config.columns,
    source: config.source,
    unreadable: Boolean(config.unreadable),
    cards: found.cards,
    left: Math.max(0, found.inScope - found.cards.length),
    olderDone: hasDone ? found.olderDone : 0,
    canceled: hasDone ? found.canceled : 0,
  };
}

export type BoardMoveResult =
  | { ok: true }
  | { ok: false; status: number; error: string };

/**
 * One card moved: from a drag or the hydrated menu (`board-move`, the target
 * column by its tag), or from the menu with scripting off (`board-move-menu`,
 * the column by its index on the board as drawn). A move to Done completes
 * the to-do through the coordinator (ADR-0002) and leaves its tags; a move
 * out of Done reopens it the same way first. Any other move is one tag edit
 * and one rank write.
 */
export async function moveOnBoard(
  store: Store,
  form: FormData,
  filters: ListFilters,
): Promise<BoardMoveResult> {
  const id = String(form.get("id") ?? "");
  if (!id.startsWith("todo:"))
    throw new Response("Invalid to-do id.", { status: 400 });
  const bare = id.slice("todo:".length);
  const { columns } = await store.board.config(filters.project ?? null);
  let target: BoardColumn | undefined;
  let position: "top" | "bottom" | "between";
  if (form.get("intent") === "board-move-menu") {
    const [index, end] = String(form.get("to") ?? "").split(":");
    target = columns[Number(index)];
    position = end === "top" ? "top" : "bottom";
  } else {
    const wanted = String(form.get("column") ?? "").toLowerCase();
    target =
      form.get("target") === "done"
        ? columns[doneIndex(columns)]
        : wanted === ""
          ? columns[catchAllIndex(columns)]
          : columns.find(
              (column) => !column.done && column.tag?.toLowerCase() === wanted,
            );
    const asked = form.get("position");
    position =
      asked === "top" || asked === "between" ? asked : ("bottom" as const);
  }
  const refuse = (error: string, status = 409) =>
    ({ ok: false, status, error }) as const;
  if (!target)
    return refuse("that column is no longer on this board. Reload it.");
  const todo = await store.todos.get(bare);
  if (todo === null) return refuse("it was deleted.", 404);

  if (target.done) {
    if (todo.state === "done") return { ok: true };
    const moved = await store.todos.overrideState(
      id,
      "done",
      "completed from the board",
    );
    return moved.ok ? { ok: true } : refuse(moved.reason);
  }
  if (todo.state === "done") {
    const moved = await store.todos.overrideState(
      id,
      "pending",
      `reopened in ${target.name} from the board`,
    );
    if (!moved.ok) return refuse(moved.reason);
  } else if (!["pending", "claimed", "blocked"].includes(todo.state)) {
    return refuse(`a ${todo.state} to-do does not move on the board.`);
  }
  const change = moveTags(target, columns, todo.tags);
  if (change.add.length || change.remove.length) {
    const tagged = await store.todos.editTags(bare, {
      add_tags: change.add,
      remove_tags: change.remove,
    });
    if ("error" in tagged) return refuse(tagged.error);
  }
  await store.board.place(bare, {
    position,
    before: bareId(form.get("before")),
    after: bareId(form.get("after")),
    order: String(form.get("order") ?? "")
      .split(",")
      .flatMap((one) => bareId(one) ?? []),
  });
  return { ok: true };
}

function bareId(value: ReturnType<FormData["get"]>): string | undefined {
  const text = String(value ?? "");
  return text.startsWith("todo:") ? text.slice("todo:".length) : undefined;
}

export type ColumnsReply = {
  columnsDraft?: BoardColumn[];
  columnsError?: string;
  columnsSaved?: boolean;
};

/** The posted rows, in the order the form held them. */
function draftFrom(form: FormData): BoardColumn[] {
  const names = form.getAll("name").map(String);
  const tags = form.getAll("tag").map((tag) => String(tag).trim());
  const done = form.get("done");
  const today = form.get("today");
  return names.map((name, index) => ({
    name,
    tag: tags[index] ? tags[index] : null,
    ...(done !== null && Number(done) === index ? { done: true } : {}),
    ...(today !== null && Number(today) === index ? { today: true } : {}),
  }));
}

/**
 * One add, remove or reorder on a draft. The no-script editor posts each of
 * these and gets its draft back; the hydrated one does them in place.
 */
export function applyColumnOp(
  rows: readonly BoardColumn[],
  op: string,
): BoardColumn[] {
  const [verb, raw] = op.split(":");
  const index = Number(raw);
  const next = [...rows];
  if (verb === "add") return [...next, { name: "", tag: null }];
  if (verb === "remove") return next.filter((_, at) => at !== index);
  const to = verb === "up" ? index - 1 : verb === "down" ? index + 1 : -1;
  if (to < 0 || to >= next.length || index < 0 || index >= next.length)
    return next;
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

/**
 * The column editor's post. Save writes the person's default, or the
 * project's own row when "Only for" is ticked; saving the default from a
 * project board that had its own row removes that row, so the board shows
 * what was saved. Reset removes the row being edited.
 */
export async function saveColumns(
  store: Store,
  form: FormData,
  filters: ListFilters,
): Promise<ColumnsReply> {
  const op = String(form.get("op") ?? "save");
  const project =
    filters.project && form.get("scope") === "project" ? filters.project : "";
  if (op === "reset") {
    await store.board.saveConfig(project, null);
    return { columnsSaved: true };
  }
  const draft = draftFrom(form);
  if (op !== "save") return { columnsDraft: applyColumnOp(draft, op) };
  const parsed = parseColumns(draft);
  if ("error" in parsed)
    return { columnsDraft: draft, columnsError: parsed.error };
  await store.board.saveConfig(project, parsed.columns);
  if (project === "" && filters.project)
    await store.board.saveConfig(filters.project, null);
  return { columnsSaved: true };
}
