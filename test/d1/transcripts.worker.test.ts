import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import {
  appendTranscript,
  backupTranscriptLogs,
  LOG_BACKUP_QUIET_SECONDS,
  MAX_TURN_BYTES,
  mirrorKey,
  readTranscript,
  readTranscriptTurns,
  TranscriptRefused,
  type TurnInput,
  transcriptRef,
  transcriptState,
} from "~/concepts/transcripts";
import { MAX_BODY_BYTES } from "~/search/project";
import { search } from "~/search/query";
import { reindex } from "~/search/reindex";

const data = { DB: env.DB, BUNDLES: env.BUNDLES };
const provenance = {
  userId: "local",
  agent: "valise-cli",
  client: "oauth",
  session: null,
};
const session = {
  client: "claude-code",
  device: "laptop",
  sessionId: "9b2f4c3e-0000-4000-8000-000000000001",
  cwd: "/Users/me/code/valise",
  gitBranch: "main",
  project: "valise",
  model: "claude-fable-5-1",
};
const first: TurnInput[] = [
  {
    kind: "human",
    text: "Why does the hedgerow test flake?\nSecond line.",
    at: 1700000000,
  },
  {
    kind: "tool_call",
    toolName: "Bash",
    text: "npm run test:mcp",
    at: 1700000010,
  },
  {
    kind: "tool_error",
    toolName: "Bash",
    text: "exit 1: ZlibError",
    at: 1700000020,
  },
  { kind: "assistant", text: "The brief straddles a second.", at: 1700000030 },
];

afterEach(async () => {
  for (const table of [
    "search_docs",
    "transcript_mentions",
    "transcript_turns",
    "transcripts",
  ])
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  for (const bucket of [env.BUNDLES, env.BACKUPS]) {
    const listed = await bucket.list();
    if (listed.objects.length)
      await bucket.delete(listed.objects.map((object) => object.key));
  }
});

async function hits(query: string) {
  return (
    await search(env, { userId: "local", query, concepts: ["transcript"] })
  ).map((hit) => hit.docKey);
}

