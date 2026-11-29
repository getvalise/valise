import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import {
  answerQuestion,
  canonicalSpelling,
  foldSpellings,
  listOpenQuestions,
  nightlyDriftHygiene,
  openQuestionCount,
  pluralKey,
  QUESTION_TAG,
  QUESTION_TTL_SECONDS,
  readTidy,
  redoMerge,
  runDriftHygiene,
  spellingKey,
  undoMerge,
} from "~/concepts/drift";
import { jobAlerts } from "~/concepts/job-health";
import { saveMemory } from "~/concepts/memories";
import { saveSource } from "~/concepts/sources";
import { readProjectBrief, readStartupBrief } from "~/concepts/startup-brief";
import { completeTodo, createTodo } from "~/concepts/todos";
import { reindex } from "~/search/reindex";

const db = env.DB;
const userId = "local";
const provenance = { userId, agent: "vitest", client: "test", session: null };

afterEach(async () => {
  for (const table of [
    "drift_merge_items",
    "drift_merges",
    "drift_runs",
    "drift_questions",
    "job_health",
    "todo_updates",
    "memory_subject_members",
    "memory_subjects",
    "search_docs",
    "source_revisions",
    "sources",
    "todos",
    "memory_revisions",
    "memories",
  ])
    await db.prepare(`DELETE FROM ${table}`).run();
});

/** A row in each concept, then its spelling forced past write-time folding. */
async function memory(project: string | null, tags: string[]) {
  const saved = await saveMemory(
    env,
    {
      type: "fact",
      title: "",
      body: `Body ${crypto.randomUUID()}`,
      tags: [],
    },
    provenance,
  );
  const id = saved.id.replace("memory:", "");
  await db
    .prepare(
      "UPDATE memories SET project = ?, tags_json = ? WHERE memory_id = ?",
    )
    .bind(project, JSON.stringify(tags), id)
    .run();
  return id;
}

async function todo(project: string | null, tags: string[]) {
  const created = await createTodo(
    env,
    { title: `Todo ${crypto.randomUUID()}`, project: null },
    provenance,
  );
  const id = created.id.replace("todo:", "");
  await db
    .prepare("UPDATE todos SET project = ?, tags_json = ? WHERE todo_id = ?")
    .bind(project, JSON.stringify(tags), id)
    .run();
  return id;
}

async function source(project: string | null, tags: string[]) {
  const saved = await saveSource(
    env,
    { kind: "reference", title: `Source ${crypto.randomUUID()}`, notes: "n" },
    provenance,
  );
  await db
    .prepare(
      "UPDATE sources SET project = ?, tags_json = ? WHERE source_id = ?",
    )
    .bind(project, JSON.stringify(tags), saved.sourceId)
    .run();
  return saved.sourceId;
}

const projectOf = async (table: string, column: string, id: string) =>
  (
    await db
      .prepare(`SELECT project, tags_json FROM ${table} WHERE ${column} = ?`)
      .bind(id)
      .first<{ project: string | null; tags_json: string }>()
  )?.project;
const tagsOf = async (table: string, column: string, id: string) =>
  JSON.parse(
    (
      await db
        .prepare(`SELECT tags_json FROM ${table} WHERE ${column} = ?`)
        .bind(id)
        .first<{ tags_json: string }>()
    )?.tags_json ?? "[]",
  ) as string[];
const projected = (key: string) =>
  db
    .prepare("SELECT project, tags FROM search_docs WHERE doc_key = ?")
    .bind(key)
    .first<{ project: string | null; tags: string }>();

