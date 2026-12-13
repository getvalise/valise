/**
 * Shortened ids, such as `todo:tdo_3536990c`, resolved to the one full id
 * they start. Agents and handoff notes cut ids to 8 hex characters, and
 * every such call failed as not found. Resolution looks only at the
 * caller's own rows of the named kind, and only for a tail shorter than a
 * full id, so a full id never pays for it.
 *
 * To-do, memory, skill, subject, source, asset and transcript ids are
 * UUIDv4 and almost never share 8 hex characters. Doc ids are UUIDv7, whose
 * first 8 hex characters are a timestamp bucket of about 65 seconds, so docs
 * made together share them: the ambiguous answer matters most there.
 */

/** Each kind's table, id column, and the rows its `fetch` can return. */
const KINDS = {
  todo: { prefix: "tdo_", table: "todos", column: "todo_id", live: "" },
  memory: {
    prefix: "mem_",
    table: "memories",
    column: "memory_id",
    live: "AND deleted_at IS NULL",
  },
  skill: {
    prefix: "skl_",
    table: "skills",
    column: "skill_id",
    live: "AND deleted_at IS NULL",
  },
  subject: {
    prefix: "sub_",
    table: "memory_subjects",
    column: "subject_id",
    live: "",
  },
  asset: { prefix: "ast_", table: "assets", column: "asset_id", live: "" },
  source: { prefix: "src_", table: "sources", column: "source_id", live: "" },
  transcript: {
    prefix: "trn_",
    table: "transcripts",
    column: "transcript_id",
    live: "",
  },
  doc: { prefix: "doc_", table: "docs", column: "doc_id", live: "" },
} as const;

/** The most candidates an ambiguous answer lists. */
export const CANDIDATE_LIMIT = 10;

/** At least 8 hex characters, short of a full 36-character UUID. */
const SHORT_TAIL = /^[0-9a-f]{8}[0-9a-f-]{0,27}$/;

export type PrefixMatch =
  | { kind: "full" }
  | { kind: "one"; id: string }
  | { kind: "many"; ids: string[]; more: boolean }
  | { kind: "none" };

/**
 * Matches `ref`, a `concept:raw` id such as `todo:tdo_3536990c`. Anything
 * that is not a short hex prefix of a known kind answers `full` without a
 * query, so it takes the lookup it always took. Ids come back as
 * `concept:raw`, ready to pass on.
 */
export async function matchIdPrefix(
  db: D1Database,
  userId: string,
  ref: string,
): Promise<PrefixMatch> {
  const colon = ref.indexOf(":");
  const concept = ref.slice(0, colon);
  const raw = ref.slice(colon + 1).toLowerCase();
  if (!Object.hasOwn(KINDS, concept)) return { kind: "full" };
  const { prefix, table, column, live } = KINDS[concept as keyof typeof KINDS];
  if (!raw.startsWith(prefix) || !SHORT_TAIL.test(raw.slice(prefix.length)))
    return { kind: "full" };
  // A range rather than LIKE: `_` is a LIKE wildcard, and LIKE ignores case
  // and so cannot use the id's index. Ids are ASCII, so every id that
  // starts with `raw` sorts below `raw` followed by U+007F.
  const { results } = await db
    .prepare(
      `SELECT ${column} AS id FROM ${table}
        WHERE user_id = ?1 AND ${column} >= ?2 AND ${column} < ?3 ${live}
        ORDER BY ${column} LIMIT ?4`,
    )
    .bind(userId, raw, `${raw}\u007f`, CANDIDATE_LIMIT + 1)
    .all<{ id: string }>();
  const ids = results.map((row) => `${concept}:${row.id}`);
  if (ids.length === 0) return { kind: "none" };
  if (ids.length === 1) return { kind: "one", id: ids[0] };
  return {
    kind: "many",
    ids: ids.slice(0, CANDIDATE_LIMIT),
    more: ids.length > CANDIDATE_LIMIT,
  };
}

/** The refusal for a prefix that more than one id starts. */
export function ambiguousPrefix(
  given: string,
  match: { ids: string[]; more: boolean },
): string {
  const more = match.more ? ", and more" : "";
  return `${given} is the start of more than one id: ${match.ids.join(", ")}${more}. Nothing was done. Call again with one full id.`;
}

/** The note a response carries when it acted on a resolved prefix. */
export function resolvedPrefix(given: string, id: string): string {
  return `${given} is the start of ${id}, the only match, so this call used it. Use the full id from now on.`;
}