describe("transcripts", () => {
  it("creates a session on its first write, projects it, and mirrors it to R2", async () => {
    const result = await appendTranscript(
      data,
      { ...session, from: 0, turns: first },
      provenance,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.appended).toBe(4);
    expect(result.transcript).toMatchObject({
      client: "claude-code",
      device: "laptop",
      title: "Why does the hedgerow test flake?",
      turnCount: 4,
      firstAt: 1700000000,
      lastAt: 1700000030,
      project: "valise",
      sourceAgent: "valise-cli",
    });
    expect(result.transcript.chainHash).toMatch(/^[0-9a-f]{64}$/);

    const turns = await readTranscriptTurns(data, result.transcript);
    expect(
      turns.map((turn) => [turn.position, turn.kind, turn.toolName]),
    ).toEqual([
      [0, "human", null],
      [1, "tool_call", "Bash"],
      [2, "tool_error", "Bash"],
      [3, "assistant", null],
    ]);

    // Searchable only when asked for by type; the body carries every turn.
    const key = transcriptRef(result.transcript.transcriptId);
    expect(await hits("hedgerow")).toEqual([key]);
    expect(await hits("ZlibError")).toEqual([key]);
    expect(
      (await search(env, { userId: "local", query: "hedgerow" })).map(
        (hit) => hit.docKey,
      ),
    ).toEqual([]);

    const mirrored = await env.BUNDLES.get(mirrorKey(result.transcript));
    expect(mirrored).not.toBeNull();
    const lines = (await mirrored?.text())
      ?.split("\n")
      .map((l) => JSON.parse(l));
    expect(lines?.[0]).toMatchObject({
      type: "transcript",
      session_id: session.sessionId,
      turn_count: 4,
    });
    expect(lines?.[2]).toMatchObject({
      type: "turn",
      position: 1,
      kind: "tool_call",
      tool_name: "Bash",
    });
  });

  it("replaces a diverged tail when the writer asks, as one history", async () => {
    // What an older distiller sent: no thinking.
    const old = await appendTranscript(
      data,
      { ...session, from: 0, turns: first },
      provenance,
    );
    if (!old.ok) throw new Error("first write failed");
    // A newer one keeps thinking after the prompt, so turn 1 differs.
    const thinking: TurnInput = {
      kind: "thinking",
      text: "Maybe the hedgerow clock",
      at: 1700000005,
    };
    const longer = [first[0], thinking, ...first.slice(1)];
    const refused = await appendTranscript(
      data,
      { ...session, from: 1, turns: longer.slice(1) },
      provenance,
    );
    expect(refused.ok).toBe(false);

    const replaced = await appendTranscript(
      data,
      { ...session, from: 1, replace: true, turns: longer.slice(1) },
      provenance,
    );
    if (!replaced.ok) throw new Error("replace refused");
    expect(replaced.transcript.transcriptId).toBe(old.transcript.transcriptId);
    expect(replaced.transcript.turnCount).toBe(5);
    const held = await readTranscriptTurns(data, replaced.transcript);
    expect(held.map((turn) => [turn.position, turn.kind])).toEqual([
      [0, "human"],
      [1, "thinking"],
      [2, "tool_call"],
      [3, "tool_error"],
      [4, "assistant"],
    ]);
    // The same session sent whole by the new distiller ends identically.
    const fresh = await appendTranscript(
      data,
      { ...session, sessionId: "fresh", from: 0, turns: longer },
      provenance,
    );
    if (!fresh.ok) throw new Error("fresh write failed");
    expect(replaced.transcript.chainHash).toBe(fresh.transcript.chainHash);
    expect(replaced.transcript.title).toBe(fresh.transcript.title);
    expect(replaced.transcript.firstAt).toBe(fresh.transcript.firstAt);
    // The R2 mirror holds the new history: a header and five turns.
    const mirror = await env.BUNDLES.get(mirrorKey(replaced.transcript));
    expect((await mirror?.text())?.trim().split("\n")).toHaveLength(6);

    // A replace whose overlap agrees is an ordinary resend.
    const again = await appendTranscript(
      data,
      { ...session, from: 1, replace: true, turns: longer.slice(1) },
      provenance,
    );
    expect(again.ok && again.appended).toBe(0);
  });

  it("appends after the held prefix, ignores a resent overlap, and refuses a diverged one", async () => {
    const created = await appendTranscript(
      data,
      { ...session, from: 0, turns: first },
      provenance,
    );
    if (!created.ok) throw new Error("first write failed");

    // A resend after a lost answer: the overlap matches, nothing is added.
    const resent = await appendTranscript(
      data,
      { ...session, from: 2, turns: [first[2], first[3]] },
      provenance,
    );
    expect(resent.ok && resent.appended).toBe(0);

    // The next turn, with an overlap of one.
    const more = await appendTranscript(
      data,
      {
        ...session,
        from: 3,
        turns: [first[3], { kind: "human", text: "Fix it." }],
      },
      provenance,
    );
    expect(more.ok && more.appended).toBe(1);
    expect(more.ok && more.transcript.turnCount).toBe(5);
    expect(more.ok && more.transcript.chainHash).not.toBe(
      created.transcript.chainHash,
    );

    // A diverged history: the writer's turn 3 is not the server's turn 3.
    const diverged = await appendTranscript(
      data,
      {
        ...session,
        from: 3,
        turns: [{ kind: "assistant", text: "Something else." }],
      },
      provenance,
    );
    expect(diverged.ok).toBe(false);
    if (diverged.ok) return;
    expect(diverged.conflict).toMatchObject({
      transcriptId: created.transcript.transcriptId,
      turnCount: 5,
    });
    expect(diverged.conflict?.hashes).toHaveLength(5);

    // A gap: the writer is ahead of the server.
    const gap = await appendTranscript(
      data,
      { ...session, from: 9, turns: [{ kind: "human", text: "Later." }] },
      provenance,
    );
    expect(gap.ok).toBe(false);
    if (gap.ok) return;
    expect(gap.conflict?.turnCount).toBe(5);

    // An unknown session cannot start anywhere but 0.
    const unknown = await appendTranscript(
      data,
      { ...session, sessionId: "other", from: 2, turns: [first[0]] },
      provenance,
    );
    expect(unknown.ok).toBe(false);
    if (unknown.ok) return;
    expect(unknown.conflict).toBeNull();

    // Reindex reproduces the projection from the authoritative rows.
    await env.DB.prepare("DELETE FROM search_docs").run();
    const report = await reindex(env, ["transcript"]);
    expect(report.published.transcript).toBe(1);
    expect(await hits("Fix")).toEqual([
      transcriptRef(created.transcript.transcriptId),
    ]);
  });

  it("keeps sessions apart by client, device and id, and caps the projection", async () => {
    const long = "word ".repeat(MAX_BODY_BYTES / 4);
    const a = await appendTranscript(
      data,
      { ...session, from: 0, turns: [{ kind: "human", text: long }] },
      provenance,
    );
    const b = await appendTranscript(
      data,
      {
        ...session,
        device: "desktop",
        from: 0,
        turns: [{ kind: "human", text: "unique-desktop-word" }],
      },
      provenance,
    );
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.transcript.transcriptId).not.toBe(b.transcript.transcriptId);
    const { results } = await env.DB.prepare(
      "SELECT length(body) AS size FROM search_docs WHERE concept = 'transcript'",
    ).all<{ size: number }>();
    expect(Math.max(...results.map((row) => row.size))).toBeLessThanOrEqual(
      MAX_BODY_BYTES,
    );
    expect(await hits("unique-desktop-word")).toEqual([
      transcriptRef(b.transcript.transcriptId),
    ]);
  });

  it("refuses what it cannot store", async () => {
    const attempt = (input: Partial<Parameters<typeof appendTranscript>[1]>) =>
      appendTranscript(
        data,
        { ...session, from: 0, turns: first, ...input },
        provenance,
      );
    await expect(attempt({ client: "Claude Code" })).rejects.toThrow(
      TranscriptRefused,
    );
    await expect(attempt({ turns: [] })).rejects.toThrow(/at least one/);
    await expect(
      attempt({ turns: [{ kind: "tool_call", text: "no tool" }] }),
    ).rejects.toThrow(/tool_name/);
    await expect(
      attempt({
        turns: [{ kind: "human", text: "x".repeat(MAX_TURN_BYTES + 1) }],
      }),
    ).rejects.toThrow(/distil/);
    await expect(
      attempt({ turns: [{ kind: "thought" as never, text: "no" }] }),
    ).rejects.toThrow(/kind/);
  });
});