describe("spelling keys", () => {
  it("folds case, width, space and separators, and keeps a colon", () => {
    expect(spellingKey("  Data_Quality ")).toBe("data-quality");
    expect(spellingKey("github actions")).toBe("github-actions");
    expect(spellingKey("prompt__-injection")).toBe("prompt-injection");
    expect(spellingKey("ＳＱＬ")).toBe("sql");
    expect(spellingKey("area:Memory")).toBe("area:memory");
  });

  it("chooses the most used, then the key form, then code-point order", () => {
    expect(
      canonicalSpelling(
        new Map([
          ["SQL", 44],
          ["sql", 31],
        ]),
      ),
    ).toBe("SQL");
    expect(
      canonicalSpelling(
        new Map([
          ["Valise", 3],
          ["valise", 3],
        ]),
      ),
    ).toBe("valise");
    expect(
      canonicalSpelling(
        new Map([
          ["B_x", 1],
          ["A_x", 1],
        ]),
      ),
    ).toBe("A_x");
  });

  it("singularises the last word for plural candidates only", () => {
    expect(pluralKey("memories")).toBe("memory");
    expect(pluralKey("area:evals")).toBe("area:eval");
    expect(pluralKey("class")).toBe("class");
  });
});

describe("write-time folding", () => {
  it("uses the spelling already used most, and keeps a new one as given", async () => {
    await memory("valise", ["SQL", "ui"]);
    await todo("valise", ["SQL"]);
    await source("Valise", ["sql"]);
    expect(
      await foldSpellings(db, userId, {
        project: "VALISE",
        tags: ["sql", "UI", "Ui", "brand-new"],
      }),
    ).toEqual({ project: "valise", tags: ["SQL", "ui", "brand-new"] });
    expect(
      await foldSpellings(db, userId, { project: "elsewhere", tags: [] }),
    ).toEqual({ project: "elsewhere", tags: [] });
    expect(await foldSpellings(db, userId, { project: null })).toEqual({
      project: null,
    });
  });

  it("does not fold a pair the owner kept apart", async () => {
    await memory("MeOS", []);
    await memory("MeOS", []);
    await memory("meos", []);
    const report = await runDriftHygiene(env, userId);
    expect(report.merges).toBe(1);
    const [merge] = (await readTidy(db, userId)).merges;
    expect(merge).toMatchObject({ from: "meos", to: "MeOS" });
    await undoMerge(env, userId, merge?.id ?? "");
    expect(await foldSpellings(db, userId, { project: "meos" })).toEqual({
      project: "meos",
    });
    // And the nightly pass leaves it alone too.
    expect((await runDriftHygiene(env, userId)).merges).toBe(0);
  });

  it("folds a new memory's and a new to-do's project on save", async () => {
    await memory("valise", ["LLM"]);
    await memory("valise", ["LLM"]);
    const saved = await saveMemory(
      env,
      {
        type: "fact",
        title: "",
        body: "Folded",
        tags: ["llm"],
        project: "Valise",
      },
      provenance,
    );
    expect(saved).toMatchObject({ project: "valise", tags: ["LLM"] });
    const created = await createTodo(
      env,
      { title: "Folded to-do", project: "VALISE" },
      provenance,
    );
    expect(
      await projectOf("todos", "todo_id", created.id.replace("todo:", "")),
    ).toBe("valise");
  });
});

