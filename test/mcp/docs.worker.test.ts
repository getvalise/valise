import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import {
  commentDoc,
  createDoc,
  DocRefused,
  readDoc,
  updateDoc,
} from "~/concepts/docs";
import { getBriefOutput } from "~/mcp/contracts";
import { callMcp } from "./fixture-worker";

// ADR-0029, "Evidence boundary": data integrity and retrieval over MCP.
const db = env.DB;

afterEach(async () => {
  for (const table of [
    "doc_comments",
    "doc_threads",
    "doc_revisions",
    "docs",
    "transcript_mentions",
    "transcripts",
    "search_docs",
  ])
    await db.prepare(`DELETE FROM ${table}`).run();
  await db
    .prepare("INSERT INTO search_docs_fts(search_docs_fts) VALUES('rebuild')")
    .run();
});

const BODY = `# Cache plan

## Current state

The cache is warm before noon and cold after midnight.

## Open questions

Should the **cap** be 100,000 characters?

## Next step

Write the migration.
`;

async function tool(name: string, args: Record<string, unknown>) {
  const { response, raw, value } = await callMcp("tools/call", {
    name,
    arguments: args,
  });
  expect(response.status, raw).toBe(200);
  return value.result as {
    isError?: boolean;
    content: { text: string }[];
    structuredContent: Record<string, unknown> & {
      metadata?: Record<string, unknown>;
    };
  };
}

async function ok(name: string, args: Record<string, unknown>) {
  const result = await tool(name, args);
  expect(result.isError, result.content[0]?.text).not.toBe(true);
  return result.structuredContent;
}

async function refused(name: string, args: Record<string, unknown>) {
  const result = await tool(name, args);
  expect(result.isError).toBe(true);
  return result.content[0].text;
}

async function newDoc(body = BODY) {
  const saved = await ok("save_doc", {
    title: "Cache plan",
    body,
    project: "valise",
  });
  return saved.id as string;
}

async function count(sql: string, ...binds: unknown[]) {
  const row = await db
    .prepare(sql)
    .bind(...binds)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

describe("save_doc", () => {
  it("creates a doc at revision 1 with its projection, and a retried create writes nothing", async () => {
    const first = await ok("save_doc", { title: "Cache plan", body: BODY });
    expect(first).toMatchObject({
      created: true,
      revision: 1,
      open_threads: 0,
    });
    expect(first.id).toMatch(/^doc:doc_[0-9a-f-]{36}$/);
    const again = await ok("save_doc", { title: "Cache plan", body: BODY });
    expect(again).toMatchObject({ id: first.id, created: false, revision: 1 });
    expect(await count("SELECT COUNT(*) AS n FROM docs")).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM doc_revisions")).toBe(1);
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM search_docs WHERE doc_key = ?",
        first.id,
      ),
    ).toBe(1);
  });

  it("revises by body and by patch, and refuses a stale revision without writing", async () => {
    const id = await newDoc();
    const whole = await ok("save_doc", {
      id,
      expected_revision: 1,
      body: BODY.replace(
        "Write the migration.",
        "Write the migration and the tools.",
      ),
      note: "Next step grew",
    });
    expect(whole.revision).toBe(2);
    const patched = await ok("save_doc", {
      id,
      expected_revision: 2,
      patch: [{ old_text: "and the tools", new_text: "and both tools" }],
    });
    expect(patched.revision).toBe(3);
    const message = await refused("save_doc", {
      id,
      expected_revision: 2,
      body: "Lost update",
    });
    expect(message).toBe(
      `${id} is at revision 3, not the expected one. Fetch it, merge your change into the current body, and save with expected_revision 3.`,
    );
    const fetched = await ok("fetch", { id });
    expect(fetched.text).toContain("Write the migration and both tools.");
    expect(await count("SELECT COUNT(*) AS n FROM doc_revisions")).toBe(3);
    expect(
      await refused("save_doc", { id, body: "No revision named" }),
    ).toContain("Pass expected_revision 3");
    expect(
      await refused("save_doc", {
        id,
        expected_revision: 3,
        patch: [{ old_text: "not in the body", new_text: "x" }],
      }),
    ).toContain(`does not occur in ${id}`);
  });

  it("changes details without a revision or a revision check", async () => {
    const id = await newDoc();
    const saved = await ok("save_doc", {
      id,
      title: "Cache plan, renamed",
      tags: ["cache"],
      refs: [{ kind: "branch", value: "docs-data" }],
    });
    expect(saved.revision).toBe(1);
    const fetched = await ok("fetch", { id });
    expect(fetched.title).toBe("Cache plan, renamed");
    expect(fetched.metadata).toMatchObject({
      revision: 1,
      tags: ["cache"],
      refs: [{ kind: "branch", value: "docs-data" }],
    });
  });

  it("archives out of search and the brief, refuses edits and comments, and restores", async () => {
    const id = await newDoc();
    await ok("comment_doc", { id, body: "Who owns this?" });
    const archived = await ok("save_doc", { id, archived: true });
    expect(archived.archived).toBe(true);
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM search_docs WHERE doc_key = ?",
        id,
      ),
    ).toBe(0);
    const brief = getBriefOutput.parse(await ok("get_brief", {}));
    expect(brief.docs?.items ?? []).toEqual([]);
    const archivedMessage = `${id} is archived. Restore it with save_doc archived: false first.`;
    expect(await refused("comment_doc", { id, body: "Hello?" })).toBe(
      archivedMessage,
    );
    expect(
      await refused("save_doc", { id, expected_revision: 1, body: "New text" }),
    ).toBe(archivedMessage);
    expect((await ok("fetch", { id })).metadata).toHaveProperty("archived_at");
    await ok("save_doc", { id, archived: false });
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM search_docs WHERE doc_key = ?",
        id,
      ),
    ).toBe(1);
  });

  it("reports the open threads a body change took out of the text", async () => {
    const id = await newDoc();
    const thread = await ok("comment_doc", {
      id,
      quote: "cold after midnight",
      body: "Is that measured?",
    });
    const saved = await ok("save_doc", {
      id,
      expected_revision: 1,
      patch: [
        {
          old_text: "The cache is warm before noon and cold after midnight.",
          new_text: "The cache is always warm.",
        },
      ],
    });
    expect(saved.detached).toEqual([
      { thread: thread.id, quote: "cold after midnight" },
    ]);
    const fetched = await ok("fetch", { id });
    const threads = fetched.metadata?.threads as {
      id: string;
      anchored: boolean;
    }[];
    expect(threads).toMatchObject([{ id: thread.id, anchored: false }]);
    // Revision 1 reads the thread in its place.
    const old = await ok("fetch", { id: `${id}#r-1` });
    expect(old.id).toBe(`${id}#r-1`);
    expect(old.text).toContain("cold after midnight");
    expect(old.metadata?.threads).toMatchObject([
      { id: thread.id, anchored: true },
    ]);
  });
});

