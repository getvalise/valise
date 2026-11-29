import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { placeOnBoard, saveBoardConfig } from "~/concepts/board";
import { loadBriefRows } from "~/concepts/startup-brief";
import { listReady } from "~/concepts/todos";

// Real workerd/D1. list_ready and get_brief put the board's Today column
// first (todo:tdo_022b471e-6dd8-4f76-afa2-0b564aa2f9fc, ADR-0003 amendment
// of 2026-11-29).
const db = env.DB;
const user = "local";

afterEach(async () => {
  for (const table of ["todos", "todo_boards", "todo_board_order"])
    await db.prepare(`DELETE FROM ${table}`).run();
});

async function todo(
  id: string,
  at: number,
  tags: string[] = [],
  project = "p",
  state = "pending",
) {
  await db
    .prepare(
      `INSERT INTO todos (todo_id, user_id, title, project, tags_json, state,
         source_agent, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'vitest', ?, ?)`,
    )
    .bind(id, user, `To-do ${id}`, project, JSON.stringify(tags), state, at, at)
    .run();
}

const ready = async (project?: string) =>
  (await listReady(db, user, project, 20)).map((row) =>
    row.id.slice("todo:".length),
  );

const brief = async (project: string | null = null) =>
  (
    await loadBriefRows(db, user, { now: 10_000, since: 0, project })
  ).ready.todos.map((row) => row.id.slice("todo:".length));

describe("today first", () => {
  it("lists the Today column first in board order, then the rest newest first", async () => {
    await todo("old-today", 100, ["column:today"]);
    await todo("new-today", 300, ["Column:Today", "x"]);
    await todo("fresh", 500);
    await todo("week", 400, ["column:week"]);
    await todo("stale", 50);
    // Never moved: board order is creation order.
    expect(await ready()).toEqual([
      "old-today",
      "new-today",
      "fresh",
      "week",
      "stale",
    ]);
    // A move on the board reorders the column, and both reads follow it.
    await placeOnBoard(db, user, "new-today", { position: "top" });
    expect(await ready()).toEqual([
      "new-today",
      "old-today",
      "fresh",
      "week",
      "stale",
    ]);
    expect(await brief()).toEqual([
      "new-today",
      "old-today",
      "fresh",
      "week",
      "stale",
    ]);
  });

  it("reads the Today tag from the board configuration, the project's own first", async () => {
    await todo("now", 100, ["now"]);
    await todo("today", 200, ["column:today"]);
    await todo("recent", 300);
    // The built-in six map Today to column:today.
    expect(await ready()).toEqual(["today", "recent", "now"]);
    // A renamed Today column on the default board maps to another tag.
    await saveBoardConfig(db, user, "", [
      { name: "Inbox", tag: null },
      { name: "Now", tag: "now", today: true },
    ]);
    expect(await ready()).toEqual(["now", "recent", "today"]);
    expect(await brief()).toEqual(["now", "recent", "today"]);
    // A project with its own columns uses its own Today when it is named.
    await saveBoardConfig(db, user, "p", [
      { name: "Backlog", tag: null },
      { name: "Today", tag: "column:today", today: true },
    ]);
    expect(await ready("p")).toEqual(["today", "recent", "now"]);
    expect(await brief("p")).toEqual(["today", "recent", "now"]);
    // A board with no Today column leaves the order as it was.
    await saveBoardConfig(db, user, "p", [{ name: "All", tag: null }]);
    expect(await ready("p")).toEqual(["recent", "today", "now"]);
  });

  it("still lists only ready to-dos", async () => {
    await todo("done-today", 100, ["column:today"], "p", "done");
    await todo("blocked-today", 200, ["column:today"], "p", "blocked");
    await todo("open", 300);
    expect(await ready()).toEqual(["open"]);
    expect(await brief()).toEqual(["open"]);
  });
});
