import { memoryProjectionStatements } from "~/search/memory";
import { unpublishedMemorySql } from "~/search/memory-source";
import type { VectorAdmissionEnv } from "~/search/vector-outbox";

/**
 * Forget by use, ADR-0025. A use is a successful MCP `fetch` of the memory,
 * read from the call log, or an edit, read from `updated_at`. The call log
 * keeps thirty days, so the nightly fold carries each memory's newest fetch
 * onto its row before the log forgets it. The fold runs at night rather than
 * on the fetch itself, so a read never writes to `memories` (ADR-0006): a
 * memory fetched today returns to search after tonight's run.
 */
export async function foldMemoryUse(
  db: D1Database,
  since: number,
): Promise<number> {
  const result = await db
    .prepare(`WITH fetched AS (
        SELECT user_id, substr(id, 8) AS memory_id, MAX(at) / 1000 AS used_at
          FROM (SELECT user_id, at, COALESCE(target_id, CASE WHEN json_valid(args_json)
                  THEN json_extract(args_json, '$.id') END) AS id
                  FROM mcp_calls
                 WHERE at >= ? AND tool = 'fetch' AND outcome = 'ok')
         WHERE id LIKE 'memory:%'
         GROUP BY user_id, id
      )
      UPDATE memories SET last_used_at = fetched.used_at
        FROM fetched
       WHERE memories.memory_id = fetched.memory_id
         AND memories.user_id = fetched.user_id
         AND (memories.last_used_at IS NULL OR memories.last_used_at < fetched.used_at)`)
    .bind(since * 1000)
    .run();
  return result.meta.changes ?? 0;
}

const SWEEP_BATCH = 200;

/**
 * Memories whose search row disagrees with whether they are published now:
 * indexed but archived, superseded or unused, or published but missing. Time
 * alone moves a memory across the ninety-day line, with no write to
 * reproject it, so this finds both directions and reprojects each through
 * its ordinary projection statements, vectors included. Bounded per call.
 */
export async function sweepMemoryPublication(
  env: { DB: D1Database } & VectorAdmissionEnv,
  limit = SWEEP_BATCH,
): Promise<{ withdrawn: number; restored: number }> {
  const { results: withdrawn } = await env.DB.prepare(
    `SELECT m.memory_id FROM search_docs d
       JOIN memories m ON m.memory_id = d.concept_id AND m.user_id = d.user_id
      WHERE d.concept = 'memory'
        AND (m.deleted_at IS NOT NULL OR ${unpublishedMemorySql("m")})
      ORDER BY m.memory_id LIMIT ?`,
  )
    .bind(limit)
    .all<{ memory_id: string }>();
  const { results: restored } = await env.DB.prepare(
    `SELECT m.memory_id FROM memories m
      WHERE m.deleted_at IS NULL AND NOT ${unpublishedMemorySql("m")}
        AND NOT EXISTS (SELECT 1 FROM search_docs d
          WHERE d.doc_key = 'memory:' || m.memory_id)
      ORDER BY m.memory_id LIMIT ?`,
  )
    .bind(limit)
    .all<{ memory_id: string }>();
  for (const { memory_id } of [...withdrawn, ...restored])
    await env.DB.batch(memoryProjectionStatements(env.DB, memory_id, env));
  return { withdrawn: withdrawn.length, restored: restored.length };
}

/** The nightly job: fold the call log's fetches, then fix publication. */
export async function maintainMemoryUse(
  env: { DB: D1Database } & VectorAdmissionEnv,
  now = Date.now(),
): Promise<{ folded: number; withdrawn: number; restored: number }> {
  // Two days covers a missed night; the first run after deploy reads the
  // whole log, which holds thirty days.
  const backfilled = await env.DB.prepare(
    "SELECT 1 FROM memories WHERE last_used_at IS NOT NULL LIMIT 1",
  ).first();
  const since = backfilled
    ? Math.floor(now / 1000) - 2 * 86_400
    : Math.floor(now / 1000) - 31 * 86_400;
  const folded = await foldMemoryUse(env.DB, since);
  const total = { folded, withdrawn: 0, restored: 0 };
  // A full batch may leave more behind; ten rounds bound one night's work.
  for (let round = 0; round < 10; round++) {
    const swept = await sweepMemoryPublication(env, SWEEP_BATCH);
    total.withdrawn += swept.withdrawn;
    total.restored += swept.restored;
    if (swept.withdrawn < SWEEP_BATCH && swept.restored < SWEEP_BATCH) break;
  }
  return total;
}
