import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { authenticatedTool, type ToolResult } from "./authenticated-call";
import { settleCoordinator } from "./settle-coordinator";

/**
 * Shortened ids, such as `todo:tdo_3536990c`, resolve to the one full id
 * of the caller's that they start; several matches refuse and list them.
 * `app/concepts/id-prefix.ts`, ADR-0003 amendment of 2026-12-13.
 */

const OWNER = "local";
const OTHER = "usr_id_prefix_other";
const SCOPES = [
  "todos:read",
  "todos:write",
  "search:read",
  "docs:write",
  "memories:write",
];

const tool = (userId: string, name: string, args: Record<string, unknown>) =>
  authenticatedTool(userId, SCOPES, name, args);

const text = (result: ToolResult) =>
  result.content.map((block) => block.text).join("\n");

beforeEach(async () => {
  await env.DB.prepare(
    `INSERT INTO users (user_id, display_name, created_at, email_verified)
     VALUES (?, ?, unixepoch(), 1)`,
  )
    .bind(OTHER, OTHER)
    .run();
});

afterEach(async () => {
  for (const userId of [OWNER, OTHER])
    await env.TODO_COORDINATOR.getByName(
      `todos:${userId}`,
    ).resetForDevelopment();
  for (const table of [
    "todo_comments",
    "todo_updates",
    "doc_comments",
    "doc_threads",
    "doc_revisions",
    "docs",
    "search_docs",
    "vector_pending",
    "todos",
    "memory_revisions",
    "memories",
    "mcp_calls",
  ])
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  await env.DB.prepare("DELETE FROM users WHERE user_id = ?").bind(OTHER).run();
});

/** A to-do row written directly, so its id can be chosen. */
async function plantTodo(userId: string, todoId: string) {
  await env.DB.prepare(
    `INSERT INTO todos (todo_id, user_id, title, source_agent, created_at, updated_at)
     VALUES (?, ?, ?, 'test', unixepoch(), unixepoch())`,
  )
    .bind(todoId, userId, `Planted ${todoId}`)
    .run();
}

async function plantDoc(docId: string) {
  await env.DB.prepare(
    `INSERT INTO docs (doc_id, user_id, title, body, revision, source_agent, source_client, created_at, updated_at)
     VALUES (?, ?, ?, '', 1, 'test', 'test', unixepoch(), unixepoch())`,
  )
    .bind(docId, OWNER, `Planted ${docId}`)
    .run();
}

async function todoRow(todoId: string) {
  return env.DB.prepare(
    "SELECT state, fencing_token FROM todos WHERE todo_id = ?",
  )
    .bind(todoId)
    .first<{ state: string; fencing_token: number }>();
}

describe("a unique id prefix", () => {
  it("resolves in fetch and every to-do write, answering with the full id", async () => {
    const created = await tool(OWNER, "create_todo", {
      title: "Prefix resolution target",
      project: "p",
    });
    const full = String(created.structuredContent?.id);
    // `todo:tdo_` and the first 8 hex characters, as agents shorten them.
    const short = full.slice(0, "todo:tdo_".length + 8);

    const fetched = await tool(OWNER, "fetch", { id: short });
    expect(fetched.isError).toBeFalsy();
    expect(fetched.structuredContent?.id).toBe(full);
    expect(text(fetched)).toContain(`${short} is the start of ${full}`);

    const claimed = await tool(OWNER, "claim_todo", { id: short });
    expect(claimed.isError).toBeFalsy();
    expect(claimed.structuredContent?.id).toBe(full);
    expect(text(claimed)).toContain(`is the start of ${full}`);
    const token = claimed.structuredContent?.token;

    const updated = await tool(OWNER, "update_todo", {
      id: short,
      token,
      body: "Found the call site.",
    });
    expect(updated.isError).toBeFalsy();
    expect(updated.structuredContent?.id).toBe(full);

    const commented = await tool(OWNER, "comment_todo", {
      id: short,
      body: "A question for the holder.",
    });
    expect(commented.isError).toBeFalsy();
    expect(commented.structuredContent?.id).toBe(full);

    const tagged = await tool(OWNER, "edit_todo_tags", {
      id: short,
      add_tags: ["ids"],
    });
    expect(tagged.isError).toBeFalsy();
    expect(tagged.structuredContent?.id).toBe(full);

    const completed = await tool(OWNER, "complete_todo", {
      id: short,
      token,
      summary: "Resolved through a prefix.",
    });
    expect(completed.isError).toBeFalsy();
    expect(completed.structuredContent?.id).toBe(full);
    await settleCoordinator(env.TODO_COORDINATOR.getByName(`todos:${OWNER}`));
    expect(await todoRow(full.slice("todo:".length))).toMatchObject({
      state: "done",
    });
  });

  it("resolves a memory, and never a deleted one", async () => {
    const saved = await tool(OWNER, "save_memory", {
      title: "The prefix fixture's D1 table is named prefix_probe_rows",
      body: "Seen in test/mcp/id-prefixes.worker.test.ts.",
      type: "fact",
      tags: ["ids"],
    });
    expect(saved.isError, text(saved)).toBeFalsy();
    const full = String(saved.structuredContent?.id);
    const short = full.slice(0, "memory:mem_".length + 8);
    const fetched = await tool(OWNER, "fetch", { id: short });
    expect(fetched.structuredContent?.id).toBe(full);

    await env.DB.prepare(
      "UPDATE memories SET deleted_at = unixepoch() WHERE memory_id = ?",
    )
      .bind(full.slice("memory:".length))
      .run();
    const gone = await tool(OWNER, "fetch", { id: short });
    expect(text(gone)).toBe(`No active item exists for ${short}.`);
  });

  it("keeps a doc's revision suffix", async () => {
    const saved = await tool(OWNER, "save_doc", {
      title: "Prefix doc",
      body: "First body.",
    });
    const full = String(saved.structuredContent?.id);
    const short = full.slice(0, "doc:doc_".length + 8);
    const fetched = await tool(OWNER, "fetch", { id: `${short}#r-1` });
    expect(fetched.isError).toBeFalsy();
    expect(text(fetched)).toContain(`is the start of ${full}`);
    expect(fetched.structuredContent?.text).toContain("First body.");
  });

  it("does not answer for a full id, or for fewer than 8 hex characters", async () => {
    const created = await tool(OWNER, "create_todo", {
      title: "Full id target",
      project: "p",
    });
    const full = String(created.structuredContent?.id);

    const hit = await tool(OWNER, "fetch", { id: full });
    expect(hit.structuredContent?.id).toBe(full);
    expect(text(hit)).not.toContain("is the start of");

    const seven = full.slice(0, "todo:tdo_".length + 7);
    const miss = await tool(OWNER, "fetch", { id: seven });
    expect(miss.isError).toBe(true);
    expect(text(miss)).toBe(`No active item exists for ${seven}.`);

    const absent = "todo:tdo_00000000-0000-4000-8000-000000000000";
    const fullMiss = await tool(OWNER, "fetch", { id: absent });
    expect(text(fullMiss)).toBe(`No active item exists for ${absent}.`);
  });
});

