import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  jobAlerts,
  OK_REFRESH_SECONDS,
  reportJob,
  staleAfter,
  superviseJob,
} from "~/concepts/job-health";
import {
  memoryProjectionStatements,
  sweepUnpublishedMemories,
} from "~/search/memory";

const db = env.DB;
const owner = "job-health-owner";
const member = "job-health-member";
const NOW = 1_800_000_000;

beforeEach(async () => {
  for (const [id, role] of [
    [owner, "owner"],
    [member, "member"],
  ])
    await db
      .prepare(`INSERT INTO users (user_id, email, display_name, role, created_at)
        VALUES (?, ?, ?, ?, 1)`)
      .bind(id, `${id}@example.test`, id, role)
      .run();
});

afterEach(async () => {
  await db.prepare("DELETE FROM job_health").run();
  await db.prepare("DELETE FROM search_docs").run();
  await db.prepare("DELETE FROM memories").run();
  await db
    .prepare("DELETE FROM users WHERE user_id IN (?, ?)")
    .bind(owner, member)
    .run();
});

describe("job health", () => {
  it("says a failed system job to the owner only, and clears it on the next ok run", async () => {
    await reportJob(db, "backup", { ok: true }, { now: NOW - 100 });
    expect(await jobAlerts(db, owner, { now: NOW })).toEqual([]);
    await reportJob(
      db,
      "backup",
      { ok: false, error: "R2 refused the write" },
      { now: NOW - 10 },
    );
    await reportJob(db, "backup", { ok: false, error: "again" }, { now: NOW });
    expect(await jobAlerts(db, owner, { now: NOW })).toEqual([
      {
        job: "backup",
        label: "Daily backup",
        scope: "system",
        state: "failed",
        since: NOW,
        failures: 2,
        error: "again",
      },
    ]);
    // A member does not see system jobs; an explicit admin does.
    expect(await jobAlerts(db, member, { now: NOW })).toEqual([]);
    expect(await jobAlerts(db, member, { now: NOW, admin: true })).toHaveLength(
      1,
    );
    await reportJob(db, "backup", { ok: true }, { now: NOW + 1 });
    expect(await jobAlerts(db, owner, { now: NOW + 1 })).toEqual([]);
  });

  it("keeps an account's job to that account", async () => {
    await reportJob(
      db,
      "drift_hygiene",
      { ok: false, error: "boom" },
      { userId: member, now: NOW },
    );
    expect(
      (await jobAlerts(db, member, { now: NOW })).map((a) => a.scope),
    ).toEqual(["account"]);
    expect(await jobAlerts(db, owner, { now: NOW })).toEqual([]);
  });

  it("goes stale when no ok run arrives, and writes an ok run at most hourly", async () => {
    await reportJob(
      db,
      "vectors",
      { ok: true },
      { now: NOW, expectEverySeconds: 60 },
    );
    const updated = async () =>
      (
        await db
          .prepare("SELECT last_ok_at FROM job_health WHERE job = 'vectors'")
          .first<{ last_ok_at: number }>()
      )?.last_ok_at;
    await reportJob(
      db,
      "vectors",
      { ok: true },
      { now: NOW + 60, expectEverySeconds: 60 },
    );
    expect(await updated()).toBe(NOW);
    await reportJob(
      db,
      "vectors",
      { ok: true },
      { now: NOW + OK_REFRESH_SECONDS, expectEverySeconds: 60 },
    );
    expect(await updated()).toBe(NOW + OK_REFRESH_SECONDS);
    const last = NOW + OK_REFRESH_SECONDS;
    expect(await jobAlerts(db, owner, { now: last + staleAfter(60) })).toEqual(
      [],
    );
    expect(
      await jobAlerts(db, owner, { now: last + staleAfter(60) + 1 }),
    ).toMatchObject([{ job: "vectors", state: "stale", since: last }]);
  });

  it("supervises a run: thrown errors and reported stops both count as failures", async () => {
    await expect(
      superviseJob(env, "trim", async () => {
        throw new Error("D1 timed out");
      }),
    ).rejects.toThrow("D1 timed out");
    expect(await jobAlerts(db, owner)).toMatchObject([
      { job: "trim", error: "D1 timed out", failures: 1 },
    ]);
    expect(
      await superviseJob(env, "trim", async () => ({ stopped: "model gone" }), {
        failed: (report) => report.stopped,
      }),
    ).toEqual({ stopped: "model gone" });
    expect(await jobAlerts(db, owner)).toMatchObject([
      { job: "trim", error: "model gone", failures: 2 },
    ]);
    await superviseJob(env, "trim", async () => 1);
    expect(await jobAlerts(db, owner)).toEqual([]);
  });
});

describe("the retired review's rollups", () => {
  async function memory(id: string, agent: string, tags: string[]) {
    await db
      // Fetched now: dated 1970 and never used, they would also leave
      // search as unused (ADR-0025), which is not what this tests.
      .prepare(`INSERT INTO memories (memory_id, user_id, memory_type, title, body, project,
        tags_json, source_agent, source_client, created_at, updated_at, last_used_at)
        VALUES (?, ?, 'reference', ?, 'Rollup body about deploys', 'valise', ?, ?, 'test', 1, 1, unixepoch())`)
      .bind(id, owner, `Title ${id}`, JSON.stringify(tags), agent)
      .run();
  }
  const indexed = async () =>
    (
      await db
        .prepare(
          "SELECT concept_id FROM search_docs WHERE concept = 'memory' ORDER BY concept_id",
        )
        .all<{ concept_id: string }>()
    ).results.map((row) => row.concept_id);

  it("leave the search index on their next write and in the nightly sweep, and stay readable", async () => {
    await memory("upkeep", "valise:memory-upkeep", ["rollup"]);
    await memory("asked", "console", ["rollup"]);
    await memory("plain", "valise:memory-upkeep", ["deploys"]);
    // As production held them before the demotion: indexed.
    await db
      .prepare(`INSERT INTO search_docs (doc_key, user_id, concept, concept_id, project, title, body, tags, updated_at)
        SELECT 'memory:' || memory_id, user_id, 'memory', memory_id, project, title, body, 'rollup', 1 FROM memories`)
      .run();
    expect(await indexed()).toEqual(["asked", "plain", "upkeep"]);
    expect(await sweepUnpublishedMemories(env)).toBe(1);
    expect(await indexed()).toEqual(["asked", "plain"]);
    expect(await sweepUnpublishedMemories(env)).toBe(0);
    // A write path's own projection keeps it out, too.
    await db.batch(memoryProjectionStatements(db, "upkeep", {}));
    await db.batch(memoryProjectionStatements(db, "asked", {}));
    expect(await indexed()).toEqual(["asked", "plain"]);
    expect(
      await db
        .prepare("SELECT deleted_at FROM memories WHERE memory_id = 'upkeep'")
        .first(),
    ).toEqual({ deleted_at: null });
  });
});
