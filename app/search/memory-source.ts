import { MAX_BODY_BYTES } from "~/search/project";

/**
 * A memory only a person or the owner's own word may replace: one saved as
 * owner-stated, a core memory, or a `decision` saved before provenance was
 * recorded, since that type has always meant a rule a person chose. ADR-0025.
 */
export function ownerStatedMemorySql(alias: string): string {
  return `(${alias}.provenance = 'owner' OR lower(${alias}.memory_type) = 'core'
    OR (${alias}.provenance IS NULL AND lower(${alias}.memory_type) = 'decision'))`;
}

/**
 * A live replacement from a live successor unpublishes a claim at once, the
 * agent's link included, and removing the link republishes it. An agent's
 * inference never replaces an owner-stated memory: that link waits for a
 * person to confirm it in the console. ADR-0025, amending ADR-0012.
 */
export function supersededMemorySql(alias: string): string {
  return `EXISTS (SELECT 1 FROM memory_links l
    JOIN memories successor ON successor.memory_id = l.from_memory_id
    WHERE l.to_memory_id = ${alias}.memory_id AND l.kind = 'supersedes'
      AND l.removed_at IS NULL AND successor.deleted_at IS NULL
      AND (l.confirmed_at IS NOT NULL OR NOT ${ownerStatedMemorySql(alias)}
        OR successor.provenance = 'owner'))`;
}

/** Ninety days without a fetch or an edit. ADR-0025. */
export const UNUSED_AFTER_SECONDS = 90 * 86_400;

/**
 * Not fetched or edited for ninety days. A core memory is never unused. Such
 * a memory stays in search, ranked down (`UNUSED_BM25_FACTOR`,
 * `rankUnusedDown`), so a query only it answers, such as an obscure bug's
 * error text, still finds it; it leaves the brief, which has no query to
 * match. Owner decision of 2026-11-30, amending ADR-0025, which took it out
 * of search.
 */
export function unusedMemorySql(alias: string, now = "unixepoch()"): string {
  return `(lower(${alias}.memory_type) <> 'core'
    AND MAX(${alias}.updated_at, COALESCE(${alias}.last_used_at, 0)) < ${now} - ${UNUSED_AFTER_SECONDS})`;
}

/** When an unused memory was last used or edited; NULL when it is not unused. */
export function unusedSinceSql(alias: string): string {
  return `CASE WHEN ${unusedMemorySql(alias)}
    THEN MAX(${alias}.updated_at, COALESCE(${alias}.last_used_at, 0)) END`;
}

/**
 * An unused memory's BM25 score is multiplied by this. BM25 scores are
 * negative, better the lower, and do not compare across queries, so a factor
 * rather than an offset: an unused memory outranks a current one only when it
 * matches the query at least twice as well.
 */
export const UNUSED_BM25_FACTOR = 0.5;

/**
 * An unused memory's reranked score. Jev and Clef both answer the probability
 * that the document answers the query, so squaring it keeps a strong match
 * strong (0.95 to 0.90) and sinks a loose one (0.6 to 0.36).
 */
export function rankUnusedDown(score: number): number {
  return score > 0 ? score * score : score;
}

/** The agent name the retired nightly memory review wrote under. ADR-0012. */
export const UPKEEP_AGENT = "valise:memory-upkeep";

/**
 * A `rollup` the nightly review wrote by itself. Twelve nights added 65 of
 * them, stale and near-duplicate, so they leave the search ranking and the
 * brief but stay readable by id. A rollup a person asked for or accepted is
 * not demoted. Owner decision of 2026-11-29, ADR-0012 amendment.
 */
export function demotedMemorySql(alias: string): string {
  return `(${alias}.source_agent = '${UPKEEP_AGENT}'
    AND EXISTS (SELECT 1 FROM json_each(${alias}.tags_json) WHERE value = 'rollup'))`;
}

/**
 * Moved into a document an agent obeys: a promotion proposal for it was
 * accepted (ADR-0025). Reopening the proposal's to-do puts it back.
 */
export function promotedMemorySql(alias: string): string {
  return `EXISTS (SELECT 1 FROM memory_promotions p
    WHERE p.memory_id = ${alias}.memory_id AND p.state = 'accepted')`;
}

/**
 * Live but kept out of search and the brief: superseded, demoted or promoted.
 * Fetch still reads it. An unused memory is not among them: it stays in
 * search, ranked down.
 */
export function unpublishedMemorySql(alias: string): string {
  return `(${supersededMemorySql(alias)} OR ${demotedMemorySql(alias)}
    OR ${promotedMemorySql(alias)})`;
}

/**
 * Kept out of what Valise offers without a query, the brief and promotion
 * proposals: unpublished, or unused. `now` is an SQL expression in Unix
 * seconds, for a reader with its own clock such as the brief.
 */
export function unofferedMemorySql(alias: string, now?: string): string {
  return `(${unpublishedMemorySql(alias)} OR ${unusedMemorySql(alias, now)})`;
}

export const memoryAffectedSql = `m.memory_id = ? OR m.memory_id IN (
  SELECT to_memory_id FROM memory_links WHERE from_memory_id = ? AND kind = 'supersedes')`;

/** Same mapping for FTS publication and immutable vector delivery snapshots. */
export function memorySourceSql(where: string): string {
  const byte = (back: number) =>
    `hex(substr(CAST(m.body AS BLOB), ${MAX_BODY_BYTES - back}, 1))`;
  const continuation = (back: number) => `${byte(back)} BETWEEN '80' AND 'BF'`;
  const trim = `CASE WHEN ${byte(0)} >= 'C0' THEN 1
    WHEN ${continuation(0)} AND ${byte(1)} >= 'E0' THEN 2
    WHEN ${continuation(0)} AND ${continuation(1)} AND ${byte(2)} >= 'F0' THEN 3 ELSE 0 END`;
  const body = `CASE WHEN length(CAST(m.body AS BLOB)) <= ${MAX_BODY_BYTES} THEN m.body
    ELSE CAST(substr(CAST(m.body AS BLOB), 1, ${MAX_BODY_BYTES} - (${trim})) AS TEXT) END`;
  return `SELECT 'memory:' || m.memory_id AS doc_key, m.user_id, 'memory' AS concept,
    m.memory_id AS concept_id, m.project, COALESCE(m.title, '') AS title, ${body} AS body,
    CASE WHEN m.search_tags = '' THEN m.memory_type WHEN m.memory_type = '' THEN m.search_tags
      ELSE m.search_tags || ' ' || m.memory_type END AS tags, m.updated_at
    FROM (SELECT memories.*, COALESCE((SELECT group_concat(value, ' ') FROM json_each(tags_json)
      WHERE type = 'text'), '') AS search_tags FROM memories) m WHERE ${where}`;
}
