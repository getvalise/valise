import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { saveMemory } from "~/concepts/memories";
import {
  nightlyPromotion,
  PROMOTION_AGENT,
  PROMOTION_TAG,
  PROPOSAL_TTL_SECONDS,
  type PromotionMemory,
  promotedInto,
  rankCandidates,
  repeatedGroups,
  runPromotion,
  titleWords,
} from "~/concepts/memory-promotion";
import { loadBriefRows } from "~/concepts/startup-brief";
import { completeTodo, createTodo, overrideTodoState } from "~/concepts/todos";

/** Weekly promotion of recurring memories into document proposals. ADR-0025. */
const db = env.DB;
const userId = "local";
const DAY = 86_400;
const owner = { userId, agent: "vitest", client: "test", session: null };

afterEach(async () => {
  for (const table of [
    "memory_promotions",
    "promotion_runs",
    "mcp_calls",
    "todo_updates",
    "todos",
    "search_docs",
    "memory_revisions",
    "memory_links",
    "memories",
  ])
    await db.prepare(`DELETE FROM ${table}`).run();
});

async function save(
  title: string,
  session: string,
  options: { project?: string | null; type?: string; agent?: string } = {},
) {
  const saved = await saveMemory(
    env,
    {
      type: options.type ?? "insight",
      title,
      body: `${title}. Seen while working.`,
      tags: [],
      project:
        options.project === undefined
          ? "valise"
          : (options.project ?? undefined),
    },
    {
      userId,
      agent: options.agent ?? "test-agent",
      client: "mcp",
      session,
    },
  );
  return saved.id.replace(/^memory:/, "");
}

