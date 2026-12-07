import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { McpScope } from "~/auth/scopes";
import { mintBearerToken } from "~/concepts/tokens";

/**
 * ADR-0028: the JSON API the Mac app's board window reads and writes, under
 * `/mcp/app/`, through the Worker's own OAuth provider with console-minted
 * bearer tokens standing in for the app's grant.
 */

// Each test draws its own project's board; storage is shared within a file.
let PROJECT = "";
beforeEach(() => {
  PROJECT = `mac-${crypto.randomUUID().slice(0, 8)}`;
});

afterEach(async () => {
  for (const table of [
    "bearer_token_grants",
    "bearer_token_scopes",
    "bearer_tokens",
  ])
    await env.DB.prepare(`DELETE FROM ${table}`).run();
});

async function bearer(
  scopes: McpScope[],
  label = `app-${crypto.randomUUID()}`,
): Promise<string> {
  const minted = await mintBearerToken(
    { DB: env.DB, TOKEN_PEPPER: "local-test-token-pepper" },
    { userId: "local", label, scopes },
  );
  return minted.token;
}

async function call(
  path: string,
  token: string | null,
  init: { method?: string; body?: unknown } = {},
) {
  const response = await SELF.fetch(
    new Request(`http://localhost${path}`, {
      method: init.method ?? "GET",
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        host: "localhost",
        "content-type": "application/json",
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }),
  );
  // A refused bearer is answered by the provider, not by the route.
  const text = await response.text();
  return {
    status: response.status,
    body: (text.startsWith("{") ? JSON.parse(text) : {}) as Record<string, any>,
  };
}

type Card = {
  id: string;
  title: string;
  state: string;
  tags: string[];
  column: number;
  rank: number;
  tasks: { done: number; total: number };
};

async function board(token: string) {
  const read = await call(`/mcp/app/board?project=${PROJECT}`, token);
  expect(read.status, JSON.stringify(read.body)).toBe(200);
  const columns = read.body.columns as { name: string; tag: string | null }[];
  const cards = read.body.cards as Card[];
  const inColumn = (name: string) => {
    const index = columns.findIndex((column) => column.name === name);
    return cards
      .filter((card) => card.column === index)
      .map((card) => card.title);
  };
  return { body: read.body, columns, cards, inColumn };
}

