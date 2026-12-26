/**
 * The to-do board: columns over a person's to-dos, where a column is a tag.
 * A card sits in the first column, left to right, whose tag it carries; one
 * column has no tag and takes the rest. Moving a card is one tag edit, and
 * dropping it on Done completes it through the coordinator. Order within a
 * column is one rank per person (`todo_board_order`). docs/design/board.md.
 *
 * No Worker types beyond D1 here: the browser imports the pure half.
 */

import type { ConsoleTodo } from "./todos";

/** A column as a person configured it. */
export type BoardColumn = {
  name: string;
  /** The tag a card carries to sit here; null for the catch-all column. */
  tag: string | null;
  /** Holds completed to-dos; a drop here completes the card. */
  done?: boolean;
  /** The column `list_ready` and `get_brief` list first. */
  today?: boolean;
};

export type BoardConfig = {
  columns: BoardColumn[];
  /** Which row the columns came from: a project's, the person's default, or the built-in. */
  source: "project" | "default" | "builtin";
  /** Set when a stored row could not be read and the built-in stands in. */
  unreadable?: boolean;
};

/**
 * A card: the to-do, its rank, and two counts its footer shows without
 * loading the thread: updates with a body plus comments, and attached files.
 */
export type BoardCard = ConsoleTodo & {
  rank: number;
  updates: number;
  files: number;
};

/** What the page draws: the columns and the cards in scope, in board order. */
export type BoardView = {
  columns: BoardColumn[];
  source: BoardConfig["source"];
  unreadable: boolean;
  cards: BoardCard[];
  /** Cards the filters match past the board's limit. */
  left: number;
  /** Done to-dos completed before the window, under the same filters. */
  olderDone: number;
  /** Canceled to-dos under the same filters; they have no card. */
  canceled: number;
};

/** MeOS's six, with its `column:` vocabulary, so cards it placed land here. */
export const DEFAULT_COLUMNS: readonly BoardColumn[] = Object.freeze([
  { name: "Backlog", tag: null },
  { name: "Today", tag: "column:today", today: true },
  { name: "This week", tag: "column:week" },
  { name: "Sometime", tag: "column:sometime" },
  { name: "In progress", tag: "column:in-progress" },
  { name: "Done", tag: "column:done", done: true },
]);

export const COLUMN_PREFIX = "column:";
/** Completed to-dos show in Done this long after completion. */
export const DONE_WINDOW_DAYS = 14;
/** The most cards one board reads; past it the board says how many it left out. */
export const BOARD_LIMIT = 500;
export const MAX_COLUMNS = 12;
const MAX_NAME = 60;
const MAX_TAG = 100;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The catch-all column: the first one that has no tag and is not Done. */
export function catchAllIndex(columns: readonly BoardColumn[]): number {
  return columns.findIndex((column) => !column.tag && !column.done);
}

export function doneIndex(columns: readonly BoardColumn[]): number {
  return columns.findIndex((column) => column.done);
}

/** The tag the person's Today column maps to, or null when none is marked. */
export function todayTag(columns: readonly BoardColumn[]): string | null {
  return columns.find((column) => column.today)?.tag ?? null;
}

/**
 * Which column a card sits in. A completed card sits in Done whatever its
 * tags; otherwise the first column, left to right, whose tag it carries, and
 * the catch-all when none does. -1 only for a completed card on a board with
 * no Done column, which the board does not read.
 */
export function columnIndexOf(
  card: { state: string; tags: readonly string[] },
  columns: readonly BoardColumn[],
): number {
  if (card.state === "done") return doneIndex(columns);
  const found = columns.findIndex(
    (column) =>
      column.tag !== null &&
      card.tags.some((tag) => same(tag, column.tag as string)),
  );
  return found === -1 ? catchAllIndex(columns) : found;
}

/**
 * The tag edit that moves a card to `target`: drop every tag the board maps
 * and any stray `column:` tag, add the target's. Done's own tag is never
 * added; a move to Done completes the card instead.
 */
export function moveTags(
  target: BoardColumn,
  columns: readonly BoardColumn[],
  current: readonly string[],
): { add: string[]; remove: string[] } {
  const keep = target.done ? null : target.tag;
  const mapped = columns.flatMap((column) => (column.tag ? [column.tag] : []));
  const remove = current.filter(
    (tag) =>
      (keep === null || !same(tag, keep)) &&
      (mapped.some((one) => same(one, tag)) ||
        tag.toLowerCase().startsWith(COLUMN_PREFIX)),
  );
  const add =
    keep !== null && !current.some((tag) => same(tag, keep)) ? [keep] : [];
  return { add, remove };
}