describe("comment_doc", () => {
  it("anchors a quote of the text as it reads, including one sent as markdown", async () => {
    const id = await newDoc();
    const plain = await ok("comment_doc", {
      id,
      quote: "cold after midnight",
      revision: 1,
      body: "Measured?",
    });
    expect(plain).toMatchObject({
      state: "open",
      waiting_on: "owner",
      anchored: true,
    });
    const marked = await ok("comment_doc", {
      id,
      quote: "Should the **cap** be",
      body: "Default yes.",
    });
    expect(marked.anchored).toBe(true);
    const stored = await db
      .prepare(
        "SELECT quote, prefix, suffix FROM doc_threads WHERE thread_id = ?",
      )
      .bind(marked.id)
      .first<{ quote: string; prefix: string; suffix: string }>();
    expect(stored?.quote).toBe("Should the cap be");
    expect(stored?.suffix.startsWith(" 100,000 characters?")).toBe(true);
  });

  it("refuses a missing quote, an ambiguous one, and one read from an old revision", async () => {
    const id = await newDoc();
    expect(
      await refused("comment_doc", { id, quote: "not in it", body: "?" }),
    ).toBe(
      `The quote is not in ${id} as it reads. Quote a phrase of plain words from one paragraph, without markdown syntax such as **, \`, [ ]( ) or #.`,
    );
    expect(
      await refused("comment_doc", { id, quote: "the", body: "?" }),
    ).toMatch(
      new RegExp(
        `^The quote appears \\d+ times in ${id}\\. Quote a longer phrase`,
      ),
    );
    await ok("save_doc", { id, expected_revision: 1, body: `${BODY}\nMore.` });
    expect(
      await refused("comment_doc", {
        id,
        quote: "cold after midnight",
        revision: 1,
        body: "?",
      }),
    ).toBe(`${id} is at revision 2. Fetch it and quote the current text.`);
    expect(await count("SELECT COUNT(*) AS n FROM doc_threads")).toBe(0);
  });

  it("opens a thread on the whole doc, and does not add a retried comment twice", async () => {
    const id = await newDoc();
    const first = await ok("comment_doc", { id, body: "Who reviews this?" });
    expect(first).toMatchObject({ anchored: null, waiting_on: "owner" });
    const retry = await ok("comment_doc", { id, body: "Who reviews this?" });
    expect(retry).toMatchObject({ id: first.id, comment_id: null });
    const reply = await ok("comment_doc", {
      id,
      thread: first.id,
      body: "Who reviews this?",
    });
    expect(reply.comment_id).toBeNull();
    expect(await count("SELECT COUNT(*) AS n FROM doc_comments")).toBe(1);
  });

  it("moves a thread's state as the table in ADR-0029 says", async () => {
    const id = await newDoc();
    const docId = id.slice("doc:".length);
    const agent = await ok("comment_doc", { id, body: "Agent asks" });
    const thread = agent.id as string;
    const owner = {
      userId: "local",
      agent: "console",
      client: "console",
      session: null,
    };
    const state = async () =>
      db
        .prepare(
          "SELECT state, waiting_on, resolved_by FROM doc_threads WHERE thread_id = ?",
        )
        .bind(thread)
        .first();

    // An agent opened it: waiting on the owner. The owner replies.
    expect(await state()).toEqual({
      state: "open",
      waiting_on: "owner",
      resolved_by: null,
    });
    await commentDoc(
      db,
      docId,
      { thread, body: "Owner answers" },
      "owner",
      owner,
    );
    expect(await state()).toEqual({
      state: "open",
      waiting_on: "agent",
      resolved_by: null,
    });
    // Resolve with a comment, by an agent.
    await ok("comment_doc", { id, thread, resolve: true, body: "Done" });
    expect(await state()).toEqual({
      state: "resolved",
      waiting_on: null,
      resolved_by: "agent",
    });
    // Resolving a resolved thread changes nothing, even from the other side.
    await commentDoc(db, docId, { thread, resolve: true }, "owner", owner);
    expect(await state()).toEqual({
      state: "resolved",
      waiting_on: null,
      resolved_by: "agent",
    });
    // A reply to a resolved thread reopens it.
    await commentDoc(
      db,
      docId,
      { thread, body: "One more thing" },
      "owner",
      owner,
    );
    expect(await state()).toEqual({
      state: "open",
      waiting_on: "agent",
      resolved_by: null,
    });
    // Resolve without a comment, then reopen without one: waits on the other side.
    await ok("comment_doc", { id, thread, resolve: true });
    const reopened = await commentDoc(
      db,
      docId,
      { thread, resolve: false },
      "owner",
      owner,
    );
    expect(reopened).toMatchObject({
      state: "open",
      waitingOn: "agent",
      commentId: null,
    });
    // Reopening an open thread changes nothing.
    const before = await state();
    await ok("comment_doc", { id, thread, resolve: false });
    expect(await state()).toEqual(before);
  });
});

