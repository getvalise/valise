import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { CoreMemoryError } from "~/concepts/core-memory";
import { editMemory, listMemoryRevisions } from "~/concepts/memories";
import { getBriefOutput } from "~/mcp/contracts";
import { callMcp } from "./fixture-worker";

/** Core memories, ADR-0025: one per project and one global, capped, patched. */
const db = env.DB;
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

/** A tool result read loosely: these tests assert on its shape. */
type ToolResult = {
  isError?: boolean;
  content?: { text?: string }[];
  structuredContent: any;
};
async function tool(
  name: string,
  args: Record<string, unknown>,
  agent = "model-a",
): Promise<ToolResult> {
  return (await callMcp("tools/call", { name, arguments: args }, agent)).value
    .result as unknown as ToolResult;
}
function errorText(result: ToolResult) {
  return result.content?.[0]?.text ?? "";
}
async function saveCore(body: string, project?: string, type = "core") {
  return tool("save_memory", {
    title: "Core memory",
    body,
    type,
    tags: ["core"],
    ...(project && { project }),
  });
}
async function coreId(body: string, project?: string) {
  const result = await saveCore(body, project);
  expect(result.isError).not.toBe(true);
  return result.structuredContent.id as string;
}
async function bodyOf(id: string) {
  const row = await db
    .prepare("SELECT body FROM memories WHERE memory_id = ?")
    .bind(id.slice("memory:".length))
    .first<{ body: string }>();
  return row?.body;
}

describe("saving a core memory", () => {
  it("stores the type as core in any case, one per project ignoring case, plus one global", async () => {
    const result = await saveCore("Purpose: one queue.", "valise", "Core");
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent.metadata.type).toBe("core");
    const id = result.structuredContent.id;

    // Drift hygiene folds "Valise" into the stored spelling before the check.
    const again = await saveCore("Another.", "Valise");
    expect(again.isError).toBe(true);
    expect(errorText(again)).toBe(
      `Project "valise" already has a core memory, ${id}. Change it with edit_memory and patch.`,
    );

    const global = await saveCore("Owner prefers plain words.");
    expect(global.isError).not.toBe(true);
    const second = await saveCore("Another global.");
    expect(errorText(second)).toContain(
      "You already have a global core memory, memory:mem_",
    );
    expect(await saveCore("Other project.", "meos")).not.toHaveProperty(
      "isError",
      true,
    );
  });

  it("refuses a body over the cap and saves nothing", async () => {
    const project = await saveCore("x".repeat(3001), "valise");
    expect(project.isError).toBe(true);
    expect(errorText(project)).toContain(
      'The core memory for project "valise" would be 3,001 characters; the cap is 3,000. Nothing was saved.',
    );
    const global = await saveCore("y".repeat(2001));
    expect(errorText(global)).toContain(
      "The global core memory would be 2,001 characters; the cap is 2,000.",
    );
    expect(
      await db.prepare("SELECT COUNT(*) AS n FROM memories").first(),
    ).toEqual({ n: 0 });
    // Exactly at the cap is allowed.
    expect((await saveCore("z".repeat(3000), "valise")).isError).not.toBe(true);
  });

  it("is held to one live row per project by the index, archived ones aside", async () => {
    const insert = (id: string, deleted: number | null) =>
      db
        .prepare(
          `INSERT INTO memories (memory_id, user_id, memory_type, body, project,
             source_agent, source_client, created_at, updated_at, deleted_at)
           VALUES (?, 'local', 'core', 'b', 'Valise', 'a', 'c', 1, 1, ?)`,
        )
        .bind(id, deleted)
        .run();
    await insert("mem_old", 5);
    await insert("mem_live", null);
    await expect(insert("mem_race", null)).rejects.toThrow(/UNIQUE/);
  });
});