/**
 * The rank that puts a card between two neighbours' effective ranks, or null
 * when they are too close to split and the column needs re-ranking. A missing
 * neighbour is an open end.
 */
export function rankBetween(
  before: number | null,
  after: number | null,
  now: number,
): number | null {
  if (before === null && after === null) return now;
  if (before === null) return (after as number) - 1;
  if (after === null) return before + 1;
  const mid = (before + after) / 2;
  return mid > before && mid < after ? mid : null;
}

/** Ranks for a column re-ranked in the order given, one apart from `start`. */
export function reRank(ids: readonly string[], start: number) {
  return ids.map((id, index) => ({ id, rank: start + index }));
}

/** Parses a stored or posted column list, or says what is wrong with it. */
export function parseColumns(
  value: unknown,
): { columns: BoardColumn[] } | { error: string } {
  if (!Array.isArray(value) || value.length === 0)
    return { error: "A board needs at least one column." };
  if (value.length > MAX_COLUMNS)
    return { error: `A board takes at most ${MAX_COLUMNS} columns.` };
  const columns: BoardColumn[] = [];
  for (const raw of value) {
    if (typeof raw !== "object" || raw === null)
      return { error: "A column is a name and a tag." };
    const entry = raw as Record<string, unknown>;
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    const tag =
      typeof entry.tag === "string" && entry.tag.trim() !== ""
        ? entry.tag.trim()
        : null;
    if (!name) return { error: "Every column needs a name." };
    if (name.length > MAX_NAME)
      return { error: `Keep column names under ${MAX_NAME} characters.` };
    if (tag && tag.length > MAX_TAG)
      return { error: `Keep tags under ${MAX_TAG} characters.` };
    if (tag && /\s/.test(tag))
      return { error: `A tag is one word: "${tag}" has a space in it.` };
    columns.push({
      name,
      tag,
      ...(entry.done === true ? { done: true } : {}),
      ...(entry.today === true ? { today: true } : {}),
    });
  }
  const tags = columns.flatMap((column) => (column.tag ? [column.tag] : []));
  const repeated = tags.find((tag, index) =>
    tags.slice(0, index).some((one) => same(one, tag)),
  );
  if (repeated) return { error: `Two columns map to the tag "${repeated}".` };
  const catchAll = columns.filter((column) => !column.tag && !column.done);
  if (catchAll.length !== 1)
    return {
      error:
        "Exactly one column has no tag: it holds every card no other column claims.",
    };
  if (columns.filter((column) => column.done).length > 1)
    return { error: "Only one column can hold done to-dos." };
  if (columns.filter((column) => column.today).length > 1)
    return { error: "Only one column can be Today." };
  if (columns.some((column) => column.today && (column.done || !column.tag)))
    return { error: "Today has to be a column with a tag of its own." };
  return { columns };
}

/** The board for `project` (null: every project), from its rows in D1. */
export async function readBoardConfig(
  db: D1Database,
  userId: string,
  project: string | null,
): Promise<BoardConfig> {
  const { results } = await db
    .prepare(
      `SELECT project, columns_json FROM todo_boards
        WHERE user_id = ? AND project IN (?, '')`,
    )
    .bind(userId, project ?? "")
    .all<{ project: string; columns_json: string }>();
  const own = project
    ? results.find((row) => row.project === project)
    : undefined;
  const fallback = results.find((row) => row.project === "");
  for (const [row, source] of [
    [own, "project"],
    [fallback, "default"],
  ] as const) {
    if (!row) continue;
    let parsed: ReturnType<typeof parseColumns>;
    try {
      parsed = parseColumns(JSON.parse(row.columns_json));
    } catch {
      parsed = { error: "unreadable" };
    }
    if ("columns" in parsed) return { columns: parsed.columns, source };
    return {
      columns: [...DEFAULT_COLUMNS],
      source: "builtin",
      unreadable: true,
    };
  }
  return { columns: [...DEFAULT_COLUMNS], source: "builtin" };
}

/**
 * The tag a person's Today column maps to, for the queue's "today first"
 * (`todo:tdo_022b471e-6dd8-4f76-afa2-0b564aa2f9fc`): the project's board when
 * one is named and has its own columns, else their default board.
 */
export async function readTodayTag(
  db: D1Database,
  userId: string,
  project: string | null = null,
): Promise<string | null> {
  return todayTag((await readBoardConfig(db, userId, project)).columns);
}