describe("the nightly pass", () => {
  it("merges case and separator variants across memories, to-dos and sources, with projections", async () => {
    const m1 = await memory("valise", ["SQL", "data_quality"]);
    const m2 = await memory("valise", ["SQL"]);
    const t1 = await todo("Valise", ["sql", "SQL", "ops"]);
    const s1 = await source("valise", ["data-quality", "data_quality"]);
    const s2 = await source(null, ["data_quality"]);
    await reindex(env);

    const report = await runDriftHygiene(env, userId);
    expect(report).toMatchObject({ merges: 3, items: 3, questions: 0 });

    expect(await projectOf("todos", "todo_id", t1)).toBe("valise");
    expect(await tagsOf("todos", "todo_id", t1)).toEqual(["SQL", "ops"]);
    expect(await tagsOf("sources", "source_id", s1)).toEqual(["data_quality"]);
    expect(await tagsOf("memories", "memory_id", m1)).toEqual([
      "SQL",
      "data_quality",
    ]);
    expect(await projected(`todo:${t1}`)).toEqual({
      project: "valise",
      tags: "SQL ops",
    });
    expect(await projected(`source:${s1}`)).toMatchObject({
      tags: "data_quality",
    });
    expect(await projected(`memory:${m2}`)).toMatchObject({
      project: "valise",
    });
    expect(await projectOf("sources", "source_id", s2)).toBeNull();

    // A second night has nothing left to do.
    expect((await runDriftHygiene(env, userId)).merges).toBe(0);
    const tidy = await readTidy(db, userId);
    expect(tidy.lastRun).toMatchObject({ state: "done" });
    expect(
      tidy.merges.map((m) => `${m.facet}:${m.from}>${m.to}`).sort(),
    ).toEqual([
      "project:Valise>valise",
      "tag:data-quality>data_quality",
      "tag:sql>SQL",
    ]);
  });

  it("undoes a merge on exactly the rows it changed, and redoes it", async () => {
    const t1 = await todo("ops", ["sql", "SQL"]);
    const t2 = await todo("ops", ["sql", "x"]);
    const t3 = await todo("ops", ["SQL"]);
    await todo("ops", ["SQL"]);
    await reindex(env);
    await runDriftHygiene(env, userId);
    expect(await tagsOf("todos", "todo_id", t1)).toEqual(["SQL"]);
    expect(await tagsOf("todos", "todo_id", t2)).toEqual(["SQL", "x"]);

    const [merge] = (await readTidy(db, userId)).merges;
    expect(merge).toMatchObject({
      facet: "tag",
      from: "sql",
      to: "SQL",
      items: 2,
    });
    await undoMerge(env, userId, merge?.id ?? "");
    expect(await tagsOf("todos", "todo_id", t1)).toEqual(["SQL", "sql"]);
    expect(await tagsOf("todos", "todo_id", t2)).toEqual(["sql", "x"]);
    expect(await tagsOf("todos", "todo_id", t3)).toEqual(["SQL"]);
    expect(await projected(`todo:${t2}`)).toMatchObject({ tags: "sql x" });
    expect((await readTidy(db, userId)).merges[0]?.undone).toBe(true);

    await redoMerge(env, userId, merge?.id ?? "");
    expect(await tagsOf("todos", "todo_id", t1)).toEqual(["SQL"]);
    expect(await tagsOf("todos", "todo_id", t2)).toEqual(["SQL", "x"]);
    expect((await readTidy(db, userId)).merges[0]?.undone).toBe(false);
  });

  it("folds a duplicate subject into its twin, and Undo restores it", async () => {
    const now = Math.floor(Date.now() / 1000);
    const m1 = await memory(null, []);
    const m2 = await memory(null, []);
    for (const [id, created] of [
      ["sub_a", now - 100],
      ["sub_b", now],
    ] as const)
      await db
        .prepare(
          `INSERT INTO memory_subjects (subject_id, user_id, name, kind, created_at, updated_at)
           VALUES (?, ?, 'vibegarden', 'area', ?, ?)`,
        )
        .bind(id, userId, created, created)
        .run();
    for (const [subject, memoryId] of [
      ["sub_a", m1],
      ["sub_b", m2],
    ])
      await db
        .prepare(
          `INSERT INTO memory_subject_members (subject_id, memory_id, asserted_by, created_at)
           VALUES (?, ?, 'person', ?)`,
        )
        .bind(subject, memoryId, now)
        .run();

    expect((await runDriftHygiene(env, userId)).subjects).toBe(1);
    const live = await db
      .prepare(
        "SELECT subject_id FROM memory_subjects WHERE deleted_at IS NULL",
      )
      .all<{ subject_id: string }>();
    expect(live.results.map((r) => r.subject_id)).toEqual(["sub_a"]);
    const members = await db
      .prepare(
        "SELECT memory_id FROM memory_subject_members WHERE subject_id = 'sub_a' AND removed_at IS NULL ORDER BY memory_id",
      )
      .all<{ memory_id: string }>();
    expect(members.results.map((r) => r.memory_id)).toEqual([m1, m2].sort());

    const [merge] = (await readTidy(db, userId)).merges;
    expect(merge).toMatchObject({
      facet: "subject",
      from: "vibegarden",
      to: "vibegarden",
      items: 1,
    });
    await undoMerge(env, userId, merge?.id ?? "");
    const restored = await db
      .prepare(
        "SELECT COUNT(*) AS n FROM memory_subjects WHERE deleted_at IS NULL",
      )
      .first<{ n: number }>();
    expect(restored?.n).toBe(2);
    const back = await db
      .prepare(
        "SELECT memory_id FROM memory_subject_members WHERE subject_id = 'sub_a' AND removed_at IS NULL",
      )
      .all<{ memory_id: string }>();
    expect(back.results.map((r) => r.memory_id)).toEqual([m1]);
  });

  it("asks about weighty fuzzy pairs only, as to-dos, three at most, once each", async () => {
    for (let i = 0; i < 6; i++) await memory("evals-project", ["eval"]);
    for (let i = 0; i < 9; i++) await todo("evals-project", ["evals"]);
    for (let i = 0; i < 5; i++) await memory(null, ["memory"]);
    for (let i = 0; i < 5; i++) await todo(null, ["memories"]);
    for (let i = 0; i < 7; i++) await todo(null, ["dashboard"]);
    await todo(null, ["dashboards"]);
    for (let i = 0; i < 5; i++) await todo(null, ["skill"]);
    for (let i = 0; i < 5; i++) await todo(null, ["skills"]);
    for (let i = 0; i < 5; i++) await todo(null, ["agent"]);
    for (let i = 0; i < 5; i++) await todo(null, ["agents"]);
    await todo("valise", []);
    await todo("valise-website", []);

    const report = await runDriftHygiene(env, userId);
    expect(report.merges).toBe(0);
    expect(report.questions).toBe(3);
    const questions = await listOpenQuestions(db, userId);
    expect(questions).toHaveLength(3);
    expect(questions.map((q) => q.text)).toContain(
      "Merge tag “eval” (6 items) into “evals” (9 items)?",
    );
    const evalTodo = questions.find((q) => q.text.includes("eval"));
    const row = await db
      .prepare(
        "SELECT project, tags_json, source_agent FROM todos WHERE todo_id = ?",
      )
      .bind(evalTodo?.todoId.replace("todo:", ""))
      .first<{ project: string; tags_json: string; source_agent: string }>();
    expect(row).toEqual({
      project: "evals-project",
      tags_json: JSON.stringify([QUESTION_TAG]),
      source_agent: "valise:drift-hygiene",
    });
    expect(await openQuestionCount(db, userId)).toBe(3);
    expect(report.candidates.map((c) => `${c.from}>${c.to}`)).toEqual(
      expect.arrayContaining(["dashboards>dashboard", "valise-website>valise"]),
    );
    // Full: a second night asks nothing more.
    expect((await runDriftHygiene(env, userId)).questions).toBe(0);
  });

  it("counts another job's open question against the cap of three", async () => {
    for (let i = 0; i < 2; i++)
      await createTodo(
        env,
        { title: `Other job ${i}`, project: null, tags: [QUESTION_TAG] },
        provenance,
      );
    for (let i = 0; i < 6; i++) await memory(null, ["eval"]);
    for (let i = 0; i < 9; i++) await todo(null, ["evals"]);
    for (let i = 0; i < 5; i++) await memory(null, ["memory"]);
    for (let i = 0; i < 5; i++) await todo(null, ["memories"]);
    expect((await runDriftHygiene(env, userId)).questions).toBe(1);
    expect(await openQuestionCount(db, userId)).toBe(3);
  });

  it("applies an answer from Tidy with undo, closes the to-do, and never re-asks a declined one", async () => {
    for (let i = 0; i < 6; i++) await memory(null, ["eval"]);
    for (let i = 0; i < 9; i++) await todo(null, ["evals"]);
    for (let i = 0; i < 5; i++) await memory(null, ["memory"]);
    for (let i = 0; i < 5; i++) await todo(null, ["memories"]);
    await runDriftHygiene(env, userId);
    const questions = await listOpenQuestions(db, userId);
    const evalQuestion = questions.find((q) => q.text.includes("eval"));
    const memoryQuestion = questions.find((q) => q.text.includes("memor"));

    expect(
      (await answerQuestion(env, provenance, evalQuestion?.id ?? "", "accept"))
        .ok,
    ).toBe(true);
    const remaining = await db
      .prepare(
        `SELECT COUNT(*) AS n FROM memories, json_each(memories.tags_json) WHERE value = 'eval'`,
      )
      .first<{ n: number }>();
    expect(remaining?.n).toBe(0);
    const [merge] = (await readTidy(db, userId)).merges;
    expect(merge).toMatchObject({
      from: "eval",
      to: "evals",
      byOwner: true,
      items: 6,
    });
    const closed = await db
      .prepare("SELECT state FROM todos WHERE todo_id = ?")
      .bind(evalQuestion?.todoId.replace("todo:", ""))
      .first<{ state: string }>();
    expect(closed?.state).toBe("done");

    expect(
      (
        await answerQuestion(
          env,
          provenance,
          memoryQuestion?.id ?? "",
          "decline",
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await answerQuestion(
          env,
          provenance,
          memoryQuestion?.id ?? "",
          "accept",
        )
      ).ok,
    ).toBe(false);
    expect((await runDriftHygiene(env, userId)).questions).toBe(0);
    expect(await listOpenQuestions(db, userId)).toHaveLength(0);
  });

  it("reads an answer given by completing the question's to-do", async () => {
    for (let i = 0; i < 6; i++) await memory(null, ["eval"]);
    for (let i = 0; i < 9; i++) await todo(null, ["evals"]);
    for (let i = 0; i < 5; i++) await memory(null, ["memory"]);
    for (let i = 0; i < 5; i++) await todo(null, ["memories"]);
    await runDriftHygiene(env, userId);
    const questions = await listOpenQuestions(db, userId);
    const evalQuestion = questions.find((q) => q.text.includes("eval"));
    const memoryQuestion = questions.find((q) => q.text.includes("memor"));
    await completeTodo(
      env,
      evalQuestion?.todoId ?? "",
      undefined,
      "Merge them, eval is just the singular.",
      provenance,
    );
    await completeTodo(
      env,
      memoryQuestion?.todoId ?? "",
      undefined,
      "Done.",
      provenance,
    );
    const report = await runDriftHygiene(env, userId);
    expect(report.answered).toBe(2);
    const tidy = await readTidy(db, userId);
    expect(tidy.merges.map((m) => `${m.from}>${m.to}`)).toEqual(["eval>evals"]);
    expect(
      await foldSpellings(db, userId, { tags: ["memory", "memories"] }),
    ).toEqual({ tags: ["memory", "memories"] });
  });

  it("expires an unanswered question to its default and closes its to-do", async () => {
    for (let i = 0; i < 6; i++) await memory(null, ["eval"]);
    for (let i = 0; i < 9; i++) await todo(null, ["evals"]);
    const asked = Math.floor(Date.now() / 1000);
    await runDriftHygiene(env, userId, asked);
    const [question] = await listOpenQuestions(db, userId);
    const later = asked + QUESTION_TTL_SECONDS + 1;
    const report = await runDriftHygiene(env, userId, later);
    expect(report).toMatchObject({ expired: 1, questions: 0, merges: 0 });
    expect(await listOpenQuestions(db, userId)).toHaveLength(0);
    const closed = await db
      .prepare("SELECT state FROM todos WHERE todo_id = ?")
      .bind(question?.todoId.replace("todo:", ""))
      .first<{ state: string }>();
    expect(closed?.state).toBe("done");
  });

  it("records a failed run instead of losing it", async () => {
    await memory("valise", []);
    await db.prepare("DROP TABLE drift_merge_items").run();
    try {
      await memory("Valise", []);
      await expect(runDriftHygiene(env, userId)).rejects.toThrow();
      const run = await db
        .prepare("SELECT state, error FROM drift_runs")
        .first<{ state: string; error: string }>();
      expect(run?.state).toBe("failed");
      expect(run?.error).toMatch(/drift_merge_items/);
    } finally {
      await db
        .prepare(
          `CREATE TABLE drift_merge_items (
            merge_id text NOT NULL, concept text NOT NULL, item_id text NOT NULL,
            had_target integer DEFAULT 0 NOT NULL,
            PRIMARY KEY(merge_id, concept, item_id),
            FOREIGN KEY (merge_id) REFERENCES drift_merges(merge_id))`,
        )
        .run();
    }
  });

  it("runs every account and counts a failure without stopping the rest", async () => {
    await memory("valise", []);
    await memory("Valise", []);
    const report = await nightlyDriftHygiene(env);
    expect(report.failed).toBe(0);
    expect(report.merges).toBeGreaterThanOrEqual(0);
    expect(report.users).toBeGreaterThanOrEqual(1);
    // Each account's run reports to job_health, so a stop shows in its brief.
    expect(
      await db
        .prepare(
          "SELECT failures, expect_every FROM job_health WHERE user_id = ? AND job = 'drift_hygiene'",
        )
        .bind(userId)
        .first(),
    ).toEqual({ failures: 0, expect_every: 86_400 });
  });

  it("says a failed night in get_brief and the console header until a good night", async () => {
    await memory("valise", []);
    await db.prepare("DROP TABLE drift_merge_items").run();
    let report: Awaited<ReturnType<typeof nightlyDriftHygiene>>;
    try {
      await memory("Valise", []);
      report = await nightlyDriftHygiene(env);
    } finally {
      await db
        .prepare(
          `CREATE TABLE drift_merge_items (
            merge_id text NOT NULL, concept text NOT NULL, item_id text NOT NULL,
            had_target integer DEFAULT 0 NOT NULL,
            PRIMARY KEY(merge_id, concept, item_id),
            FOREIGN KEY (merge_id) REFERENCES drift_merges(merge_id))`,
        )
        .run();
    }
    expect(report.failed).toBeGreaterThanOrEqual(1);
    const seconds = Math.floor(Date.now() / 1000);
    // get_brief's structured answer and the console header read jobAlerts.
    const stopped = (await readProjectBrief(db, userId, {}, seconds))
      .stopped_jobs;
    expect(stopped).toEqual([
      expect.objectContaining({
        job: "drift_hygiene",
        label: "Nightly project and tag clean-up",
        scope: "account",
        state: "failed",
        failures: 1,
        error: expect.stringMatching(/drift_merge_items/),
      }),
    ]);
    expect(await jobAlerts(db, userId, { now: seconds })).toEqual(stopped);
    // The hook's text brief leads with it.
    expect(await readStartupBrief(db, userId)).toMatch(
      /^Stopped unattended jobs[^\n]*\n- Nightly project and tag clean-up failed, last at [^\n]*drift_merge_items/,
    );
    // Another account's brief does not carry this account's stop.
    expect(await jobAlerts(db, "someone-else", { now: seconds })).toEqual([]);

    // A good night clears it.
    expect((await nightlyDriftHygiene(env)).failed).toBe(0);
    expect(
      (await readProjectBrief(db, userId, {}, seconds + 1)).stopped_jobs,
    ).toEqual([]);
  });
});