describe("patching a core memory", () => {
  it("replaces, removes a whole line and appends, writing one revision", async () => {
    const id = await coreId(
      "- Purpose: one queue.\n- Old trap.\n- Keep.",
      "valise",
    );
    const result = await tool("edit_memory", {
      id,
      patch: [
        { old_text: "one queue", new_text: "the only queue" },
        { old_text: "- Old trap.", new_text: "" },
        { new_text: "- New line." },
      ],
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent.text).toBe(
      "- Purpose: the only queue.\n- Keep.\n- New line.",
    );
    const revisions = await listMemoryRevisions(db, "local", id.slice(7));
    expect(revisions).toHaveLength(1);
    expect(revisions[0].body).toBe(
      "- Purpose: one queue.\n- Old trap.\n- Keep.",
    );
  });

  it("refuses a missing or repeated old_text and changes nothing", async () => {
    const id = await coreId("a line\na line\nunique", "valise");
    const missing = await tool("edit_memory", {
      id,
      patch: [
        { old_text: "unique", new_text: "U" },
        { old_text: "absent", new_text: "" },
      ],
    });
    expect(errorText(missing)).toBe(
      "patch[1].old_text does not occur in the core memory as the earlier edits left it. Read it again with get_brief or fetch and copy the text exactly.",
    );
    const repeated = await tool("edit_memory", {
      id,
      patch: [{ old_text: "a line", new_text: "b" }],
    });
    expect(errorText(repeated)).toBe(
      "patch[0].old_text occurs 2 times in the core memory; include more of the surrounding text so it occurs once.",
    );
    expect(await bodyOf(id)).toBe("a line\na line\nunique");
  });

  it("refuses body on a core, and patch on any other memory", async () => {
    const id = await coreId("Purpose.", "valise");
    const body = await tool("edit_memory", { id, body: "Rewritten." });
    expect(body.isError).toBe(true);
    expect(errorText(body)).toContain(
      "is a core memory, which changes only through patch",
    );
    const both = await tool("edit_memory", {
      id,
      body: "x",
      patch: [{ new_text: "y" }],
    });
    expect(errorText(both)).toBe("Send patch or body, not both.");

    const fact = await tool("save_memory", {
      title: "A fact",
      body: "Body",
      type: "fact",
      tags: ["t"],
    });
    const onFact = await tool("edit_memory", {
      id: fact.structuredContent.id,
      patch: [{ new_text: "more" }],
    });
    expect(errorText(onFact)).toContain(
      "patch changes a core memory only, and memory:mem_",
    );
    // Title and tags still change the ordinary way.
    expect(
      (await tool("edit_memory", { id, title: "Valise core" })).isError,
    ).not.toBe(true);
  });

  it("refuses a patch over the cap, naming the longest lines and the oldest", async () => {
    const long = `Long line ${"l".repeat(1400)}`;
    const id = await coreId(`Oldest line.\n${long}`, "valise");
    // Age the first version so the oldest line has a date before today.
    await db
      .prepare(
        "UPDATE memories SET created_at = 1700000000 WHERE memory_id = ?",
      )
      .bind(id.slice(7))
      .run();
    const result = await tool("edit_memory", {
      id,
      patch: [{ new_text: `Added ${"a".repeat(1700)}` }],
    });
    expect(result.isError).toBe(true);
    const text = errorText(result);
    expect(text).toContain(
      'The core memory for project "valise" would be 3,130 characters; the cap is 3,000. Nothing was saved.',
    );
    expect(text).toContain('Longest lines: "Added aaaa');
    expect(text).toContain('"Oldest line." (since 2023-11-14)');
    expect(await bodyOf(id)).toBe(`Oldest line.\n${long}`);
  });

  it("refuses an edit computed from a body that has since changed", async () => {
    const id = await coreId("Purpose.", "valise");
    const provenance = {
      userId: "local",
      agent: "a",
      client: "c",
      session: null,
    };
    await expect(
      editMemory(env, id.slice(7), { body: "New." }, provenance, [], {
        expectedBody: "Something else.",
      }),
    ).rejects.toThrow(CoreMemoryError);
    expect(await bodyOf(id)).toBe("Purpose.");
  });

  it("checks the cap and the one-per-project rule when a memory becomes a core", async () => {
    await coreId("Existing.", "valise");
    const fact = await tool("save_memory", {
      title: "A fact",
      body: "Body",
      type: "fact",
      tags: ["t"],
      project: "valise",
    });
    const result = await tool("edit_memory", {
      id: fact.structuredContent.id,
      type: "core",
    });
    expect(errorText(result)).toContain(
      'Project "valise" already has a core memory',
    );
    const big = await tool("save_memory", {
      title: "Big",
      body: "b".repeat(2500),
      type: "fact",
      tags: ["t"],
    });
    const global = await tool("edit_memory", {
      id: big.structuredContent.id,
      type: "core",
    });
    expect(errorText(global)).toContain(
      "The global core memory would be 2,500 characters",
    );
  });
});

describe("get_brief's core section", () => {
  it("returns the project's core, matched ignoring case, and the global one always", async () => {
    const project = await coreId("Valise purpose.", "Valise");
    const global = await coreId("Owner prefers plain words.");
    const scoped = await tool("get_brief", { project: "valise" });
    expect(getBriefOutput.safeParse(scoped.structuredContent).success).toBe(
      true,
    );
    expect(scoped.structuredContent.core).toMatchObject({
      project: {
        id: project,
        text: "Valise purpose.",
        project: "Valise",
        chars: 15,
        cap: 3000,
      },
      global: { id: global, cap: 2000, project: null },
    });
    expect(scoped.structuredContent.core.project.saved_by).toBeTruthy();

    const unscoped = await tool("get_brief", {});
    expect(unscoped.structuredContent.core).toMatchObject({
      project: null,
      global: { id: global },
    });
  });

  it("names the last editor once a core has been patched", async () => {
    const id = await coreId("Purpose.", "valise");
    await tool(
      "edit_memory",
      { id, patch: [{ new_text: "More." }] },
      "model-b",
    );
    const brief = await tool("get_brief", { project: "valise" });
    expect(brief.structuredContent.core.project.text).toBe("Purpose.\nMore.");
    expect(brief.structuredContent.core.project.saved_by).toBe("model-b");
  });
});