/**
 * ORDER BY terms that put a to-do carrying the Today column's tag first, in
 * its board order (the rank a move wrote, else its creation time, as the
 * board shows it), and leave every other to-do to the terms that follow.
 * `tag` is the bound parameter holding the lower-cased tag, NULL when the
 * board has no Today column; `table` names the `todos` row. Tags compare
 * without case, as the board places cards.
 */
export function todayFirstSql(tag: string, table = "todos"): string {
  const today = `(${tag} IS NOT NULL AND EXISTS (SELECT 1 FROM json_each(${table}.tags_json) WHERE type = 'text' AND lower(value) = ${tag}))`;
  return `CASE WHEN ${today} THEN 0 ELSE 1 END,
    CASE WHEN ${today} THEN COALESCE((SELECT o.rank FROM todo_board_order o
      WHERE o.user_id = ${table}.user_id AND o.todo_id = ${table}.todo_id), ${table}.created_at) END`;
}

/** Saves a board's columns, or with null removes them so the fallback shows. */
export async function saveBoardConfig(
  db: D1Database,
  userId: string,
  project: string,
  columns: readonly BoardColumn[] | null,
): Promise<void> {
  if (columns === null) {
    await db
      .prepare("DELETE FROM todo_boards WHERE user_id = ? AND project = ?")
      .bind(userId, project)
      .run();
    return;
  }
  await db
    .prepare(
      `INSERT INTO todo_boards (user_id, project, columns_json, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id, project) DO UPDATE
         SET columns_json = excluded.columns_json,
             updated_at = excluded.updated_at`,
    )
    .bind(
      userId,
      project,
      JSON.stringify(columns),
      Math.floor(Date.now() / 1000),
    )
    .run();
}

export type Placement = {
  position: "top" | "bottom" | "between";
  /** The card above it in its new column, as shown; absent at the top. */
  before?: string;
  /** The card below it; absent at the bottom. */
  after?: string;
  /** The column as shown after the move, top to bottom, for a re-rank. */
  order?: readonly string[];
};

/** A never-moved card's rank is its creation time, so new ones land last. */
const EFFECTIVE = `COALESCE(o.rank, t.created_at)`;
const RANKED = `todos t LEFT JOIN todo_board_order o
  ON o.user_id = t.user_id AND o.todo_id = t.todo_id`;

/**
 * Writes where a card sits in its column. Top and bottom are past every open
 * card's rank, so they hold in any column on any filtered board. Between
 * takes the midpoint of the neighbours shown; when they are too close to
 * split, the column as shown is re-ranked in that order.
 */
export async function placeOnBoard(
  db: D1Database,
  userId: string,
  id: string,
  placement: Placement,
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const upsert = db.prepare(
    `INSERT INTO todo_board_order (user_id, todo_id, rank, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (user_id, todo_id) DO UPDATE
       SET rank = excluded.rank, updated_at = excluded.updated_at`,
  );
  if (placement.position !== "between") {
    const ends = await db
      .prepare(
        `SELECT MIN(${EFFECTIVE}) AS low, MAX(${EFFECTIVE}) AS high FROM ${RANKED}
          WHERE t.user_id = ? AND t.state <> 'done' AND t.todo_id <> ?`,
      )
      .bind(userId, id)
      .first<{ low: number | null; high: number | null }>();
    const rank =
      placement.position === "top"
        ? (ends?.low ?? now) - 1
        : (ends?.high ?? now) + 1;
    await upsert.bind(userId, id, rank, now).run();
    return;
  }
  const wanted = [
    placement.before,
    placement.after,
    ...(placement.order ?? []),
  ].filter((one): one is string => Boolean(one));
  const { results } = await db
    .prepare(
      `SELECT t.todo_id AS id, ${EFFECTIVE} AS rank FROM ${RANKED}
        WHERE t.user_id = ? AND t.todo_id IN (SELECT value FROM json_each(?))`,
    )
    .bind(userId, JSON.stringify([...new Set(wanted)]))
    .all<{ id: string; rank: number }>();
  const ranks = new Map(results.map((row) => [row.id, row.rank]));
  const rank = rankBetween(
    placement.before ? (ranks.get(placement.before) ?? null) : null,
    placement.after ? (ranks.get(placement.after) ?? null) : null,
    now,
  );
  if (rank !== null) {
    await upsert.bind(userId, id, rank, now).run();
    return;
  }
  const order = (placement.order ?? []).filter(
    (one) => one === id || ranks.has(one),
  );
  const known = order.flatMap((one) =>
    ranks.has(one) ? [ranks.get(one) as number] : [],
  );
  const start = known.length ? Math.min(...known) : now;
  await db.batch(
    reRank(order, start).map((row) =>
      upsert.bind(userId, row.id, row.rank, now),
    ),
  );
}
