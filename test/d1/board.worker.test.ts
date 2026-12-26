import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import {
  columnIndexOf,
  DEFAULT_COLUMNS,
  moveTags,
  parseColumns,
  placeOnBoard,
  rankBetween,
  readBoardConfig,
  readTodayTag,
  saveBoardConfig,
} from "~/concepts/board";
import { listBoardTodos } from "~/concepts/todos";

// Real workerd/D1. docs/design/board.md is the contract under test.
const db = env.DB;
const user = "local";

afterEach(async () => {
  for (const table of [
    "todo_updates",
    "todo_comments",
    "todo_attachments",
    "objects",
    "todos",
    "todo_boards",
    "todo_board_order",
  ])
    await db.prepare(`DELETE FROM ${table}`).run();
});

async function todo(
  id: string,
  created: number,
  tags: string[] = [],
  extra: { state?: string; completed?: number; project?: string } = {},
) {
  await db
    .prepare(
      `INSERT INTO todos (todo_id, user_id, title, project, tags_json, state,
         source_agent, created_at, updated_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, 'vitest', ?, ?, ?)`,
    )
    .bind(
      id,
      user,
      `To-do ${id}`,
      extra.project ?? "p",
      JSON.stringify(tags),
      extra.state ?? "pending",
      created,
      created,
      extra.completed ?? null,
    )
    .run();
}

const ids = async (filters = { project: "p" }) =>
  (await listBoardTodos(db, user, filters, 0, 500)).cards.map((card) =>
    card.id.slice("todo:".length),
  );

describe("columns", () => {
  it("places a card in the first column whose tag it carries, done in Done, the rest in Backlog", () => {
    const columns = [...DEFAULT_COLUMNS];
    expect(columnIndexOf({ state: "pending", tags: [] }, columns)).toBe(0);
    expect(
      columnIndexOf({ state: "claimed", tags: ["Column:Week"] }, columns),
    ).toBe(2);
    expect(
      columnIndexOf(
        { state: "pending", tags: ["column:sometime", "column:today"] },
        columns,
      ),
    ).toBe(1);
    expect(
      columnIndexOf({ state: "done", tags: ["column:today"] }, columns),
    ).toBe(5);
    // MeOS tagged column:done without completing; such a card shows in Done.
    expect(
      columnIndexOf({ state: "pending", tags: ["column:done"] }, columns),
    ).toBe(5);
  });

  it("moves with one tag edit: drop the board's tags and stray column: tags, add the target's", () => {
    const columns = [...DEFAULT_COLUMNS];
    expect(
      moveTags(columns[1], columns, ["column:week", "column:old", "duckdb"]),
    ).toEqual({ add: ["column:today"], remove: ["column:week", "column:old"] });
    expect(moveTags(columns[0], columns, ["column:today", "x"])).toEqual({
      add: [],
      remove: ["column:today"],
    });
    expect(moveTags(columns[1], columns, ["column:today"])).toEqual({
      add: [],
      remove: [],
    });
  });

  it("refuses a column set without exactly one catch-all, with a repeated tag, or two Todays", () => {
    const named = (tag: string | null, rest = {}) => ({
      name: "C",
      tag,
      ...rest,
    });
    expect(parseColumns([named("a"), named("b")])).toEqual({
      error: expect.stringContaining("Exactly one column has no tag"),
    });
    expect(parseColumns([named(null), named("a"), named("A")])).toEqual({
      error: 'Two columns map to the tag "A".',
    });
    expect(
      parseColumns([
        named(null),
        named("a", { today: true }),
        named("b", { today: true }),
      ]),
    ).toEqual({ error: "Only one column can be Today." });
    expect(parseColumns([named(null), named("a b")])).toEqual({
      error: expect.stringContaining("has a space"),
    });
    expect(parseColumns([...DEFAULT_COLUMNS])).toEqual({
      columns: [...DEFAULT_COLUMNS],
    });
  });
});

describe("config", () => {
  it("reads the project's row, then the default, then the built-in six, and names the Today tag", async () => {
    expect(await readBoardConfig(db, user, "p")).toEqual({
      columns: [...DEFAULT_COLUMNS],
      source: "builtin",
    });
    expect(await readTodayTag(db, user)).toBe("column:today");
    const mine = [
      { name: "Inbox", tag: null },
      { name: "Now", tag: "now", today: true },
    ];
    await saveBoardConfig(db, user, "", mine);
    expect((await readBoardConfig(db, user, "p")).source).toBe("default");
    expect(await readTodayTag(db, user)).toBe("now");
    await saveBoardConfig(db, user, "p", [{ name: "Only", tag: null }]);
    expect(await readBoardConfig(db, user, "p")).toEqual({
      columns: [{ name: "Only", tag: null }],
      source: "project",
    });
    // Another project still reads the default; the person's Today is the default's.
    expect((await readBoardConfig(db, user, "q")).columns).toEqual(mine);
    expect(await readTodayTag(db, user)).toBe("now");
    await saveBoardConfig(db, user, "p", null);
    expect((await readBoardConfig(db, user, "p")).source).toBe("default");
  });

  it("falls back to the built-in six and says so when a stored row is unreadable", async () => {
    await db
      .prepare(
        "INSERT INTO todo_boards (user_id, project, columns_json, updated_at) VALUES (?, '', ?, 0)",
      )
      .bind(user, '[{"name":"x","tag":"y"}]')
      .run();
    expect(await readBoardConfig(db, user, null)).toEqual({
      columns: [...DEFAULT_COLUMNS],
      source: "builtin",
      unreadable: true,
    });
  });
});

