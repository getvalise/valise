import { env } from "cloudflare:test";
import { afterEach, expect, it } from "vitest";
import { TOOL_HINTS } from "~/mcp/annotations";
import { callMcp } from "./fixture-worker";

// ADR-0003, amendment of 2026-11-29: both plugin directories refuse a server
// whose tools leave a hint or the title unset.

afterEach(async () => {
  for (const table of ["search_docs", "skill_versions", "skills", "mcp_calls"])
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  await env.DB.prepare(
    "INSERT INTO search_docs_fts(search_docs_fts) VALUES('rebuild')",
  ).run();
  const objects = await env.BUNDLES.list();
  if (objects.objects.length)
    await env.BUNDLES.delete(objects.objects.map((object) => object.key));
});

type ListedTool = {
  name: string;
  title?: string;
  annotations?: Record<string, unknown>;
};

it("gives every listed tool a title and all three hints as booleans", async () => {
  const published = await callMcp("tools/call", {
    name: "publish_skill",
    arguments: {
      body: "---\nname: hinted\ndescription: Annotation test subject.\n---\n\nDo the hinted thing.\n",
    },
  });
  expect(published.response.status, published.raw).toBe(200);

  const { value } = await callMcp("tools/list", {});
  const tools = value.result.tools as ListedTool[];
  expect(tools.map((tool) => tool.name)).toContain("skill_hinted");

  for (const tool of tools) {
    expect(tool.title, tool.name).toMatch(/\S/);
    for (const hint of ["readOnlyHint", "destructiveHint", "openWorldHint"])
      expect(typeof tool.annotations?.[hint], `${tool.name} ${hint}`).toBe(
        "boolean",
      );
    // A read-only tool cannot also destroy.
    if (tool.annotations?.readOnlyHint)
      expect(tool.annotations.destructiveHint, tool.name).toBe(false);
  }

  // Every static tool is in the table, and the table names no retired tool.
  const listed = new Set(tools.map((tool) => tool.name));
  const statics = [...listed].filter((name) => !name.startsWith("skill_"));
  expect(statics.sort()).toEqual(Object.keys(TOOL_HINTS).sort());

  const byName = new Map(tools.map((tool) => [tool.name, tool.annotations]));
  expect(byName.get("skill_hinted")).toMatchObject({ readOnlyHint: true });
  expect(byName.get("search")).toMatchObject({ readOnlyHint: true });
  expect(byName.get("create_todo")).toMatchObject({
    readOnlyHint: false,
    destructiveHint: false,
  });
  expect(byName.get("edit_hook")).toMatchObject({ destructiveHint: true });
  expect(byName.get("save_source")).toMatchObject({ openWorldHint: true });
  expect(byName.get("update_asset")).toMatchObject({
    destructiveHint: true,
    openWorldHint: true,
  });
});
