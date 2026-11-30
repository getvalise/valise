import { env } from "cloudflare:test";
import { afterEach, expect, it } from "vitest";
import { loadBriefRows } from "~/concepts/startup-brief";
import { memoryProjectionStatements } from "~/search/memory";

/**
 * Every condition in `unpublishedMemorySql` takes a live memory out of
 * search and the brief on its own, and none hides a plain memory. Lanes
 * added one each (ADR-0012, ADR-0025); this keeps a merge from dropping one.
 * An unused memory stays in search, ranked down, and leaves only the brief
 * (`unofferedMemorySql`, ADR-0025 amendment of 2026-11-30).
 */
const db = env.DB;
const owner = "local";
// The projection reads the database clock, so the fixture lives on it too:
// a fixed date would read as unused ninety days after it passed.
const NOW = Math.floor(Date.now() / 1000);

afterEach(async () => {
  for (const table of [
    "memory_promotions",
    "memory_links",
    "search_docs",
    "memory_revisions",
    "memories",
  ])
    await db.prepare(`DELETE FROM ${table}`).run();
});

const memory = (id: string, agent = "test", tags: string[] = []) =>
  db
    .prepare(`INSERT INTO memories (memory_id, user_id, memory_type, title, body, project,
      tags_json, source_agent, source_client, created_at, updated_at, last_used_at)
      VALUES (?, ?, 'insight', ?, 'Body about deploys', 'valise', ?, ?, 'test', ?, ?, ?)`)
    .bind(id, owner, `Title ${id}`, JSON.stringify(tags), agent, NOW, NOW, NOW);

it("each condition unpublishes on its own, unused leaves only the brief, and a plain memory stays", async () => {
  await db.batch([
    memory("plain"),
    memory("successor"),
    memory("superseded"),
    memory("demoted", "valise:memory-upkeep", ["rollup"]),
    memory("promoted"),
    memory("unused"),
    db
      .prepare(`INSERT INTO memory_links (link_id, from_memory_id, to_memory_id, kind,
        asserted_by, source_agent, source_client, created_at, confirmed_at, confirmed_by)
        VALUES ('link', 'successor', 'superseded', 'supersedes', 'person', 'test', 'test', ?, ?, 'local')`)
      .bind(NOW, NOW),
    db
      .prepare(`INSERT INTO memory_promotions (proposal_id, memory_id, user_id, todo_id,
        signal, state, document, created_at, expires_at, settled_at)
        VALUES ('mpr', 'promoted', ?, 'tdo_x', 'repeat', 'accepted', 'Promoted into AGENTS.md', ?, ?, ?)`)
      .bind(owner, NOW, NOW, NOW),
    // Neither fetched nor edited for more than ninety days.
    db
      .prepare(
        "UPDATE memories SET updated_at = ?, last_used_at = NULL WHERE memory_id = 'unused'",
      )
      .bind(1_000),
  ]);
  for (const id of [
    "plain",
    "successor",
    "superseded",
    "demoted",
    "promoted",
    "unused",
  ])
    await db.batch(memoryProjectionStatements(db, id, {}));
  const { results } = await db
    .prepare(
      "SELECT concept_id FROM search_docs WHERE concept = 'memory' ORDER BY concept_id",
    )
    .all<{ concept_id: string }>();
  expect(results.map((row) => row.concept_id)).toEqual([
    "plain",
    "successor",
    "unused",
  ]);
  const brief = await loadBriefRows(db, owner, {
    now: NOW,
    since: 0,
    project: "valise",
  });
  expect(brief.memories.map((row) => row.memory_id).sort()).toEqual([
    "plain",
    "successor",
  ]);
});
