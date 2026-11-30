import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { checkMemoryDraft } from "~/concepts/memory-gate";
import { changeMemoryLink, listMemoryLinks } from "~/concepts/memory-links";
import { readProjectBrief } from "~/concepts/startup-brief";
import { maintainMemoryUse } from "~/search/memory-use";
import { callMcp } from "./fixture-worker";

/** Write-time discipline for memories, ADR-0025. */

const db = env.DB;
const DAY = 86_400;

afterEach(async () => {
  for (const table of [
    "search_docs",
    "memory_links",
    "memory_revisions",
    "memories",
    "mcp_calls",
  ])
    await db.prepare(`DELETE FROM ${table}`).run();
});

async function tool(name: string, args: Record<string, unknown>) {
  return (await callMcp("tools/call", { name, arguments: args }, "model-a"))
    .value.result;
}

async function save(args: Record<string, unknown>) {
  const result = await tool("save_memory", {
    type: "insight",
    tags: ["discipline"],
    project: "valise",
    ...args,
  });
  expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
  return result as {
    structuredContent: { id: string };
    content: { type: string; text: string }[];
  };
}

async function hits(query: string): Promise<string[]> {
  const result = await tool("search", { query, type: "memory" });
  return ((result.structuredContent?.results ?? []) as { id: string }[]).map(
    (hit) => hit.id,
  );
}

function text(result: Record<string, unknown>): string {
  return ((result.content ?? []) as { text?: string }[])
    .map((block) => block.text ?? "")
    .join("\n");
}

describe("the no-op gate", () => {
  const draft = (title: string, body = "Details.", type = "insight") => ({
    type,
    title,
    body,
  });

  it("refuses status snapshots by title or type and keeps lasting claims", () => {
    for (const title of [
      "As of 2026-11-21 the docs index has no DuckDB pages",
      "Where the briefing work stands after today",
      "Library API v1.1 exists only as uncommitted changes",
      "PR #42 is merged and the deploy is next",
      "Next steps for the hook runner",
      "Session summary: memory rebuild",
    ])
      expect(checkMemoryDraft(draft(title), [])?.kind, title).toBe("status");
    expect(
      checkMemoryDraft(draft("Hook runner ordering", "x", "status"), [])?.kind,
    ).toBe("status");
    for (const title of [
      "Reranking in production, 2026-11-29: hybrid search earns its cost",
      "D1 foreign-key checks scan the child table without an index",
      "Confirm a Valise deploy from the Workers Builds check run",
    ])
      expect(checkMemoryDraft(draft(title), []), title).toBeNull();
  });

  it("refuses a restatement unless the save supersedes it", () => {
    const existing = [
      {
        id: "memory:old",
        title: "Valise search uses one FTS5 corpus.",
        body: "y".repeat(100),
      },
    ];
    expect(
      checkMemoryDraft(draft("valise search uses one FTS5 corpus"), existing)
        ?.message,
    ).toContain("memory:old");
    expect(
      checkMemoryDraft(draft("A new title", "y".repeat(100)), existing)?.kind,
    ).toBe("restatement");
    // Identical short bodies are coincidence, not a restated claim.
    expect(
      checkMemoryDraft(draft("Another title", "Original"), [
        { id: "memory:short", title: "Some title", body: "Original" },
      ]),
    ).toBeNull();
    expect(
      checkMemoryDraft(
        {
          ...draft("Valise search uses one FTS5 corpus"),
          supersedes: ["memory:old"],
        },
        existing,
      ),
    ).toBeNull();
  });

  it("refuses advice that names nothing, but not a preference or a named case", () => {
    expect(
      checkMemoryDraft(
        draft(
          "Always write tests before refactoring",
          "Tests catch regressions early, so write them first.",
        ),
        [],
      )?.kind,
    ).toBe("generic");
    expect(
      checkMemoryDraft(
        draft(
          "Prefer short answers",
          "Keep answers short and plain.",
          "preference",
        ),
        [],
      ),
    ).toBeNull();
    expect(
      checkMemoryDraft(
        draft(
          "Always run verify before merging",
          "In Valise the gate is `npm run verify`, recorded on the PR.",
        ),
        [],
      ),
    ).toBeNull();
    // Terse and nameless, but not advice: not this check's business.
    expect(checkMemoryDraft(draft("Parent", "Original"), [])).toBeNull();
  });

  it("refuses over MCP with what to do instead and writes nothing", async () => {
    const status = await tool("save_memory", {
      type: "fact",
      title: "As of today the backup Workflow is green",
      body: "Checked the last run.",
      tags: ["backup"],
    });
    expect(status.isError).toBe(true);
    expect(text(status)).toContain("to-do");
    const first = await save({
      title: "Workers Builds deploys only the newest main head",
      body: "deploy-head.mjs skips a superseded build.",
    });
    const again = await tool("save_memory", {
      type: "insight",
      title: "Workers Builds deploys only the newest main head.",
      body: "Said differently.",
      tags: ["deploy"],
    });
    expect(again.isError).toBe(true);
    expect(text(again)).toContain(first.structuredContent.id);
    const { count } = (await db
      .prepare("SELECT COUNT(*) AS count FROM memories")
      .first<{ count: number }>()) ?? { count: -1 };
    expect(count).toBe(1);
  });
});