describe("reading docs", () => {
  it("fetch orders threads, caps comments, and pages resolved threads under full", async () => {
    const id = await newDoc();
    const late = await ok("comment_doc", {
      id,
      quote: "Write the migration",
      body: "Which?",
    });
    const early = await ok("comment_doc", {
      id,
      quote: "warm before noon",
      body: "Sure?",
    });
    const whole = await ok("comment_doc", { id, body: "Overall fine" });
    for (let n = 0; n < 12; n++)
      await ok("comment_doc", { id, thread: whole.id, body: `Reply ${n}` });
    const resolved = await ok("comment_doc", { id, body: "Old point" });
    await ok("comment_doc", { id, thread: resolved.id, resolve: true });

    const brief = await ok("fetch", { id });
    const threads = brief.metadata?.threads as {
      id: string;
      comments: unknown[];
      older_comments?: number;
    }[];
    expect(threads.map((t) => t.id)).toEqual([whole.id, early.id, late.id]);
    expect(threads[0].comments).toHaveLength(10);
    expect(threads[0].older_comments).toBe(3);
    expect(brief.metadata).toMatchObject({
      revision: 1,
      revisions: 1,
      resolved_threads: 1,
    });
    expect(brief.metadata).not.toHaveProperty("resolved");

    const full = await ok("fetch", { id, full: true });
    const fullThreads = full.metadata?.threads as { comments: unknown[] }[];
    expect(fullThreads[0].comments).toHaveLength(13);
    expect(full.metadata).toMatchObject({
      resolved: [{ id: resolved.id, state: "resolved", resolved_by: "agent" }],
      next_cursor: null,
    });
  });

  it("fetch lists the transcripts that mention the doc, newest first", async () => {
    const id = await newDoc();
    for (const [n, lastAt] of [
      [1, 100],
      [2, 300],
    ])
      await db.batch([
        db
          .prepare(
            `INSERT INTO transcripts (transcript_id, user_id, client, device, session_id, title,
               last_at, source_agent, source_client, created_at, updated_at)
             VALUES (?, 'local', 'claude-code', 'mac', ?, ?, ?, 'test', 'test', 1, 1)`,
          )
          .bind(`trn_${n}`, `s${n}`, `Session ${n}`, lastAt),
        db
          .prepare(
            "INSERT INTO transcript_mentions (transcript_id, ref) VALUES (?, ?)",
          )
          .bind(`trn_${n}`, id),
      ]);
    const fetched = await ok("fetch", { id });
    expect(fetched.metadata?.transcripts).toEqual([
      {
        id: "transcript:trn_2",
        title: "Session 2",
        client: "claude-code",
        last_at: 300,
      },
      {
        id: "transcript:trn_1",
        title: "Session 1",
        client: "claude-code",
        last_at: 100,
      },
    ]);
  });

  it("search finds a doc with type doc, with its revision and open threads", async () => {
    const id = await newDoc();
    await ok("comment_doc", {
      id,
      quote: "warm before noon",
      body: "Measured by whom?",
    });
    const found = await ok("search", {
      query: "cache plan midnight",
      type: "doc",
    });
    const results = found.results as {
      id: string;
      type: string;
      metadata: unknown;
    }[];
    expect(results[0]).toMatchObject({
      id,
      type: "doc",
      metadata: { revision: 1, open_threads: 1 },
    });
    // An open thread's comment is searchable too.
    const byComment = await ok("search", {
      query: "measured by whom",
      type: "doc",
    });
    expect((byComment.results as { id: string }[])[0]?.id).toBe(id);
  });

  it("get_brief lists docs with open threads, agent-waiting first, with one hook line each", async () => {
    const agentWaits = await newDoc();
    const ownerWaits = await ok("save_doc", {
      title: "Other",
      body: "Some text here.",
    });
    await ok("comment_doc", { id: ownerWaits.id, body: "For the owner" });
    await commentDoc(
      db,
      agentWaits.slice("doc:".length),
      { body: "For an agent" },
      "owner",
      { userId: "local", agent: "console", client: "console", session: null },
    );
    const brief = getBriefOutput.parse(await ok("get_brief", {}));
    expect(brief.docs?.items).toMatchObject([
      {
        id: agentWaits,
        title: "Cache plan",
        waiting_on_agent: 1,
        waiting_on_owner: 0,
      },
      {
        id: ownerWaits.id,
        title: "Other",
        waiting_on_agent: 0,
        waiting_on_owner: 1,
      },
    ]);
    const scoped = getBriefOutput.parse(
      await ok("get_brief", { project: "valise" }),
    );
    expect(scoped.docs?.items.map((row) => row.id)).toEqual([agentWaits]);
  });

  it("keeps every table to its tenant", async () => {
    const other = {
      userId: "someone-else",
      agent: "test",
      client: "test",
      session: null,
    };
    const { doc } = await createDoc(
      db,
      { title: "Theirs", body: "Their text." },
      "agent",
      other,
    );
    await commentDoc(db, doc.docId, { body: "Their thread" }, "agent", other);
    expect(await readDoc(db, "local", doc.docId)).toBeNull();
    expect(
      await tool("fetch", { id: `doc:${doc.docId}` }).then((r) => r.isError),
    ).toBe(true);
    expect(
      await refused("comment_doc", { id: `doc:${doc.docId}`, body: "Mine?" }),
    ).toBe(`No doc exists for doc:${doc.docId}.`);
    const brief = getBriefOutput.parse(await ok("get_brief", {}));
    expect(brief.docs?.items ?? []).toEqual([]);
    const search = await ok("search", { query: "their text", type: "doc" });
    expect(search.results).toEqual([]);
  });
});