describe("turns in R2", () => {
  const withRefs: TurnInput[] = [
    ...first,
    {
      kind: "tool_call",
      toolName: "mcp__plugin_valise_valise__fetch",
      text: "id: todo:tdo_abc and memory:mem_def",
      at: 1700000040,
    },
  ];

  async function turnRows(transcriptId: string) {
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM transcript_turns WHERE transcript_id = ?",
    )
      .bind(transcriptId)
      .first<{ n: number }>();
    return row?.n ?? 0;
  }

  async function mentions(transcriptId: string) {
    const { results } = await env.DB.prepare(
      "SELECT ref FROM transcript_mentions WHERE transcript_id = ? ORDER BY ref",
    )
      .bind(transcriptId)
      .all<{ ref: string }>();
    return results.map((row) => row.ref);
  }

  it("reads the turns from the log and keeps counts and named ids on the row", async () => {
    const result = await appendTranscript(
      data,
      { ...session, from: 0, turns: withRefs },
      provenance,
    );
    if (!result.ok) throw new Error("refused");
    const id = result.transcript.transcriptId;
    // The log is the only copy of the turns; D1 holds none.
    expect(await turnRows(id)).toBe(0);
    expect(await readTranscript(env.DB, "local", id)).toMatchObject({
      logVersion: 1,
      prompts: 1,
      toolCalls: 2,
      errors: 1,
    });
    expect(await mentions(id)).toEqual(["memory:mem_def", "todo:tdo_abc"]);
    const log = await env.BUNDLES.get(mirrorKey(result.transcript));
    expect(log?.checksums.sha256).toBeDefined();
    expect(
      (await readTranscriptTurns(data, result.transcript)).map((t) => t.kind),
    ).toEqual(["human", "tool_call", "tool_error", "assistant", "tool_call"]);
  });

  it("asks for the whole session again when its log is lost", async () => {
    const result = await appendTranscript(
      data,
      { ...session, from: 0, turns: first },
      provenance,
    );
    if (!result.ok) throw new Error("refused");
    await env.BUNDLES.delete(mirrorKey(result.transcript));
    expect(await transcriptState(data, result.transcript)).toMatchObject({
      turnCount: 0,
      hashes: [],
    });
    const more = await appendTranscript(
      data,
      { ...session, from: 4, turns: [{ kind: "human", text: "And now?" }] },
      provenance,
    );
    expect(more).toMatchObject({ ok: false, conflict: { turnCount: 0 } });
    const again = await appendTranscript(
      data,
      {
        ...session,
        from: 0,
        turns: [...first, { kind: "human", text: "And now?" }],
      },
      provenance,
    );
    if (!again.ok) throw new Error("refused");
    expect(again.transcript.turnCount).toBe(5);
    expect(again.transcript.transcriptId).toBe(result.transcript.transcriptId);
    expect(again.transcript.chainHash).not.toBe(result.transcript.chainHash);
  });

  it("refuses a writer whose log changed under it", async () => {
    const result = await appendTranscript(
      data,
      { ...session, from: 0, turns: first },
      provenance,
    );
    if (!result.ok) throw new Error("refused");
    // Another writer's put lands between this one's read and its put.
    const bucket = new Proxy(env.BUNDLES, {
      get(target, key) {
        if (key === "put")
          return async (...args: Parameters<R2Bucket["put"]>) => {
            const current = await target.get(args[0]);
            await target.put(args[0], `${await current?.text()}\n`);
            return target.put(...args);
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const raced = await appendTranscript(
      { DB: env.DB, BUNDLES: bucket },
      { ...session, from: 4, turns: [{ kind: "human", text: "Next?" }] },
      provenance,
    );
    expect(raced).toMatchObject({ ok: false, conflict: { turnCount: 4 } });
    expect(
      (await readTranscript(env.DB, "local", result.transcript.transcriptId))
        ?.turnCount,
    ).toBe(4);
  });

  it("copies a new log at once, a changed one once quiet or a day on, and an unchanged one never", async () => {
    const result = await appendTranscript(
      data,
      { ...session, from: 0, turns: first },
      provenance,
    );
    if (!result.ok) throw new Error("refused");
    const id = result.transcript.transcriptId;
    const key = mirrorKey(result.transcript);
    const written = result.transcript.updatedAt;
    const backup = { ...data, BACKUPS: env.BACKUPS };
    const touch = (at: number) =>
      env.DB.prepare(
        "UPDATE transcripts SET updated_at = ? WHERE transcript_id = ?",
      )
        .bind(at, id)
        .run();
    // Never copied: copied on the first tick.
    expect(await backupTranscriptLogs(backup, written + 60)).toEqual({
      copied: 1,
      missing: 0,
      left: 0,
    });
    expect(await (await env.BACKUPS.get(key))?.text()).toBe(
      await (await env.BUNDLES.get(key))?.text(),
    );
    // Unchanged: nothing owed.
    expect(await backupTranscriptLogs(backup, written + 86_400 * 2)).toEqual({
      copied: 0,
      missing: 0,
      left: 0,
    });
    // Written again: owed, but not while the session is still active.
    await touch(written + 600);
    expect(await backupTranscriptLogs(backup, written + 660)).toEqual({
      copied: 0,
      missing: 0,
      left: 1,
    });
    expect(
      await backupTranscriptLogs(
        backup,
        written + 600 + LOG_BACKUP_QUIET_SECONDS,
      ),
    ).toMatchObject({ copied: 1, left: 0 });
    // A session written without pause is copied once its last copy is a day old.
    await touch(written + 86_400 + 600);
    expect(
      await backupTranscriptLogs(backup, written + 86_400 + 660),
    ).toMatchObject({ copied: 1 });
    // A lost log is counted and not retried until the session changes.
    await env.BUNDLES.delete(key);
    await touch(written + 3 * 86_400);
    expect(await backupTranscriptLogs(backup, written + 4 * 86_400)).toEqual({
      copied: 0,
      missing: 1,
      left: 0,
    });
    // No backups bucket bound: nothing to do.
    expect(await backupTranscriptLogs(data)).toEqual({
      copied: 0,
      missing: 0,
      left: 0,
    });
  });

  it("finds logs to copy through the backup index, never the whole table", async () => {
    const statements: string[] = [];
    const db = new Proxy(env.DB, {
      get(target, key) {
        if (key === "prepare")
          return (sql: string) => {
            statements.push(sql);
            return target.prepare(sql);
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await backupTranscriptLogs({
      DB: db,
      BUNDLES: env.BUNDLES,
      BACKUPS: env.BACKUPS,
    });
    const reads = statements.filter((sql) =>
      sql.includes("updated_at > log_backed_up_at"),
    );
    expect(reads).toHaveLength(2);
    for (const sql of reads) {
      const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .bind(...(sql.includes("LIMIT ?") ? [0, 0, 50] : []))
        .all<{ detail: string }>();
      const details = results.map((row) => row.detail);
      expect(
        details.filter((d) => /\bSCAN transcripts\b(?! USING)/.test(d)),
      ).toEqual([]);
      expect(details.some((d) => d.includes("transcripts_log_backup"))).toBe(
        true,
      );
    }
  });
});
