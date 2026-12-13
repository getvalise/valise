/**
 * A to-do or memory named by id in prose: `todo:tdo_<uuid>` or
 * `memory:mem_<uuid>`, the forms every MCP tool returns and agents paste
 * into bodies, comments and docs. The console draws each one as a card with
 * the thing's title and state (docs/design/principles.md, P7), so this
 * module finds them in text and reads what the card shows.
 */

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

export const MENTION = new RegExp(`\\b(?:todo:tdo|memory:mem)_${UUID}\\b`, "g");

/** At most this many mentions are resolved per page; the rest still link. */
export const MENTION_LIMIT = 100;

export type MentionKind = "todo" | "memory";

/**
 * What a card shows: the title, and a to-do's state, a memory's type, or
 * `archived` for an archived memory.
 */
export type Mention = { title: string; state: string };

export function mentionKind(id: string): MentionKind {
  return id.startsWith("memory:") ? "memory" : "todo";
}

/** A whole `todo:tdo_…` or `memory:mem_…` id, or null for anything else. */
export function inspectable(id: string | null): string | null {
  if (!id) return null;
  const match = id.match(MENTION);
  return match?.[0] === id ? id : null;
}

/** The console page that opens the thing an id names. */
export function mentionHref(id: string): string {
  const page = mentionKind(id) === "memory" ? "/memories" : "/todos";
  return `${page}?open=${encodeURIComponent(id)}`;
}

/** Every distinct id mentioned across the texts, in first-seen order. */
export function mentionedIds(texts: Iterable<string>): string[] {
  const seen = new Set<string>();
  for (const text of texts) {
    for (const match of text.matchAll(MENTION)) seen.add(match[0]);
  }
  return [...seen];
}

/** Title and state for each owned id, keyed by the id; unknown ids are absent. */
export async function readMentions(
  db: D1Database,
  userId: string,
  ids: string[],
): Promise<Record<string, Mention>> {
  const bare = (kind: MentionKind) =>
    ids
      .slice(0, MENTION_LIMIT)
      .filter((id) => mentionKind(id) === kind)
      .map((id) => id.slice(id.indexOf(":") + 1));
  const todos = bare("todo");
  const memories = bare("memory");
  const [todoRows, memoryRows] = await Promise.all([
    todos.length
      ? db
          .prepare(
            `SELECT todo_id, title, state FROM todos
             WHERE user_id = ?1 AND todo_id IN (SELECT value FROM json_each(?2))`,
          )
          .bind(userId, JSON.stringify(todos))
          .all<{ todo_id: string; title: string; state: string }>()
          .then((r) => r.results)
      : [],
    memories.length
      ? db
          .prepare(
            // A memory's title is optional; its body's opening stands in.
            `SELECT memory_id,
                    coalesce(nullif(trim(title), ''),
                             substr(trim(body), 1, 200)) AS title,
                    CASE WHEN deleted_at IS NULL THEN memory_type
                         ELSE 'archived' END AS state
             FROM memories
             WHERE user_id = ?1 AND memory_id IN (SELECT value FROM json_each(?2))`,
          )
          .bind(userId, JSON.stringify(memories))
          .all<{ memory_id: string; title: string; state: string }>()
          .then((r) => r.results)
      : [],
  ]);
  return Object.fromEntries([
    ...todoRows.map((row) => [
      `todo:${row.todo_id}`,
      { title: row.title, state: row.state },
    ]),
    ...memoryRows.map((row) => [
      `memory:${row.memory_id}`,
      { title: row.title.split("\n", 1)[0] ?? row.title, state: row.state },
    ]),
  ]);
}

/** Ids replaced by their titles, for plain-text places such as a row preview. */
export function withMentionTitles(
  text: string,
  mentions: Record<string, Mention>,
): string {
  return text.replace(MENTION, (id) => mentions[id]?.title ?? id);
}
