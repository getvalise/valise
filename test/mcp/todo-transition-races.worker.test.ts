import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTodo } from "~/concepts/todos";
import { TodoCoordinator } from "~/do/todo-coordinator";

const stubs: DurableObjectStub<TodoCoordinator>[] = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const stub of stubs) await stub.resetForDevelopment();
  stubs.length = 0;
  for (const table of [
    "search_docs",
    "todo_relations",
    "todo_updates",
    "todos",
  ]) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
});

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Run real D1, then hold exactly one successful response at its await boundary. */
function delayedDatabase(db: D1Database, read = false, failResponse = false) {
  const committed = deferred();
  const resume = deferred();
  let armed = true;
  async function delayed<T>(result: Promise<T>): Promise<T> {
    const value = await result;
    if (armed) {
      armed = false;
      committed.resolve();
      await resume.promise;
      if (failResponse) throw new Error("D1 response lost");
    }
    return value;
  }
  function statement(stmt: D1PreparedStatement): D1PreparedStatement {
    return new Proxy(stmt, {
      get(target, key) {
        if (key === "bind")
          return (...args: unknown[]) => statement(target.bind(...args));
        if (key === "run" && !read) return () => delayed(target.run());
        if (key === "first" && read)
          return (...args: Parameters<D1PreparedStatement["first"]>) =>
            delayed(target.first(...args));
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }
  return {
    committed: committed.promise,
    resume: resume.resolve,
    db: new Proxy(db, {
      get(target, key) {
        if (key === "prepare")
          return (sql: string) => statement(target.prepare(sql));
        if (key === "batch" && !read)
          return (statements: D1PreparedStatement[]) =>
            delayed(target.batch(statements));
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  };
}

async function fixture() {
  const userId = `usr_${crypto.randomUUID()}`;
  const stub = env.TODO_COORDINATOR.getByName(`todos:${userId}`);
  stubs.push(stub);
  const ids = await Promise.all(
    ["delayed", "independent"].map(async (title) => {
      const todo = await createTodo(
        env,
        { title, project: "races" },
        {
          userId,
          agent: "agent",
          client: "test",
          session: null,
        },
      );
      return todo.id.slice("todo:".length);
    }),
  );
  return { stub, id: ids[0], otherId: ids[1] };
}

const transitions = [
  {
    name: "complete",
    run: (c: TodoCoordinator, id: string) =>
      c.complete(id, "agent", 1, "first"),
    next: "pending" as const,
  },
  {
    name: "block",
    run: (c: TodoCoordinator, id: string) => c.block(id, "agent", 1, "first"),
    next: "done" as const,
  },
  {
    name: "release",
    run: (c: TodoCoordinator, id: string) => c.release(id, "agent", 1),
    next: "done" as const,
  },
  {
    name: "update",
    run: (c: TodoCoordinator, id: string) =>
      c.update(id, "agent", 1, "first", 600),
    next: "done" as const,
  },
  {
    name: "renew",
    run: (c: TodoCoordinator, id: string) => c.renew(id, "agent", 1, 600),
    next: "done" as const,
  },
  {
    name: "claim",
    run: (c: TodoCoordinator, id: string) => c.claim(id, "agent", 600),
    next: "done" as const,
  },
  {
    name: "override",
    run: (c: TodoCoordinator, id: string) =>
      c.override(id, "console", "blocked", "first"),
    next: "done" as const,
  },
];

describe("same-to-do transitions across delayed D1 responses", () => {
  it("rejects a queued same-token transition after completion commits", async () => {
    const { stub, id } = await fixture();
    await stub.claim(id, "agent", 600);
    await runInDurableObject(stub, async (_instance, state) => {
      const gate = delayedDatabase(env.DB);
      const coordinator = new TodoCoordinator(state, { DB: gate.db });
      const complete = coordinator.complete(id, "agent", 1, "first");
      await gate.committed;
      const block = coordinator.block(id, "agent", 1, "too late");
      gate.resume();
      expect(await complete).toMatchObject({ ok: true });
      expect(await block).toMatchObject({
        ok: false,
        reason: "stale fencing token",
      });
      expect(
        await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM todo_updates WHERE todo_id = ? AND kind = 'blocked'",
        )
          .bind(id)
          .first("n"),
      ).toBe(0);
      await coordinator.alarm();
      expect(
        await env.DB.prepare("SELECT state FROM todos WHERE todo_id = ?")
          .bind(id)
          .first("state"),
      ).toBe("done");
    });
  });

  it("releases the per-to-do queue when a D1 response rejects", async () => {
    const { stub, id } = await fixture();
    await stub.claim(id, "agent", 600);
    await runInDurableObject(stub, async (_instance, state) => {
      const gate = delayedDatabase(env.DB, false, true);
      const coordinator = new TodoCoordinator(state, { DB: gate.db });
      const complete = coordinator
        .complete(id, "agent", 1, "first")
        .catch((error: Error) => error.message);
      await gate.committed;
      const override = coordinator.override(
        id,
        "console",
        "pending",
        "recover",
      );
      gate.resume();
      expect(await complete).toBe("D1 response lost");
      expect(await override).toMatchObject({ ok: true, token: 2 });
      expect(await coordinator.claim(id, "next-agent", 600)).toMatchObject({
        ok: true,
        token: 3,
      });
    });
  });

  it.each(transitions)(
    "serializes $name with an override while another to-do progresses",
    async ({ name, run, next }) => {
      const { stub, id, otherId } = await fixture();
      if (name !== "claim")
        expect(await stub.claim(id, "agent", 600)).toMatchObject({
          ok: true,
          token: 1,
        });

      await runInDurableObject(stub, async (_instance, state) => {
        const gate = delayedDatabase(env.DB, name === "renew");
        const coordinator = new TodoCoordinator(state, { DB: gate.db });
        const first = run(coordinator, id);
        await gate.committed;
        const override = coordinator.override(id, "console", next, "second");
        try {
          // A different to-do in this same tenant must not wait for the response.
          expect(await coordinator.claim(otherId, "other", 600)).toMatchObject({
            ok: true,
            token: 1,
          });
          expect(
            await env.DB.prepare(
              "SELECT COUNT(*) AS n FROM todo_updates WHERE todo_id = ? AND body = 'second'",
            )
              .bind(id)
              .first("n"),
          ).toBe(0);
        } finally {
          gate.resume();
          await Promise.allSettled([first, override]);
        }
        expect(await first).toMatchObject({ ok: true });
        const token = name === "override" ? 3 : 2;
        expect(await override).toMatchObject({ ok: true, token });
        expect(
          state.storage.sql
            .exec(
              "SELECT state, fencing_token FROM coordinator_todos WHERE todo_id = ?",
              id,
            )
            .one(),
        ).toEqual({ state: next, fencing_token: token });
        expect(
          await env.DB.prepare(
            "SELECT state, fencing_token FROM todos WHERE todo_id = ?",
          )
            .bind(id)
            .first(),
        ).toEqual({ state: next, fencing_token: token });
        expect(
          await coordinator.override(
            id,
            "console",
            next === "done" ? "pending" : "done",
            "third",
          ),
        ).toMatchObject({ ok: true, token: token + 1 });
        expect(
          await coordinator.update(id, "agent", 1, "stale", null),
        ).toMatchObject({ ok: false, reason: "stale fencing token" });
      });
    },
  );

  it("serializes an expiry release whose successful D1 response is delayed", async () => {
    const { stub, id, otherId } = await fixture();
    await stub.claim(id, "agent", 600);
    await runInDurableObject(stub, async (instance, state) => {
      if (!(instance instanceof TodoCoordinator))
        throw new Error("expected TodoCoordinator");
      await instance.alarm();
      state.storage.sql.exec(
        "UPDATE coordinator_todos SET lease_expires_at = 0 WHERE todo_id = ?",
        id,
      );
      const gate = delayedDatabase(env.DB);
      const coordinator = new TodoCoordinator(state, { DB: gate.db });
      const expiry = coordinator.alarm();
      await gate.committed;
      const override = coordinator.override(id, "console", "done", "second");
      try {
        expect(await coordinator.claim(otherId, "other", 600)).toMatchObject({
          ok: true,
        });
        expect(
          await env.DB.prepare(
            "SELECT COUNT(*) AS n FROM todo_updates WHERE todo_id = ? AND body = 'second'",
          )
            .bind(id)
            .first("n"),
        ).toBe(0);
      } finally {
        gate.resume();
        await Promise.allSettled([expiry, override]);
      }
      expect(await override).toMatchObject({ ok: true, token: 2 });
      expect(
        state.storage.sql
          .exec(
            "SELECT state, fencing_token FROM coordinator_todos WHERE todo_id = ?",
            id,
          )
          .one(),
      ).toEqual({ state: "done", fencing_token: 2 });
      expect(
        await coordinator.override(id, "console", "pending", "third"),
      ).toMatchObject({ ok: true, token: 3 });
    });
  });

  it("rechecks an expired snapshot after waiting behind a re-claim", async () => {
    const { stub, id, otherId } = await fixture();
    await stub.claim(id, "agent", 600);
    await runInDurableObject(stub, async (instance, state) => {
      if (!(instance instanceof TodoCoordinator))
        throw new Error("expected TodoCoordinator");
      await instance.alarm();
      state.storage.sql.exec(
        "UPDATE coordinator_todos SET lease_expires_at = 0 WHERE todo_id = ?",
        id,
      );
      const gate = delayedDatabase(env.DB);
      const coordinator = new TodoCoordinator(state, { DB: gate.db });
      const claim = coordinator.claim(id, "next-agent", 600);
      await gate.committed;
      const alarm = coordinator.alarm();
      try {
        await coordinator.claim(otherId, "other", 600);
      } finally {
        gate.resume();
        await Promise.allSettled([claim, alarm]);
      }
      expect(await claim).toMatchObject({ ok: true, token: 2 });
      expect(
        state.storage.sql
          .exec(
            "SELECT state, lease_holder, fencing_token FROM coordinator_todos WHERE todo_id = ?",
            id,
          )
          .one(),
      ).toEqual({
        state: "claimed",
        lease_holder: "next-agent",
        fencing_token: 2,
      });
      expect(
        await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM todo_updates WHERE todo_id = ? AND kind = 'release'",
        )
          .bind(id)
          .first("n"),
      ).toBe(0);
      expect(await coordinator.renew(id, "next-agent", 2, 600)).toMatchObject({
        ok: true,
      });
    });
  });
});

/** Real D1, with each run, first and batch passed through `around`. */
function interceptedDatabase(
  db: D1Database,
  around: (sql: string, call: () => Promise<unknown>) => Promise<unknown>,
) {
  function statement(sql: string, stmt: D1PreparedStatement) {
    return new Proxy(stmt, {
      get(target, key): unknown {
        if (key === "bind")
          return (...args: unknown[]) => statement(sql, target.bind(...args));
        if (key === "run") return () => around(sql, () => target.run());
        if (key === "first")
          return (...args: Parameters<D1PreparedStatement["first"]>) =>
            around(sql, () => target.first(...args));
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }
  return new Proxy(db, {
    get(target, key): unknown {
      if (key === "prepare")
        return (sql: string) => statement(sql, target.prepare(sql));
      if (key === "batch")
        return (statements: D1PreparedStatement[]) =>
          around("batch", () => target.batch(statements));
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Commits the first call whose SQL contains `match`, then loses its reply. */
function losingReply(match: string) {
  let armed = true;
  return interceptedDatabase(env.DB, async (sql, call) => {
    const value = await call();
    if (armed && sql.includes(match)) {
      armed = false;
      throw new Error("D1 response lost");
    }
    return value;
  });
}

const MIRROR_SQL = "mirror_generation < ?";
const LOG_SQL = "INSERT INTO todo_updates";

function queued(state: DurableObjectState) {
  return state.storage.sql
    .exec("SELECT todo_id, mirror_generation FROM mirror_queue")
    .toArray();
}

function local(state: DurableObjectState, id: string) {
  return state.storage.sql
    .exec(
      "SELECT state, lease_holder, fencing_token FROM coordinator_todos WHERE todo_id = ?",
      id,
    )
    .one();
}

function mirrored(id: string) {
  return env.DB.prepare(
    "SELECT state, lease_holder, fencing_token FROM todos WHERE todo_id = ?",
  )
    .bind(id)
    .first();
}

function advance(seconds: number) {
  vi.setSystemTime(Date.now() + seconds * 1000);
}

function expireLocally(state: DurableObjectState, id: string) {
  state.storage.sql.exec(
    "UPDATE coordinator_todos SET lease_expires_at = ? WHERE todo_id = ?",
    Math.floor(Date.now() / 1000) - 1,
    id,
  );
}

describe("a fencing token D1 committed and the coordinator never saw", () => {
  it("returns a lost claim's token to its holder and refuses everyone else", async () => {
    const { stub, id } = await fixture();
    await stub.claim(id, "first", 600);
    await stub.release(id, "first", 1);
    await runInDurableObject(stub, async (_instance, state) => {
      const coordinator = new TodoCoordinator(state, {
        DB: losingReply("batch"),
      });
      await expect(coordinator.claim(id, "agent", 600)).rejects.toThrow(
        "D1 response lost",
      );
      expect(local(state, id)).toMatchObject({ fencing_token: 1 });
      expect(await mirrored(id)).toMatchObject({ fencing_token: 2 });

      expect(await coordinator.claim(id, "other", 600)).toMatchObject({
        ok: false,
        reason: "already claimed",
        holder: "agent",
      });
      // The adopted lease has an expiry of its own, so an alarm must exist.
      expect(await state.storage.getAlarm()).not.toBeNull();
      expect(await coordinator.claim(id, "agent", 600)).toMatchObject({
        ok: true,
        token: 2,
      });
      await coordinator.alarm();
      expect(await mirrored(id)).toEqual({
        state: "claimed",
        lease_holder: "agent",
        fencing_token: 2,
      });
      expect(await coordinator.complete(id, "agent", 2, "done")).toMatchObject({
        ok: true,
      });
      // The refused claim wrote nothing to the progress log.
      expect(
        await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM todo_updates WHERE todo_id = ? AND author = 'other'",
        )
          .bind(id)
          .first("n"),
      ).toBe(0);
    });
  });

  it("expires a lost claim nobody comes back for", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { stub, id } = await fixture();
    await runInDurableObject(stub, async (_instance, state) => {
      const coordinator = new TodoCoordinator(state, {
        DB: losingReply("batch"),
      });
      await coordinator.claim(id, "agent", 600).catch(() => {});
      await coordinator.claim(id, "other", 600);
      advance(601);
      await coordinator.alarm();
      expect(await mirrored(id)).toEqual({
        state: "pending",
        lease_holder: null,
        fencing_token: 1,
      });
      expect(await coordinator.claim(id, "other", 600)).toMatchObject({
        ok: true,
        token: 2,
      });
    });
  });

  it("adopts a lost claim of a blocked to-do as claimed, not blocked", async () => {
    const { stub, id } = await fixture();
    await stub.override(id, "console", "blocked", "waiting");
    await runInDurableObject(stub, async (_instance, state) => {
      const coordinator = new TodoCoordinator(state, {
        DB: losingReply("batch"),
      });
      await coordinator.claim(id, "agent", 600).catch(() => {});
      expect(await coordinator.update(id, "agent", 2, "on it", null)).toEqual({
        ok: true,
        token: 2,
        expiresAt: expect.any(Number),
      });
      await coordinator.alarm();
      expect(
        await env.DB.prepare(
          "SELECT state, blocked_on FROM todos WHERE todo_id = ?",
        )
          .bind(id)
          .first(),
      ).toEqual({ state: "claimed", blocked_on: null });
    });
  });

  it("applies a lost console override and fences out the holder it displaced", async () => {
    const { stub, id } = await fixture();
    await stub.claim(id, "agent", 600);
    await runInDurableObject(stub, async (_instance, state) => {
      const coordinator = new TodoCoordinator(state, {
        DB: losingReply("batch"),
      });
      // An unsent renewal is queued at the token the override supersedes.
      await coordinator.renew(id, "agent", 1, 900);
      await coordinator
        .override(id, "console", "pending", "take it back")
        .catch(() => {});
      expect(
        await coordinator.update(id, "agent", 1, "stale", null),
      ).toMatchObject({ ok: false, reason: "stale fencing token" });
      expect(local(state, id)).toEqual({
        state: "pending",
        lease_holder: null,
        fencing_token: 2,
      });
      expect(await coordinator.claim(id, "next", 600)).toMatchObject({
        ok: true,
        token: 3,
      });
    });
  });

  it("keeps a live lease and its queued mirror when D1's token is not higher", async () => {
    const { stub, id } = await fixture();
    await runInDurableObject(stub, async (_instance, state) => {
      const coordinator = new TodoCoordinator(state, { DB: env.DB });
      await coordinator.claim(id, "agent", 600);
      const renewed = await coordinator.renew(id, "agent", 1, 3000);
      const before = queued(state);
      // D1 still holds the claim's own expiry; the renewal is local.
      expect(await coordinator.update(id, "agent", 1, "note", null)).toEqual(
        renewed,
      );
      expect(queued(state)).toEqual(before);
    });
  });

  it("refuses to reopen a close that lands between a claim's two reads", async () => {
    const { stub, id } = await fixture();
    await runInDurableObject(stub, async (_instance, state) => {
      let late: (() => Promise<unknown>) | null = null;
      let reads = 0;
      const coordinator = new TodoCoordinator(state, {
        DB: interceptedDatabase(env.DB, async (sql, call) => {
          if (sql === "batch" && reads === 0) {
            // The close times out here and commits later.
            late = call;
            throw new Error("D1 response lost");
          }
          if (late && sql.includes("FROM todos WHERE") && ++reads === 2)
            await late();
          return call();
        }),
      });
      await coordinator.close(id, "closer", "finished").catch(() => {});
      expect(await coordinator.claim(id, "agent", 600)).toMatchObject({
        ok: false,
        reason: "todo is done; claim it again to reopen it",
      });
      expect(await coordinator.claim(id, "agent", 600)).toMatchObject({
        ok: true,
        token: 2,
      });
    });
  });

  it("lets an in-flight claim land after another to-do's claim adopted its row", async () => {
    const { stub, id, otherId } = await fixture();
    await stub.editRelations(otherId, { addDependsOn: [id] });
    await runInDurableObject(stub, async (_instance, state) => {
      const gate = delayedDatabase(env.DB);
      const coordinator = new TodoCoordinator(state, { DB: gate.db });
      const claim = coordinator.claim(id, "agent", 600);
      await gate.committed;
      expect(await coordinator.claim(otherId, "other", 600)).toMatchObject({
        ok: false,
      });
      gate.resume();
      expect(await claim).toMatchObject({ ok: true, token: 1 });
      await coordinator.alarm();
      expect(queued(state)).toEqual([]);
      expect(await coordinator.renew(id, "agent", 1, 600)).toMatchObject({
        ok: true,
      });
    });
  });
});

describe("the display mirror queue", () => {
  it("dequeues a to-do that changed while an earlier mirror was in flight", async () => {
    const { stub, id, otherId } = await fixture();
    await runInDurableObject(stub, async (_instance, state) => {
      const setup = new TodoCoordinator(state, { DB: env.DB });
      await setup.claim(id, "agent", 600);
      await setup.claim(otherId, "agent", 600);
      const gate = delayedDatabase(env.DB);
      const coordinator = new TodoCoordinator(state, { DB: gate.db });
      const alarm = coordinator.alarm();
      await gate.committed;
      // Whichever mirror is in flight, one of these is the snapshotted other.
      await coordinator.renew(id, "agent", 1, 900);
      await coordinator.renew(otherId, "agent", 1, 900);
      gate.resume();
      await alarm;
      await coordinator.alarm();
      expect(queued(state)).toEqual([]);
      expect(await state.storage.getAlarm()).toBeGreaterThan(
        Date.now() + 60_000,
      );
    });
  });

  it("dequeues a mirror D1 committed although its reply was lost", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { stub, id } = await fixture();
    await runInDurableObject(stub, async (_instance, state) => {
      const coordinator = new TodoCoordinator(state, {
        DB: losingReply(MIRROR_SQL),
      });
      await coordinator.claim(id, "agent", 600);
      await coordinator.alarm().catch(() => {});
      expect(await mirrored(id)).toMatchObject({ state: "claimed" });
      advance(30);
      await coordinator.alarm();
      expect(queued(state)).toEqual([]);
    });
  });

  it("backs off a mirror D1 keeps refusing until the to-do changes again", async () => {
    const { stub, id } = await fixture();
    await runInDurableObject(stub, async (_instance, state) => {
      const coordinator = new TodoCoordinator(state, { DB: env.DB });
      await coordinator.claim(id, "agent", 600);
      await env.DB.prepare(
        "UPDATE todos SET fencing_token = 0 WHERE todo_id = ?",
      )
        .bind(id)
        .run();
      await coordinator.alarm();
      expect(await state.storage.getAlarm()).toBeGreaterThan(
        Date.now() + 30_000,
      );
      expect(
        await coordinator.override(id, "console", "done", "closed"),
      ).toMatchObject({ ok: true, token: 2 });
      expect(queued(state)).toEqual([]);
    });
  });
});

describe("the expiry alarm when D1 refuses or fails", () => {
  it("expires the other leases and retries the one whose release threw", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { stub, id, otherId } = await fixture();
    await runInDurableObject(stub, async (_instance, state) => {
      const coordinator = new TodoCoordinator(state, {
        DB: losingFirstRelease(),
      });
      await coordinator.claim(id, "agent", 600);
      await coordinator.claim(otherId, "agent", 600);
      await coordinator.alarm();
      advance(601);
      await coordinator.alarm();
      const states = [local(state, id).state, local(state, otherId).state];
      expect(states.sort()).toEqual(["claimed", "pending"]);
      const retryAt = await state.storage.getAlarm();
      expect(retryAt).toBeGreaterThan(Date.now() + 5_000);
      expect(retryAt).toBeLessThanOrEqual(Date.now() + 60_000);

      advance(61);
      await coordinator.alarm();
      expect(await mirrored(id)).toMatchObject({ state: "pending" });
      expect(await mirrored(otherId)).toMatchObject({ state: "pending" });
      expect(await state.storage.getAlarm()).toBeNull();
    });
  });

  it("releases expired leases and reschedules when a mirror throws", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { stub, id, otherId } = await fixture();
    await runInDurableObject(stub, async (_instance, state) => {
      const coordinator = new TodoCoordinator(state, {
        DB: interceptedDatabase(env.DB, async (sql, call) => {
          if (sql.includes(MIRROR_SQL)) throw new Error("D1 unavailable");
          return call();
        }),
      });
      await coordinator.claim(id, "agent", 600);
      await coordinator.claim(otherId, "agent", 3000);
      await state.storage.deleteAlarm();
      advance(601);
      await coordinator.alarm();
      expect(local(state, id)).toMatchObject({ state: "pending" });
      const next = await state.storage.getAlarm();
      expect(next).toBeGreaterThan(Date.now());
      expect(next).toBeLessThanOrEqual(Date.now() + 60_000);
    });
  });

  it("backs off a refused release without delaying a healthy lease", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { stub, id, otherId } = await fixture();
    await runInDurableObject(stub, async (_instance, state) => {
      const coordinator = new TodoCoordinator(state, { DB: env.DB });
      await coordinator.claim(id, "agent", 600);
      await coordinator.alarm();
      // D1 behind the coordinator: the release's token check never matches.
      await env.DB.prepare(
        "UPDATE todos SET fencing_token = 0 WHERE todo_id = ?",
      )
        .bind(id)
        .run();
      advance(601);
      await coordinator.alarm();
      expect(await state.storage.getAlarm()).toBeGreaterThan(
        Date.now() + 30_000,
      );

      await coordinator.claim(otherId, "agent", 20);
      await coordinator.alarm();
      const next = await state.storage.getAlarm();
      expect(next).toBeLessThanOrEqual(Date.now() + 20_000);
      advance(21);
      await coordinator.alarm();
      expect(await mirrored(otherId)).toMatchObject({ state: "pending" });

      // A new claim replaces the refused lease and its back-off.
      expect(await coordinator.claim(id, "next", 10)).toMatchObject({
        ok: true,
        token: 2,
      });
      await coordinator.alarm();
      expect(await state.storage.getAlarm()).toBeLessThanOrEqual(
        Date.now() + 10_000,
      );
    });
  });

  it("adopts D1's higher token when the refused release finds one", async () => {
    const { stub, id } = await fixture();
    await stub.claim(id, "agent", 600);
    await runInDurableObject(stub, async (_instance, state) => {
      const coordinator = new TodoCoordinator(state, {
        DB: losingReply("batch"),
      });
      await coordinator.alarm();
      await coordinator
        .override(id, "console", "done", "closed")
        .catch(() => {});
      expireLocally(state, id);
      await coordinator.alarm();
      expect(local(state, id)).toEqual({
        state: "done",
        lease_holder: null,
        fencing_token: 2,
      });
      await coordinator.alarm();
      expect(queued(state)).toEqual([]);
      expect(await state.storage.getAlarm()).toBeNull();
    });
  });
});

it("adds the retry columns to a coordinator stored before they existed", async () => {
  const { stub, id } = await fixture();
  await stub.claim(id, "agent", 600);
  await runInDurableObject(stub, async (_instance, state) => {
    state.storage.sql.exec("ALTER TABLE mirror_queue DROP COLUMN retry_at");
    state.storage.sql.exec(
      "ALTER TABLE coordinator_todos DROP COLUMN release_retry_at",
    );
    const coordinator = new TodoCoordinator(state, { DB: env.DB });
    // A real event waits for the constructor's migration; this call must too.
    await state.blockConcurrencyWhile(async () => {});
    await coordinator.alarm();
    expect(queued(state)).toEqual([]);
    expect(await coordinator.renew(id, "agent", 1, 600)).toMatchObject({
      ok: true,
      token: 1,
    });
  });
});

/** Fails the first expiry release before it reaches D1. */
function losingFirstRelease() {
  let armed = true;
  return interceptedDatabase(env.DB, async (sql, call) => {
    if (armed && sql.includes(LOG_SQL)) {
      armed = false;
      throw new Error("D1 unavailable");
    }
    return call();
  });
}
