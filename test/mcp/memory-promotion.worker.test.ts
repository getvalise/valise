import { env } from "cloudflare:test";
import { afterEach, expect, it } from "vitest";
import { runPromotion } from "~/concepts/memory-promotion";
import { completeTodo } from "~/concepts/todos";
import { authenticatedTool } from "./authenticated-call";

/** What an agent sees of a promoted memory over MCP. ADR-0025. */
const SCOPES = ["memories:read", "memories:write", "search:read"];
const tool = (name: string, args: Record<string, unknown>) =>
  authenticatedTool("local", SCOPES, name, args);

afterEach(async () => {
  for (const table of [
    "memory_promotions",
    "promotion_runs",
    "todo_updates",
    "todos",
    "memory_revisions",
    "search_docs",
    "vector_pending",
    "memories",
    "mcp_calls",
  ])
    await env.DB.prepare(`DELETE FROM ${table}`).run();
});

it("fetch names the document a promoted memory went into, and search no longer returns it", async () => {
  const ids: string[] = [];
  for (const [title, session] of [
    ["Gannet merges with --delete-branch close the PRs stacked on it", "s1"],
    [
      "Merging with --delete-branch closes PRs stacked on the gannet branch",
      "s2",
    ],
  ]) {
    const saved = await authenticatedTool(
      "local",
      SCOPES,
      "save_memory",
      {
        type: "insight",
        title,
        body: `${title}. Retarget them first.`,
        tags: ["merging"],
        project: "valise",
      },
      { "x-valise-session": session },
    );
    if (saved.isError) throw new Error(JSON.stringify(saved));
    ids.push(saved.structuredContent?.id as string);
  }
  const before = await tool("search", { query: "gannet", type: "memory" });
  expect(JSON.stringify(before.structuredContent)).toContain(ids[0]);

  await runPromotion(env, "local");
  const todo = await env.DB.prepare(
    "SELECT todo_id FROM todos WHERE tags_json LIKE '%memory-promotion%'",
  ).first<{ todo_id: string }>();
  const summary = "Promoted into AGENTS.md of getvalise/valise in PR #41.";
  await completeTodo(env, `todo:${todo?.todo_id}`, undefined, summary, {
    userId: "local",
    agent: "vitest",
    client: "test",
    session: null,
  });
  await runPromotion(env, "local", Math.floor(Date.now() / 1000) + 86_400);

  const fetched = await tool("fetch", { id: ids[0] });
  expect(fetched.structuredContent?.metadata?.promoted_into).toMatchObject({
    todo: `todo:${todo?.todo_id}`,
    document: summary,
  });
  const after = await tool("search", { query: "gannet", type: "memory" });
  expect(JSON.stringify(after.structuredContent)).not.toContain(ids[0]);
  expect(JSON.stringify(after.structuredContent)).not.toContain(ids[1]);
});
