import { env, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { readProjectBrief } from "~/concepts/startup-brief";
import { queryTodos } from "~/concepts/todo-query";
import { readTodoRelations } from "~/concepts/todo-relations";
import {
  completeTodo,
  createTodo,
  getTodo,
  listReady,
  listTodos,
  overrideTodoState,
} from "~/concepts/todos";
import type { TodoCoordinator } from "~/do/todo-coordinator";
import { callMcp } from "./fixture-worker";

// Failed and canceled end a to-do without satisfying a prerequisite.
// ADR-0018, amendment of 2026-11-29.

const stubs: DurableObjectStub<TodoCoordinator>[] = [];
afterEach(async () => {
  for (const stub of stubs) await stub.resetForDevelopment();
  stubs.length = 0;
  for (const table of [
    "todo_relations",
    "todo_relation_fences",
    "search_docs",
    "todo_comments",
    "todo_updates",
    "todos",
  ])
    await env.DB.prepare(`DELETE FROM ${table}`).run();
});

async function fixture(userId = `usr_${crypto.randomUUID()}`) {
  const provenance = { userId, agent: "agent", client: "test", session: null };
  const stub = env.TODO_COORDINATOR.getByName(`todos:${userId}`);
  stubs.push(stub);
  const make = async (title: string, depends_on?: string[]) =>
    (
      await createTodo(
        env,
        { title, project: "outcomes", depends_on },
        provenance,
      )
    ).id.slice(5);
  const flush = () => runDurableObjectAlarm(stub);
  return { userId, provenance, stub, make, flush };
}

async function kinds(id: string) {
  const { results } = await env.DB.prepare(
    "SELECT kind, body FROM todo_updates WHERE todo_id = ? ORDER BY created_at, rowid",
  )
    .bind(id)
    .all<{ kind: string; body: string }>();
  return results;
}

describe("failed and canceled to-dos", () => {
  it("lets the holder fail its claim, keeps dependents waiting and names the prerequisite", async () => {
    const { userId, stub, make, flush } = await fixture();
    const prerequisite = await make("migrate the shard");
    const dependent = await make("cut over", [`todo:${prerequisite}`]);
    const claimed = await stub.claim(prerequisite, "agent", 600);
    if (!claimed.ok) throw new Error(claimed.reason);
    expect(
      await stub.complete(
        prerequisite,
        "agent",
        claimed.token,
        "the shard refused the copy",
        null,
        null,
        "failed",
      ),
    ).toMatchObject({ ok: true, expiresAt: null });
    await flush();

    const failed = await getTodo(env.DB, userId, prerequisite);
    expect(failed).toMatchObject({ state: "failed", leaseHolder: null });
    expect(failed?.completedAt).toEqual(expect.any(Number));
    expect(await kinds(prerequisite)).toEqual([
      { kind: "claim", body: "" },
      { kind: "failed", body: "the shard refused the copy" },
    ]);

    // Readiness: neither the failed one nor its dependent is ready.
    const ready = (await listReady(env.DB, userId)).map((todo) => todo.id);
    expect(ready).not.toContain(`todo:${prerequisite}`);
    expect(ready).not.toContain(`todo:${dependent}`);
    expect(await stub.claim(dependent, "agent", 600)).toMatchObject({
      ok: false,
      reason: `prerequisite todo:${prerequisite} failed; retry it by claiming it, or remove the dependency`,
    });

    // include_blocked says which prerequisite failed, without storing it.
    const inspected = await listReady(
      env.DB,
      userId,
      undefined,
      undefined,
      true,
    );
    expect(
      inspected.find((todo) => todo.id === `todo:${dependent}`)?.blockedOn,
    ).toBe(
      `prerequisite todo:${prerequisite} failed; retry it by claiming it, or remove the dependency`,
    );
    expect((await getTodo(env.DB, userId, dependent))?.blockedOn).toBeNull();
    expect(
      (await readTodoRelations(env.DB, userId, dependent)).depends_on,
    ).toEqual([expect.objectContaining({ state: "failed" })]);

    // The brief's blocked sample holds failed work too.
    const brief = await readProjectBrief(env.DB, userId, {
      project: "outcomes",
    });
    expect(brief.blocked.items.map((todo) => todo.id)).toEqual(
      expect.arrayContaining([`todo:${prerequisite}`, `todo:${dependent}`]),
    );

    // Exact enumeration by the new state.
    const page = await queryTodos(env.DB, userId, { state: "failed" });
    expect(page.todos.map((todo) => todo.id)).toEqual([`todo:${prerequisite}`]);
  });

  it("retries a failed to-do by claiming it, and only done frees its dependent", async () => {
    const { userId, stub, make, flush } = await fixture();
    const prerequisite = await make("flaky step");
    const dependent = await make("after it", [`todo:${prerequisite}`]);
    const first = await stub.claim(prerequisite, "agent", 600);
    if (!first.ok) throw new Error(first.reason);
    await stub.complete(
      prerequisite,
      "agent",
      first.token,
      "timed out",
      null,
      null,
      "failed",
    );
    const retry = await stub.claim(prerequisite, "agent", 600);
    expect(retry).toMatchObject({ ok: true, token: first.token + 1 });
    if (!retry.ok) throw new Error(retry.reason);
    // The claim writes its state with the fence, so D1 shows no closed
    // to-do with a holder even before the mirror runs.
    expect(await getTodo(env.DB, userId, prerequisite)).toMatchObject({
      state: "claimed",
      completedAt: null,
    });
    expect((await kinds(prerequisite)).at(-1)).toEqual({
      kind: "claim",
      body: "retried a failed to-do",
    });
    await stub.complete(prerequisite, "agent", retry.token, "passed");
    await flush();
    expect(await stub.claim(dependent, "agent", 600)).toMatchObject({
      ok: true,
    });
    expect(
      (await listReady(env.DB, userId)).map((todo) => todo.id),
    ).not.toContain(`todo:${prerequisite}`);
  });

  it("cancels without a claim, refuses failing without one, and reopens from the console", async () => {
    const { userId, provenance, stub, make, flush } = await fixture();
    const id = await make("superseded idea");
    expect(
      await completeTodo(
        env,
        `todo:${id}`,
        undefined,
        "the other approach won",
        provenance,
        "failed",
      ),
    ).toMatchObject({
      ok: false,
      reason:
        "failed takes the holder's fencing token; claim it first, or close it as canceled",
    });
    expect(
      await completeTodo(
        env,
        `todo:${id}`,
        undefined,
        "the other approach won",
        provenance,
        "canceled",
      ),
    ).toMatchObject({ ok: true });
    expect(await getTodo(env.DB, userId, id)).toMatchObject({
      state: "canceled",
    });
    expect(
      await completeTodo(
        env,
        `todo:${id}`,
        undefined,
        "again",
        provenance,
        "canceled",
      ),
    ).toMatchObject({ ok: false, reason: "todo is canceled" });

    // The console's list hides canceled rows with done ones.
    expect(
      (await listTodos(env.DB, userId)).map((todo) => todo.id),
    ).not.toContain(`todo:${id}`);
    expect(
      (await listTodos(env.DB, userId, { showDone: true })).map(
        (todo) => todo.id,
      ),
    ).toContain(`todo:${id}`);

    expect(
      await overrideTodoState(
        env,
        `todo:${id}`,
        "pending",
        "reopened a canceled to-do from the console",
        provenance,
      ),
    ).toMatchObject({ ok: true });
    await flush();
    expect(await getTodo(env.DB, userId, id)).toMatchObject({
      state: "pending",
      completedAt: null,
    });
    expect((await listReady(env.DB, userId)).map((todo) => todo.id)).toContain(
      `todo:${id}`,
    );
    expect(await stub.claim(id, "agent", 600)).toMatchObject({ ok: true });
  });

  it("refuses a canceled to-do as a new prerequisite", async () => {
    const { userId, provenance, make } = await fixture();
    const canceled = await make("dropped");
    const other = await make("other");
    await overrideTodoState(
      env,
      `todo:${canceled}`,
      "canceled",
      "dropped",
      provenance,
    );
    const refusal = `todo:${canceled} is canceled and cannot become a prerequisite; reopen it first or depend on the work that replaced it`;
    await expect(
      make("depends on dropped", [`todo:${canceled}`]),
    ).rejects.toThrow(refusal);
    expect(
      await env.TODO_COORDINATOR.getByName(`todos:${userId}`).editRelations(
        other,
        { addDependsOn: [canceled] },
      ),
    ).toMatchObject({ ok: false, reason: refusal });
    // A canceled to-do may still be a parent: parents organize, not gate.
    expect(
      await env.TODO_COORDINATOR.getByName(`todos:${userId}`).editRelations(
        other,
        { parent: canceled },
      ),
    ).toMatchObject({ ok: true });
  });

  it("keeps a dependent waiting when its done prerequisite is canceled, and guards live dependent claims", async () => {
    const { userId, provenance, stub, make } = await fixture();
    const prerequisite = await make("first");
    const dependent = await make("second", [`todo:${prerequisite}`]);
    const claimed = await stub.claim(prerequisite, "agent", 600);
    if (!claimed.ok) throw new Error(claimed.reason);
    await stub.complete(prerequisite, "agent", claimed.token, "done");
    const held = await stub.claim(dependent, "agent", 600);
    expect(held).toMatchObject({ ok: true });
    // Leaving done under a live dependent claim is refused, as a reopen is.
    expect(
      await overrideTodoState(
        env,
        `todo:${prerequisite}`,
        "canceled",
        "not needed after all",
        provenance,
      ),
    ).toMatchObject({
      ok: false,
      reason:
        "release or complete active dependent claims before reopening this prerequisite",
    });
    if (!held.ok) throw new Error(held.reason);
    await stub.release(dependent, "agent", held.token);
    expect(
      await overrideTodoState(
        env,
        `todo:${prerequisite}`,
        "canceled",
        "not needed after all",
        provenance,
      ),
    ).toMatchObject({ ok: true });
    expect(await stub.claim(dependent, "agent", 600)).toMatchObject({
      ok: false,
      reason: `prerequisite todo:${prerequisite} was canceled; remove the dependency or point it at the work that replaced it`,
    });
    expect((await kinds(prerequisite)).at(-1)).toEqual({
      kind: "canceled",
      body: "not needed after all",
    });
    await stub.editRelations(dependent, { removeDependsOn: [prerequisite] });
    expect(await stub.claim(dependent, "agent", 600)).toMatchObject({
      ok: true,
    });
    expect((await getTodo(env.DB, userId, prerequisite))?.state).toBe(
      "canceled",
    );
  });

  it("lets the console cancel a claimed to-do and fences the holder out", async () => {
    const { provenance, stub, make } = await fixture();
    const id = await make("held work");
    const claimed = await stub.claim(id, "agent", 600);
    if (!claimed.ok) throw new Error(claimed.reason);
    expect(
      await overrideTodoState(
        env,
        `todo:${id}`,
        "canceled",
        "canceled from the console",
        provenance,
      ),
    ).toMatchObject({ ok: true, token: claimed.token + 1 });
    expect(
      await stub.complete(id, "agent", claimed.token, "finished anyway"),
    ).toMatchObject({ ok: false, reason: "stale fencing token" });
  });
});

describe("complete_todo outcome over MCP", () => {
  it("records the outcome and lists by the new states", async () => {
    stubs.push(env.TODO_COORDINATOR.getByName("todos:local"));
    const call = async (name: string, args: Record<string, unknown>) =>
      (await callMcp("tools/call", { name, arguments: args })).value.result;
    const id = (
      await call("create_todo", { title: "try it", project: "outcomes" })
    ).structuredContent?.id as string;
    const claimed = await call("claim_todo", { id, ttl_seconds: 600 });
    const token = claimed.structuredContent?.token as number;
    const failed = await call("complete_todo", {
      id,
      token,
      summary: "could not reproduce the bug",
      outcome: "failed",
    });
    expect(failed.isError).not.toBe(true);
    expect(failed.structuredContent).toMatchObject({ id, expires_at: null });
    await runDurableObjectAlarm(env.TODO_COORDINATOR.getByName("todos:local"));
    const listed = await call("list_todos", {
      project: "outcomes",
      state: "failed",
    });
    expect(listed.isError).not.toBe(true);
    expect(listed.structuredContent?.todos).toEqual([
      expect.objectContaining({
        id,
        state: "failed",
        last_update_kind: "failed",
      }),
    ]);
    const other = (
      await call("create_todo", { title: "drop it", project: "outcomes" })
    ).structuredContent?.id as string;
    const refused = await call("complete_todo", {
      id: other,
      summary: "never tried",
      outcome: "failed",
    });
    expect(refused.isError).toBe(true);
    const canceled = await call("complete_todo", {
      id: other,
      summary: "superseded by the other to-do",
      outcome: "canceled",
    });
    expect(canceled.isError).not.toBe(true);
    const done = await call("complete_todo", {
      id: (await call("create_todo", { title: "plain", project: "outcomes" }))
        .structuredContent?.id as string,
      summary: "finished elsewhere",
    });
    expect(done.isError).not.toBe(true);
  });
});
