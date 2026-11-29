import {
  demotedMemorySql,
  memoryAffectedSql,
  memorySourceSql,
  unpublishedMemorySql,
} from "~/search/memory-source";
import {
  type VectorAdmissionEnv,
  vectorAdmissionStatements,
  vectorSnapshotStatement,
} from "~/search/vector-outbox";
import { projectionStatement } from "~/search/write";

/** Only live, confirmed replacements from a live successor unpublish a claim. */
export {
  supersededMemorySql,
  unpublishedMemorySql,
} from "~/search/memory-source";

/**
 * Refresh this memory and its direct predecessors from authoritative rows
 * inside the writer's batch. An archive can race a confirmation; selecting
 * affected ids here, not before the batch, keeps either ordering correct.
 * Embedding work is admitted against the owner's backlog cap; the content and
 * its FTS row commit either way.
 */
export function memoryProjectionStatements(
  db: D1Database,
  id: string,
  env: VectorAdmissionEnv,
): D1PreparedStatement[] {
  const affected = memoryAffectedSql;
  const published = `m.deleted_at IS NULL AND NOT ${unpublishedMemorySql("m")}`;
  return [
    projectionStatement(
      db,
      {
        selectSql: memorySourceSql(`(${affected}) AND ${published}`),
        bindings: [id, id],
      },
      `memory:${id}`,
    ),
    db
      .prepare(`DELETE FROM search_docs WHERE concept = 'memory'
      AND concept_id IN (SELECT m.memory_id FROM memories m WHERE (${affected}) AND NOT (${published}))`)
      .bind(id, id),
    vectorSnapshotStatement(db, id),
    ...vectorAdmissionStatements(db, id, env),
  ];
}

/**
 * Drop the search rows of memories that became unpublished without a write
 * of their own: the retired nightly review's rollups, demoted on 2026-11-29.
 * Each goes through its projection statements, so its vector moves to history
 * as an archive would move it. Bounded per call, and a no-op once none remain;
 * the nightly cron runs it. A DELETE in a migration would have stopped the
 * deploy for a person (ADR-0008), and this is derived data the code rebuilds.
 */
export async function sweepUnpublishedMemories(
  env: { DB: D1Database } & VectorAdmissionEnv,
  limit = 100,
): Promise<number> {
  const { results } =
    await env.DB.prepare(`SELECT m.memory_id FROM search_docs d
      JOIN memories m ON m.memory_id = d.concept_id AND m.user_id = d.user_id
     WHERE d.concept = 'memory' AND ${demotedMemorySql("m")}
     ORDER BY m.memory_id LIMIT ?`)
      .bind(limit)
      .all<{ memory_id: string }>();
  for (const { memory_id } of results)
    await env.DB.batch(memoryProjectionStatements(env.DB, memory_id, env));
  return results.length;
}