describe("order", () => {
  it("ranks never-moved cards by creation, so a new one lands last", async () => {
    await todo("a", 100);
    await todo("b", 200);
    await todo("c", 300);
    expect(await ids()).toEqual(["a", "b", "c"]);
  });

  it("places a card between its neighbours, at the top or the bottom, and every filtered board shows the same order", async () => {
    await todo("a", 100);
    await todo("b", 200, ["x"]);
    await todo("c", 300);
    await todo("d", 400, ["x"], { project: "other" });
    await placeOnBoard(db, user, "c", {
      position: "between",
      before: "a",
      after: "b",
    });
    expect(await ids()).toEqual(["a", "c", "b"]);
    await placeOnBoard(db, user, "b", { position: "top" });
    expect(await ids()).toEqual(["b", "a", "c"]);
    await placeOnBoard(db, user, "b", { position: "bottom" });
    expect(await ids()).toEqual(["a", "c", "b"]);
    // Top is past every open card's rank, in any project or column.
    await placeOnBoard(db, user, "d", { position: "top" });
    expect(await ids({ tags: ["x"] } as never)).toEqual(["d", "b"]);
  });

  it("re-ranks the column as shown when its neighbours are too close to split", async () => {
    await todo("a", 100);
    await todo("b", 100);
    await todo("c", 100);
    expect(rankBetween(100, 100, 0)).toBeNull();
    await placeOnBoard(db, user, "c", {
      position: "between",
      before: "a",
      after: "b",
      order: ["a", "c", "b"],
    });
    expect(await ids()).toEqual(["a", "c", "b"]);
  });

  it("shows open cards in rank order, then done ones newest first within the window, and counts the rest", async () => {
    await todo("open", 100);
    await todo("old", 50, [], { state: "done", completed: 1_000 });
    await todo("new", 60, [], { state: "done", completed: 3_000 });
    await todo("newer", 70, [], { state: "done", completed: 4_000 });
    const board = await listBoardTodos(db, user, { project: "p" }, 2_000, 500);
    expect(board.cards.map((card) => card.id)).toEqual([
      "todo:open",
      "todo:newer",
      "todo:new",
    ]);
    expect(board.inScope).toBe(3);
    expect(board.olderDone).toBe(1);
    const capped = await listBoardTodos(db, user, { project: "p" }, 2_000, 2);
    expect(capped.cards).toHaveLength(2);
    expect(capped.inScope).toBe(3);
  });

  it("leaves canceled to-dos off, counted under the same filters, and keeps failed ones", async () => {
    await todo("open", 100);
    await todo("failed", 200, [], { state: "failed" });
    await todo("canceled", 300, [], { state: "canceled" });
    await todo("elsewhere", 400, [], { state: "canceled", project: "other" });
    const board = await listBoardTodos(db, user, { project: "p" }, 0, 500);
    expect(board.cards.map((card) => card.id)).toEqual([
      "todo:open",
      "todo:failed",
    ]);
    expect(board.inScope).toBe(2);
    expect(board.canceled).toBe(1);
    expect((await listBoardTodos(db, user, {}, 0, 500)).canceled).toBe(2);
  });

  it("counts each card's updates with a body, its comments and its files", async () => {
    await todo("busy", 100);
    await todo("bare", 200);
    await db.batch([
      db.prepare(
        `INSERT INTO todo_updates (update_id, todo_id, kind, author, body, created_at)
         VALUES ('u1', 'busy', 'progress', 'a', 'Read the code.', 101),
                ('u2', 'busy', 'progress', 'a', 'Wrote the fix.', 102),
                ('u3', 'busy', 'claim', 'a', '', 103)`,
      ),
      db.prepare(
        `INSERT INTO todo_comments (comment_id, todo_id, author, source_client, body, created_at)
         VALUES ('c1', 'busy', 'owner', 'web', 'Which branch?', 104)`,
      ),
      db.prepare(
        `INSERT INTO objects (object_id, user_id, r2_key, name, content_type, size, sha256, created_at)
         VALUES ('o1', '${user}', 'u/${user}/objects/o1', 'a.png', 'image/png', 1, '${"0".repeat(64)}', 105)`,
      ),
      db.prepare(
        `INSERT INTO todo_attachments (todo_id, object_id, created_at)
         VALUES ('busy', 'o1', 105)`,
      ),
    ]);
    const { cards } = await listBoardTodos(db, user, { project: "p" }, 0, 500);
    const counts = cards.map(({ id, updates, files }) => ({
      id,
      updates,
      files,
    }));
    // The claim row has no body, so it is not an update a reader can open.
    expect(counts).toEqual([
      { id: "todo:busy", updates: 3, files: 1 },
      { id: "todo:bare", updates: 0, files: 0 },
    ]);
  });
});