describe("first-party app API", () => {
  it("refuses a missing bearer, a missing scope, and a wrong method", async () => {
    expect((await call("/mcp/app/board", null)).status).toBe(401);

    const searchOnly = await bearer(["search:read"]);
    const noRead = await call("/mcp/app/board", searchOnly);
    expect(noRead.status).toBe(403);
    expect(noRead.body).toMatchObject({
      error: "insufficient_scope",
      scope: "todos:read",
    });

    const reader = await bearer(["todos:read"]);
    expect((await call("/mcp/app/board", reader)).status).toBe(200);
    const write = await call("/mcp/app/todos", reader, {
      method: "POST",
      body: { title: "Not allowed" },
    });
    expect(write.status).toBe(403);
    expect(write.body.scope).toBe("todos:write");

    const wrongVerb = await call("/mcp/app/board/move", reader);
    expect(wrongVerb.status).toBe(405);
    expect((await call("/mcp/app/nowhere", reader)).status).toBe(404);
  });

  it("files a to-do into a column and draws it there with its sub-task progress", async () => {
    const token = await bearer(["todos:read", "todos:write"]);
    const filed = await call("/mcp/app/todos", token, {
      method: "POST",
      body: {
        title: "Write the window",
        project: PROJECT,
        column: "column:today",
      },
    });
    expect(filed.status, JSON.stringify(filed.body)).toBe(201);
    expect(filed.body.id).toMatch(/^todo:/);
    await call("/mcp/app/todos", token, {
      method: "POST",
      body: { title: "Backlog item", project: PROJECT },
    });

    const drawn = await board(token);
    expect(drawn.inColumn("Today")).toEqual(["Write the window"]);
    expect(drawn.inColumn("Backlog")).toEqual(["Backlog item"]);
    expect(drawn.body.projects).toEqual(
      expect.arrayContaining([expect.objectContaining({ project: PROJECT })]),
    );
    const card = drawn.cards.find((c) => c.title === "Write the window");
    expect(card?.tasks).toEqual({ done: 0, total: 0 });

    const empty = await call("/mcp/app/todos", token, {
      method: "POST",
      body: { title: "  " },
    });
    expect(empty.status).toBe(400);
    expect(empty.body.message).toEqual(expect.any(String));
  });

  it("moves a card between columns with one tag edit and a rank, and through Done by the coordinator", async () => {
    const token = await bearer(["todos:read", "todos:write"]);
    const titles = ["First", "Second", "Third"];
    const ids: string[] = [];
    for (const title of titles) {
      const filed = await call("/mcp/app/todos", token, {
        method: "POST",
        body: { title, project: PROJECT, column: "column:week" },
      });
      ids.push(filed.body.id);
    }

    // Third to the top of Today, then First below it (`before` is the card
    // above, as shown).
    const toToday = await call("/mcp/app/board/move", token, {
      method: "POST",
      body: {
        id: ids[2],
        column: "column:today",
        position: "top",
        project: PROJECT,
      },
    });
    expect(toToday.status, JSON.stringify(toToday.body)).toBe(200);
    const below = await call("/mcp/app/board/move", token, {
      method: "POST",
      body: {
        id: ids[0],
        column: "column:today",
        position: "between",
        before: ids[2],
        order: [ids[2], ids[0]],
        project: PROJECT,
      },
    });
    expect(below.status, JSON.stringify(below.body)).toBe(200);

    let drawn = await board(token);
    expect(drawn.inColumn("Today")).toEqual(["Third", "First"]);
    expect(drawn.inColumn("This week")).toEqual(["Second"]);
    const third = drawn.cards.find((c) => c.title === "Third");
    expect(third?.tags).toContain("column:today");
    expect(third?.tags).not.toContain("column:week");

    // Done completes through the coordinator; Backlog reopens it.
    const done = await call("/mcp/app/board/move", token, {
      method: "POST",
      body: { id: ids[1], column: "done", project: PROJECT },
    });
    expect(done.status).toBe(200);
    drawn = await board(token);
    expect(drawn.inColumn("Done")).toEqual(["Second"]);
    expect(drawn.cards.find((c) => c.title === "Second")?.state).toBe("done");

    const reopened = await call("/mcp/app/board/move", token, {
      method: "POST",
      body: { id: ids[1], column: "", project: PROJECT },
    });
    expect(reopened.status).toBe(200);
    drawn = await board(token);
    expect(drawn.inColumn("Backlog")).toContain("Second");
    expect(drawn.cards.find((c) => c.title === "Second")?.state).toBe(
      "pending",
    );

    const gone = await call("/mcp/app/board/move", token, {
      method: "POST",
      body: {
        id: "todo:tdo_missing",
        column: "column:today",
        project: PROJECT,
      },
    });
    expect(gone.status).toBe(404);
    expect(gone.body.message).toContain("deleted");
    const noColumn = await call("/mcp/app/board/move", token, {
      method: "POST",
      body: { id: ids[0], column: "column:nowhere", project: PROJECT },
    });
    expect(noColumn.status).toBe(409);
    expect(noColumn.body.message).toContain("Reload");
  });

  it("opens one to-do for the inspector and completes and reopens it", async () => {
    const token = await bearer(["todos:read", "todos:write"]);
    const filed = await call("/mcp/app/todos", token, {
      method: "POST",
      body: { title: "Inspect me", project: PROJECT },
    });
    const id = filed.body.id as string;

    const opened = await call(
      `/mcp/app/todos/${encodeURIComponent(id)}`,
      token,
    );
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    expect(opened.body).toMatchObject({
      id,
      title: "Inspect me",
      files: [],
      updates: [],
      relations: expect.any(Object),
    });

    const completed = await call(`/mcp/app/todos/${id}/state`, token, {
      method: "POST",
      body: { state: "done" },
    });
    expect(completed.status, JSON.stringify(completed.body)).toBe(200);
    const after = await call(`/mcp/app/todos/${id}`, token);
    expect(after.body.state).toBe("done");
    expect(after.body.updates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          body: expect.stringContaining("Mac app"),
          byline: expect.any(String),
        }),
      ]),
    );

    const reopened = await call(`/mcp/app/todos/${id}/state`, token, {
      method: "POST",
      body: { state: "pending" },
    });
    expect(reopened.status).toBe(200);
    expect((await call(`/mcp/app/todos/${id}`, token)).body.state).toBe(
      "pending",
    );

    const bad = await call(`/mcp/app/todos/${id}/state`, token, {
      method: "POST",
      body: { state: "failed" },
    });
    expect(bad.status).toBe(400);
    expect((await call("/mcp/app/todos/tdo_missing", token)).status).toBe(404);
  });

  it("titles the to-dos a body and its pointers name, and leaves an unknown id untitled", async () => {
    const token = await bearer(["todos:read", "todos:write"]);
    const named = await call("/mcp/app/todos", token, {
      method: "POST",
      body: { title: "Named elsewhere", project: PROJECT },
    });
    const pointed = await call("/mcp/app/todos", token, {
      method: "POST",
      body: { title: "Pointed at", project: PROJECT },
    });
    const naming = await call("/mcp/app/todos", token, {
      method: "POST",
      body: { title: "Names another", project: PROJECT },
    });
    const namedId = `todo:${String(named.body.id).replace(/^todo:/, "")}`;
    const pointedId = `todo:${String(pointed.body.id).replace(/^todo:/, "")}`;
    const unknown = "todo:tdo_00000000-0000-4000-8000-000000000000";
    // The app files titles only; a body arrives from agents and the console.
    await env.DB.prepare(
      "UPDATE todos SET body = ?1, refs_json = ?2 WHERE todo_id = ?3",
    )
      .bind(
        `Follows ${namedId}.\n\n\`${unknown}\` is gone.`,
        JSON.stringify([{ kind: "todo", value: pointedId }]),
        String(naming.body.id).replace(/^todo:/, ""),
      )
      .run();

    const opened = await call(
      `/mcp/app/todos/${encodeURIComponent(naming.body.id)}`,
      token,
    );
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    expect(opened.body.mentions).toEqual({
      [namedId]: { title: "Named elsewhere", state: "pending" },
      [pointedId]: { title: "Pointed at", state: "pending" },
    });
    expect(opened.body.openedBy).toEqual(expect.any(String));
    expect(opened.body.holder).toBeNull();
  });

  it("edits one field per call and answers with the to-do", async () => {
    const token = await bearer(["todos:read", "todos:write"]);
    const filed = await call("/mcp/app/todos", token, {
      method: "POST",
      body: { title: "Edit me", project: PROJECT },
    });
    const id = filed.body.id as string;
    const edit = (body: Record<string, unknown>) =>
      call(`/mcp/app/todos/${encodeURIComponent(id)}/edit`, token, {
        method: "POST",
        body,
      });

    // The title takes the composer's grammar: `#tag` joins the tags.
    const titled = await edit({ field: "title", value: "Edited #mac" });
    expect(titled.status, JSON.stringify(titled.body)).toBe(200);
    expect(titled.body).toMatchObject({ title: "Edited", tags: ["mac"] });

    const bodied = await edit({ field: "body", value: "- [ ] one\n- [x] two" });
    expect(bodied.body.taskItems).toEqual([
      { line: 1, checked: false },
      { line: 2, checked: true },
    ]);

    const moved = await edit({ field: "project", value: `${PROJECT}-b` });
    expect(moved.body.project).toBe(`${PROJECT}-b`);

    const pointed = await edit({
      field: "refs",
      refs: [{ kind: "repo", value: "getvalise/valise" }],
    });
    expect(pointed.body.refs).toEqual([
      { kind: "repo", value: "getvalise/valise" },
    ]);

    const bad = await edit({ field: "state", value: "done" });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("invalid_request");
    expect(
      (
        await call("/mcp/app/todos/tdo_missing/edit", token, {
          method: "POST",
          body: { field: "title", value: "Nothing" },
        })
      ).status,
    ).toBe(404);
  });

  it("adds and removes tags without replacing the set", async () => {
    const token = await bearer(["todos:read", "todos:write"]);
    const filed = await call("/mcp/app/todos", token, {
      method: "POST",
      body: { title: "Tag me #kept", project: PROJECT },
    });
    const path = `/mcp/app/todos/${encodeURIComponent(filed.body.id)}/tags`;
    const added = await call(path, token, {
      method: "POST",
      body: { add: ["one", "two"] },
    });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(added.body.tags).toEqual(["kept", "one", "two"]);
    // A removal sent by a pane that never saw "two" leaves it in place.
    const removed = await call(path, token, {
      method: "POST",
      body: { remove: ["one"] },
    });
    expect(removed.body.tags).toEqual(["kept", "two"]);
    const both = await call(path, token, {
      method: "POST",
      body: { add: ["x"], remove: ["x"] },
    });
    expect(both.status).toBe(400);
    const notList = await call(path, token, {
      method: "POST",
      body: { add: "one" },
    });
    expect(notList.status).toBe(400);
  });

  it("blocks with a reason, cancels and reopens through the coordinator", async () => {
    const token = await bearer(["todos:read", "todos:write"]);
    const filed = await call("/mcp/app/todos", token, {
      method: "POST",
      body: { title: "State me", project: PROJECT },
    });
    const path = `/mcp/app/todos/${encodeURIComponent(filed.body.id)}/state`;
    const blocked = await call(path, token, {
      method: "POST",
      body: { state: "blocked", note: "Waiting on the owner" },
    });
    expect(blocked.status, JSON.stringify(blocked.body)).toBe(200);
    expect(blocked.body).toMatchObject({
      state: "blocked",
      blockedOn: "Waiting on the owner",
    });
    const canceled = await call(path, token, {
      method: "POST",
      body: { state: "canceled" },
    });
    expect(canceled.body.state).toBe("canceled");
    const reopened = await call(path, token, {
      method: "POST",
      body: { state: "pending" },
    });
    expect(reopened.body.state).toBe("pending");
    expect(
      (await call(path, token, { method: "POST", body: { state: "failed" } }))
        .status,
    ).toBe(400);
  });

  it("comments and ticks a sub-task by its source line", async () => {
    const token = await bearer(["todos:read", "todos:write"]);
    const filed = await call("/mcp/app/todos", token, {
      method: "POST",
      body: { title: "Talk about me", project: PROJECT },
    });
    const id = encodeURIComponent(filed.body.id);
    const commented = await call(`/mcp/app/todos/${id}/comment`, token, {
      method: "POST",
      body: { body: "Looks **right** to me." },
    });
    expect(commented.status, JSON.stringify(commented.body)).toBe(200);
    expect(commented.body.updates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "comment",
          body: "Looks **right** to me.",
        }),
      ]),
    );
    const empty = await call(`/mcp/app/todos/${id}/comment`, token, {
      method: "POST",
      body: { body: "  " },
    });
    expect(empty.status).toBe(400);

    await call(`/mcp/app/todos/${id}/edit`, token, {
      method: "POST",
      body: {
        field: "body",
        value: "Intro\n\n```\n- [ ] not a task\n```\n- [ ] real",
      },
    });
    const ticked = await call(`/mcp/app/todos/${id}/task`, token, {
      method: "POST",
      body: { line: 6, was: false },
    });
    expect(ticked.status, JSON.stringify(ticked.body)).toBe(200);
    expect(ticked.body.taskItems).toEqual([{ line: 6, checked: true }]);
    const stale = await call(`/mcp/app/todos/${id}/task`, token, {
      method: "POST",
      body: { line: 6, was: false },
    });
    expect(stale.status).toBe(409);
  });

  it("offers the to-dos' own tags and projects, and refuses writes without todos:write", async () => {
    const token = await bearer(["todos:read", "todos:write"]);
    await call("/mcp/app/todos", token, {
      method: "POST",
      body: { title: "Vocabulary #vocab-word", project: PROJECT },
    });
    const vocabulary = await call("/mcp/app/vocabulary", token);
    expect(vocabulary.status).toBe(200);
    expect(vocabulary.body.tags).toContain("vocab-word");
    expect(vocabulary.body.projects).toContain(PROJECT);

    const reader = await bearer(["todos:read"]);
    for (const action of ["edit", "tags", "comment", "task", "state"])
      expect(
        (
          await call(`/mcp/app/todos/tdo_any/${action}`, reader, {
            method: "POST",
            body: {},
          })
        ).status,
      ).toBe(403);
    expect((await call("/mcp/app/todos/tdo_any/nonsense", token)).status).toBe(
      404,
    );
  });

  it("records each call in mcp_calls as app/<route>", async () => {
    // Scoped to this token's label: another file's late call row can land here.
    const label = `app-${crypto.randomUUID()}`;
    const token = await bearer(["todos:read"], label);
    await call(`/mcp/app/board?project=${PROJECT}`, token);
    await call("/mcp/app/todos", token, {
      method: "POST",
      body: { title: "Refused" },
    });
    await expect
      .poll(async () =>
        env.DB.prepare(
          "SELECT method, required_scope AS scope FROM mcp_calls WHERE principal = ? ORDER BY at, method",
        )
          .bind(label)
          .all(),
      )
      .toMatchObject({
        results: expect.arrayContaining([
          { method: "app/board", scope: "todos:read" },
          { method: "app/todos", scope: "todos:write" },
        ]),
      });
  });
});