describe("supersede at write time", () => {
  it("takes the older memory out of search at once and names the successor on fetch", async () => {
    const old = await save({
      title: "supersedemarker the review model is glm-5.3",
      body: "Saved in settings.",
    });
    const fresh = await save({
      title: "supersedemarker the nightly review is retired",
      body: "ADR-0025 retired it.",
      relates: [{ id: old.structuredContent.id, kind: "supersedes" }],
    });
    expect(await hits("supersedemarker")).toEqual([fresh.structuredContent.id]);
    const fetched = await tool("fetch", { id: old.structuredContent.id });
    expect(fetched.structuredContent?.metadata).toMatchObject({
      in_search: false,
      superseded_by: [
        {
          id: fresh.structuredContent.id,
          title: "supersedemarker the nightly review is retired",
        },
      ],
    });
    // Undo: a person removes the link and the older memory is back.
    const [link] = await listMemoryLinks(
      db,
      "local",
      fresh.structuredContent.id.slice(7),
    );
    await changeMemoryLink(
      env,
      fresh.structuredContent.id.slice(7),
      link.link_id,
      "remove",
      "local",
    );
    expect((await hits("supersedemarker")).sort()).toEqual(
      [old.structuredContent.id, fresh.structuredContent.id].sort(),
    );
  });

  it("never lets an inference replace an owner-stated memory until a person confirms", async () => {
    const owner = await save({
      title: "ownermarker staging holds real data",
      body: "The owner said so.",
      provenance: "owner",
    });
    const legacy = await save({
      title: "ownermarker deploys come from main only",
      body: "Owner decision.",
      type: "decision",
    });
    await db
      .prepare("UPDATE memories SET provenance = NULL WHERE memory_id = ?")
      .bind(legacy.structuredContent.id.slice(7))
      .run();
    const inference = await save({
      title: "ownermarker staging is disposable test data",
      body: "Concluded from the seed script.",
      relates: [
        { id: owner.structuredContent.id, kind: "supersedes" },
        { id: legacy.structuredContent.id, kind: "supersedes" },
      ],
    });
    expect(text(inference)).toContain(
      `${owner.structuredContent.id} is owner-stated`,
    );
    expect(text(inference)).toContain(
      `${legacy.structuredContent.id} is owner-stated`,
    );
    expect(await hits("ownermarker")).toHaveLength(3);
    // The owner's own correction does replace it.
    const corrected = await save({
      title: "ownermarker staging was reseeded",
      body: "The owner said the data was replaced.",
      provenance: "owner",
      relates: [{ id: owner.structuredContent.id, kind: "supersedes" }],
    });
    expect(text(corrected)).not.toContain("owner-stated");
    expect(await hits("ownermarker")).not.toContain(owner.structuredContent.id);
    // A person confirming the agent's link replaces the legacy decision.
    const [link] = (
      await listMemoryLinks(
        db,
        "local",
        inference.structuredContent.id.slice(7),
      )
    ).filter((row) => row.id === legacy.structuredContent.id);
    await changeMemoryLink(
      env,
      inference.structuredContent.id.slice(7),
      link.link_id,
      "confirm",
      "local",
    );
    expect(await hits("ownermarker")).not.toContain(
      legacy.structuredContent.id,
    );
  });
});

describe("provenance", () => {
  it("records the default and a stated provenance, and shows it in search and fetch", async () => {
    const inferred = await save({
      title: "provmarker the brief is cut at 7,800 characters",
      body: "Read in startup-brief.ts.",
    });
    const external = await save({
      title: "provmarker Hermes caps its store at 2,200 characters",
      body: "From the Hermes docs page.",
      provenance: "external",
    });
    const result = await tool("search", { query: "provmarker" });
    const byId = new Map(
      (
        result.structuredContent?.results as {
          id: string;
          metadata: { provenance?: string };
        }[]
      ).map((hit: { id: string; metadata: { provenance?: string } }) => [
        hit.id,
        hit.metadata.provenance,
      ]),
    );
    expect(byId.get(inferred.structuredContent.id)).toBe("inference");
    expect(byId.get(external.structuredContent.id)).toBe("external");
    const fetched = await tool("fetch", { id: external.structuredContent.id });
    expect(fetched.structuredContent?.metadata).toMatchObject({
      provenance: "external",
    });
  });
});