describe("an ambiguous id prefix", () => {
  const first = "tdo_abcdef01-0000-4000-8000-000000000001";
  const second = "tdo_abcdef01-0000-4000-8000-000000000002";
  const theirs = "tdo_abcdef01-0000-4000-8000-000000000003";

  beforeEach(async () => {
    await plantTodo(OWNER, first);
    await plantTodo(OWNER, second);
    await plantTodo(OTHER, theirs);
  });

  it("is refused by fetch, listing only the caller's candidates", async () => {
    const result = await tool(OWNER, "fetch", { id: "todo:tdo_abcdef01" });
    expect(result.isError).toBe(true);
    expect(text(result)).toBe(
      `todo:tdo_abcdef01 is the start of more than one id: todo:${first}, todo:${second}. Nothing was done. Call again with one full id.`,
    );
  });

  it("is refused by every write, which changes nothing", async () => {
    const short = "todo:tdo_abcdef01";
    for (const [name, args] of [
      ["claim_todo", { id: short }],
      ["update_todo", { id: short, token: 1, body: "progress" }],
      ["complete_todo", { id: short, summary: "closed" }],
      ["comment_todo", { id: short, body: "a comment" }],
      ["edit_todo_tags", { id: short, add_tags: ["x"] }],
    ] as const) {
      const result = await tool(OWNER, name, args);
      expect(result.isError, name).toBe(true);
      expect(text(result), name).toContain("is the start of more than one id");
    }
    await settleCoordinator(env.TODO_COORDINATOR.getByName(`todos:${OWNER}`));
    for (const id of [first, second])
      expect(await todoRow(id)).toEqual({ state: "pending", fencing_token: 0 });
    const writes = await env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM todo_comments) + (SELECT COUNT(*) FROM todo_updates) AS n`,
    ).first<{ n: number }>();
    expect(writes?.n).toBe(0);
  });

  it("stays ambiguous while the prefix fits both", async () => {
    // Both share every character but the last.
    const short = `todo:${second.slice(0, -1)}`;
    expect(text(await tool(OWNER, "fetch", { id: short }))).toContain(
      "more than one id",
    );
  });

  it("never resolves to another user's id", async () => {
    const result = await tool(OWNER, "fetch", {
      id: "todo:tdo_abcdef01-0000-4000-8000-00000000000",
    });
    expect(text(result)).not.toContain(theirs);
    const alone = await tool(OTHER, "fetch", { id: "todo:tdo_abcdef01" });
    expect(alone.structuredContent?.id).toBe(`todo:${theirs}`);
  });
});

describe("doc ids, which are UUIDv7", () => {
  it("are ambiguous when created in the same minute", async () => {
    // The first 8 hex characters of a UUIDv7 are a 65-second time bucket.
    await plantDoc("doc_01a27007-5071-7000-bb03-79d6268660d7");
    await plantDoc("doc_01a27007-a838-7000-aaf3-307d02da95c8");
    const result = await tool(OWNER, "fetch", { id: "doc:doc_01a27007" });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain(
      "doc:doc_01a27007-5071-7000-bb03-79d6268660d7, doc:doc_01a27007-a838-7000-aaf3-307d02da95c8",
    );
  });
});