/** One successful `fetch` of a memory in a session, as the call log keeps it. */
async function fetched(memoryId: string, session: string) {
  await db
    .prepare(
      `INSERT INTO mcp_calls (call_id, at, transport, user_id, principal, agent,
         client, session, method, tool, outcome, status, duration_ms, target_id)
       VALUES (?, ?, 'oauth', ?, 'client', 'agent', 'client', ?, 'tools/call',
         'fetch', 'ok', 200, 1, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      Date.now(),
      userId,
      session,
      `memory:${memoryId}`,
    )
    .run();
}

const inSearch = async (memoryId: string) =>
  (await db
    .prepare("SELECT 1 FROM search_docs WHERE doc_key = ?")
    .bind(`memory:${memoryId}`)
    .first()) !== null;

async function proposals() {
  const { results } = await db
    .prepare(
      `SELECT t.todo_id, t.title, t.body, t.project, t.state, t.tags_json
         FROM todos t
        WHERE EXISTS (SELECT 1 FROM json_each(t.tags_json) WHERE value = ?)
        ORDER BY t.created_at, t.todo_id`,
    )
    .bind(PROMOTION_TAG)
    .all<{
      todo_id: string;
      title: string;
      body: string;
      project: string | null;
      state: string;
    }>();
  return results;
}

const MERGE_A =
  "Squash-merging a PR with --delete-branch closes any PR stacked on its branch";
const MERGE_B =
  "Merging a PR with --delete-branch closes every PR stacked on that branch; retarget first";

const now = () => Math.floor(Date.now() / 1000);

describe("candidates", () => {
  const memory = (
    id: string,
    title: string,
    session: string,
    project: string | null = "valise",
  ): PromotionMemory => ({ id, title, session, project, updatedAt: 1 });

  it("reads a title's content words, folding case, punctuation and plurals", () => {
    expect([...titleWords("The PRs' branches, stacked & Closed!")]).toEqual([
      "pr",
      "branche",
      "stacked",
      "closed",
    ]);
  });

  it("groups titles that say the same thing only across sessions", () => {
    const groups = repeatedGroups([
      memory("a", MERGE_A, "s1"),
      memory("b", MERGE_B, "s2"),
      memory("c", MERGE_B, "s1"),
      memory("d", "Workers Builds logs need an API token, not OAuth", "s3"),
    ]);
    expect(groups.map((g) => g.map((m) => m.id).sort())).toEqual([
      ["a", "b", "c"],
    ]);
    expect(
      repeatedGroups([memory("a", MERGE_A, "s1"), memory("b", MERGE_B, "s1")]),
    ).toEqual([]);
  });

  it("ranks by the sessions that needed the claim and keeps recall below three out", () => {
    const ranked = rankCandidates(
      [
        memory("a", MERGE_A, "s1"),
        memory("b", MERGE_B, "s2"),
        memory("r", "Run verify:ci while working, full verify once", "s9"),
        memory("x", "Only two sessions fetched this one at all", "s8"),
      ],
      new Map([
        ["r", { sessions: 5, fetches: 7 }],
        ["x", { sessions: 2, fetches: 9 }],
      ]),
    );
    expect(ranked.map((c) => c.memories.map((m) => m.id))).toEqual([
      ["r"],
      ["a", "b"],
    ]);
    expect(ranked[0].signal).toEqual(["recall"]);
    expect(ranked[1].signal).toEqual(["repeat"]);
  });
});

describe("runPromotion", () => {
  it("files one short proposal with its evidence for a claim saved twice", async () => {
    const a = await save(MERGE_A, "s1");
    const b = await save(MERGE_B, "s2");
    await save("Unrelated note about the board view columns", "s3");
    const report = await runPromotion(env, userId);
    expect(report).toMatchObject({ proposing: true, proposed: 1 });
    const [todo] = await proposals();
    expect(todo.project).toBe("valise");
    expect(todo.state).toBe("pending");
    expect(todo.title).toMatch(/^Promote into agent instructions: /);
    expect(todo.body).toContain(`memory:${a}`);
    expect(todo.body).toContain(`memory:${b}`);
    expect(todo.body).toContain("saved as 2 memories by 2 sessions");
    expect(todo.body).toContain("“Promoted”");
    expect(todo.body.length).toBeLessThan(1200);
    const creator = await db
      .prepare("SELECT source_agent FROM todos WHERE todo_id = ?")
      .bind(todo.todo_id)
      .first<{ source_agent: string }>();
    expect(creator?.source_agent).toBe(PROMOTION_AGENT);
    // Proposed once: the next week has nothing new to say about them.
    expect((await runPromotion(env, userId, now() + 8 * DAY)).proposed).toBe(0);
  });

  it("proposes a memory fetched by three other sessions, not by two or by its own", async () => {
    const often = await save("Run npm run verify:ci while working", "saver");
    const twice = await save("Wrangler tail needs the account id set", "saver");
    for (const session of ["saver", "saver", "o1", "o2", "o3"])
      await fetched(often, session);
    for (const session of ["saver", "o1", "o2"]) await fetched(twice, session);
    expect((await runPromotion(env, userId)).proposed).toBe(1);
    const [todo] = await proposals();
    expect(todo.body).toContain(`memory:${often}`);
    expect(todo.body).toContain("fetched 3 times in 3 other sessions");
    expect(todo.body).not.toContain(twice);
  });

  it("waits a week between proposing passes and files nothing while three are open", async () => {
    await runPromotion(env, userId);
    await save(MERGE_A, "s1");
    await save(MERGE_B, "s2");
    expect((await runPromotion(env, userId, now() + 3 * DAY)).proposing).toBe(
      false,
    );
    for (const n of [1, 2, 3])
      await createTodo(
        env,
        {
          title: `Open proposal ${n}`,
          project: "valise",
          tags: [PROMOTION_TAG],
        },
        owner,
      );
    expect(await runPromotion(env, userId, now() + 8 * DAY)).toMatchObject({
      proposing: true,
      proposed: 0,
    });
  });

  it("skips core memories and the retired upkeep's rollups", async () => {
    // One project core and the global core: at most one of each (ADR-0025).
    await save(MERGE_A, "s1", { type: "core" });
    await save(MERGE_B, "s2", { type: "core", project: null });
    await save(MERGE_A, "s3", { agent: "valise:memory-upkeep" });
    await save(MERGE_B, "s4", { agent: "valise:memory-upkeep" });
    expect((await runPromotion(env, userId)).proposed).toBe(0);
  });

  it("takes accepted memories out of search and the brief, and puts them back when reopened", async () => {
    const a = await save(MERGE_A, "s1");
    const b = await save(MERGE_B, "s2");
    await runPromotion(env, userId);
    const [todo] = await proposals();
    const summary =
      "Promoted into AGENTS.md of getvalise/valise in PR #40, under The loop.";
    expect(
      (
        await completeTodo(
          env,
          `todo:${todo.todo_id}`,
          undefined,
          summary,
          owner,
        )
      ).ok,
    ).toBe(true);
    expect(await runPromotion(env, userId, now() + DAY)).toMatchObject({
      accepted: 1,
    });
    expect(await inSearch(a)).toBe(false);
    expect(await inSearch(b)).toBe(false);
    expect(await promotedInto(db, userId, a)).toMatchObject({
      todo: `todo:${todo.todo_id}`,
      document: summary,
    });
    const brief = await loadBriefRows(db, userId, {
      now: now() + DAY,
      since: 0,
      project: "valise",
    });
    expect(brief.memories.map((m) => m.memory_id)).not.toContain(a);

    expect(
      (
        await overrideTodoState(
          env,
          `todo:${todo.todo_id}`,
          "pending",
          "Reopened to undo.",
          owner,
        )
      ).ok,
    ).toBe(true);
    expect(await runPromotion(env, userId, now() + 2 * DAY)).toMatchObject({
      reopened: 1,
    });
    expect(await inSearch(a)).toBe(true);
    expect(await promotedInto(db, userId, a)).toBeNull();
  });

  it("keeps a declined memory in search and never proposes it again", async () => {
    const a = await save(MERGE_A, "s1");
    await save(MERGE_B, "s2");
    await runPromotion(env, userId);
    const [todo] = await proposals();
    await completeTodo(
      env,
      `todo:${todo.todo_id}`,
      undefined,
      "Already in AGENTS.md under The loop; nothing to add.",
      owner,
    );
    expect(await runPromotion(env, userId, now() + 8 * DAY)).toMatchObject({
      declined: 1,
      proposed: 0,
    });
    expect(await inSearch(a)).toBe(true);
    expect(await promotedInto(db, userId, a)).toBeNull();
  });

  it("closes a proposal nobody took after fourteen days and changes nothing", async () => {
    const a = await save(MERGE_A, "s1");
    await save(MERGE_B, "s2");
    await runPromotion(env, userId);
    expect(
      await runPromotion(env, userId, now() + PROPOSAL_TTL_SECONDS + 60),
    ).toMatchObject({ expired: 1 });
    const [todo] = await proposals();
    expect(todo.state).toBe("done");
    expect(await inSearch(a)).toBe(true);
    const state = await db
      .prepare("SELECT DISTINCT state FROM memory_promotions")
      .all<{ state: string }>();
    expect(state.results).toEqual([{ state: "expired" }]);
  });

  it("fails the nightly job as a whole when an account's pass fails, after every account ran", async () => {
    await db
      .prepare("ALTER TABLE promotion_runs RENAME TO promotion_runs_gone")
      .run();
    try {
      await expect(nightlyPromotion(env)).rejects.toThrow(
        /^memory promotion failed for \d+ of \d+ accounts: /,
      );
    } finally {
      await db
        .prepare("ALTER TABLE promotion_runs_gone RENAME TO promotion_runs")
        .run();
    }
  });
});