describe("forget by use", () => {
  const age = (id: string, days: number) =>
    db
      .prepare(
        "UPDATE memories SET updated_at = unixepoch() - ?, created_at = unixepoch() - ? WHERE memory_id = ?",
      )
      .bind(days * DAY, days * DAY, id.slice(7))
      .run();

  type Hit = { id: string; metadata: { unused_since?: number } };
  const ranked = async (query: string): Promise<Hit[]> =>
    ((await tool("search", { query, type: "memory" })).structuredContent
      ?.results ?? []) as Hit[];

  it("ranks memories unused for ninety days down, keeps them findable, keeps cores, and lifts one once fetched", async () => {
    // The stale one matches "usemarker deploys" better: twice in its title.
    const stale = await save({
      title: "usemarker deploys: usemarker deploys wait on the D1 lock",
      body: "Seen once, with the error zebrafinch-1123 in the build log.",
    });
    const recent = await save({
      title: "usemarker deploys wait on the migration audit",
      body: "query.ts.",
    });
    const core = await save({
      title: "usemarker core for valise",
      body: "Valise is the queue. usemarker deploys go through main.",
      type: "core",
    });
    const ids = (list: Hit[]) => list.map((hit) => hit.id);
    expect(ids(await ranked("usemarker deploys"))[0]).toBe(
      stale.structuredContent.id,
    );

    await age(stale.structuredContent.id, 91);
    await age(recent.structuredContent.id, 89);
    await age(core.structuredContent.id, 200);
    // Nothing leaves search: the nightly job folds uses and withdraws none.
    expect(await maintainMemoryUse(env)).toEqual({
      folded: 0,
      withdrawn: 0,
      restored: 0,
    });
    // Last now, below the core aged 200 days, which is never unused.
    const after = await ranked("usemarker deploys");
    expect(ids(after).sort()).toEqual(
      [
        stale.structuredContent.id,
        recent.structuredContent.id,
        core.structuredContent.id,
      ].sort(),
    );
    expect(after.at(-1)?.id).toBe(stale.structuredContent.id);
    expect(after.at(-1)?.metadata.unused_since).toBeLessThan(
      Date.now() / 1000 - 90 * DAY,
    );
    expect(after.slice(0, -1).map((hit) => hit.metadata.unused_since)).toEqual([
      undefined,
      undefined,
    ]);
    // A query only it answers still finds it first.
    expect(ids(await ranked("zebrafinch-1123"))).toEqual([
      stale.structuredContent.id,
    ]);
    // The brief has no query, so it leaves the brief.
    const brief = await readProjectBrief(
      db,
      "local",
      { since: 0 },
      Math.floor(Date.now() / 1000),
    );
    expect(brief.changed_memories.items.map((row) => row.id)).not.toContain(
      stale.structuredContent.id,
    );

    const fetched = await tool("fetch", { id: stale.structuredContent.id });
    expect(fetched.structuredContent?.metadata).toMatchObject({
      in_search: true,
      unused: true,
    });
    // That fetch is a use: tonight's fold lifts it back to its plain rank.
    expect(await maintainMemoryUse(env)).toMatchObject({
      folded: 1,
      withdrawn: 0,
      restored: 0,
    });
    const lifted = await ranked("usemarker deploys");
    expect(lifted[0].id).toBe(stale.structuredContent.id);
    expect(lifted[0].metadata.unused_since).toBeUndefined();
    const row = await db
      .prepare("SELECT last_used_at FROM memories WHERE memory_id = ?")
      .bind(stale.structuredContent.id.slice(7))
      .first<{ last_used_at: number }>();
    expect(row?.last_used_at).toBeGreaterThan(Date.now() / 1000 - 60);
    // A second night changes nothing.
    expect(await maintainMemoryUse(env)).toEqual({
      folded: 0,
      withdrawn: 0,
      restored: 0,
    });
  });

  it("restores a memory an earlier build withdrew as unused", async () => {
    const old = await save({
      title: "usemarker withdrawn before the rank-down change",
      body: "Body.",
    });
    await age(old.structuredContent.id, 120);
    await db
      .prepare("DELETE FROM search_docs WHERE doc_key = ?")
      .bind(old.structuredContent.id)
      .run();
    expect(await maintainMemoryUse(env)).toMatchObject({ restored: 1 });
    expect((await ranked("withdrawn"))[0]?.metadata.unused_since).toBeTypeOf(
      "number",
    );
  });
});