describe("races the reads cannot see", () => {
  const agent = {
    userId: "local",
    agent: "test",
    client: "test",
    session: null,
  };

  /** A D1 whose next batch runs just after the doc is archived. */
  function archivingFirst(docId: string): D1Database {
    return new Proxy(db, {
      get(target, key) {
        if (key === "batch")
          return async (statements: D1PreparedStatement[]) => {
            await target
              .prepare("UPDATE docs SET archived_at = 1 WHERE doc_id = ?")
              .bind(docId)
              .run();
            return target.batch(statements);
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }

  it("refuses a body save and writes nothing when an archive lands first", async () => {
    const id = await newDoc();
    const docId = id.slice("doc:".length);
    await expect(
      updateDoc(
        archivingFirst(docId),
        docId,
        { expectedRevision: 1, body: "Rewritten", title: "Renamed" },
        "agent",
        agent,
      ),
    ).rejects.toMatchObject({
      message: `${id} is archived. Restore it with save_doc archived: false first.`,
      reason: "archived",
    });
    const doc = await readDoc(db, "local", docId);
    expect(doc).toMatchObject({ revision: 1, body: BODY, title: "Cache plan" });
    expect(await count("SELECT COUNT(*) AS n FROM doc_revisions")).toBe(1);
  });

  it("refuses a new thread or a reply and writes nothing when an archive lands first", async () => {
    const id = await newDoc();
    const docId = id.slice("doc:".length);
    const thread = await ok("comment_doc", { id, body: "Before" });
    await expect(
      commentDoc(archivingFirst(docId), docId, { body: "New" }, "agent", agent),
    ).rejects.toThrow(/is archived/);
    await db.prepare("UPDATE docs SET archived_at = NULL").run();
    await expect(
      commentDoc(
        archivingFirst(docId),
        docId,
        { thread: thread.id as string, body: "Reply" },
        "agent",
        agent,
      ),
    ).rejects.toThrow(/is archived/);
    expect(await count("SELECT COUNT(*) AS n FROM doc_threads")).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM doc_comments")).toBe(1);
  });

  it("refuses a body change sent together with a restore", async () => {
    const id = await newDoc();
    await ok("save_doc", { id, archived: true });
    expect(
      await refused("save_doc", {
        id,
        archived: false,
        expected_revision: 1,
        body: "New text",
      }),
    ).toBe(
      `${id} is archived. Restore it with save_doc archived: false first.`,
    );
    expect((await ok("fetch", { id })).metadata).toHaveProperty("archived_at");
  });
});

describe("threads on repeated words", () => {
  it("opens one thread per passage when the same phrase and comment sit in two places", async () => {
    const id = await newDoc(
      "The cache is cold here in the morning.\n\nLater the cache is cold here at night.",
    );
    const first = await ok("comment_doc", {
      id,
      quote: "the cache is cold here",
      suffix: " at night",
      body: "Measured?",
    });
    const second = await ok("comment_doc", {
      id,
      quote: "The cache is cold here",
      suffix: " in the morning",
      body: "Measured?",
    });
    expect(second.id).not.toBe(first.id);
    expect(await count("SELECT COUNT(*) AS n FROM doc_threads")).toBe(2);
  });

  it("shows a revision view only the resolved threads taken from that revision or earlier", async () => {
    const id = await newDoc();
    const old = await ok("comment_doc", { id, body: "From revision 1" });
    await ok("comment_doc", { id, thread: old.id, resolve: true });
    await ok("save_doc", { id, expected_revision: 1, body: `${BODY}\nMore.` });
    const later = await ok("comment_doc", { id, body: "From revision 2" });
    await ok("comment_doc", { id, thread: later.id, resolve: true });
    const view = await ok("fetch", { id: `${id}#r-1`, full: true });
    expect(view.metadata).toMatchObject({ resolved_threads: 1 });
    expect(
      (view.metadata?.resolved as { id: string }[]).map((t) => t.id),
    ).toEqual([old.id]);
  });
});

describe("patches keep the edges of a doc", () => {
  it("leaves a leading indented code block indented", async () => {
    const id = await newDoc("    const x = 1;\n\nSome text");
    await ok("save_doc", {
      id,
      expected_revision: 1,
      patch: [{ old_text: "Some", new_text: "Other" }],
    });
    expect((await ok("fetch", { id })).text).toContain(
      "    const x = 1;\n\nOther text",
    );
  });
});

describe("console links", () => {
  it("names the doc's console page in save_doc and fetch", async () => {
    const saved = await ok("save_doc", { title: "Linked", body: "Some text" });
    const docId = (saved.id as string).slice("doc:".length);
    expect(saved.url).toMatch(new RegExp(`/docs/${docId}$`));
    expect((await ok("fetch", { id: saved.id })).url).toMatch(
      new RegExp(`/docs/${docId}$`),
    );
  });
});
