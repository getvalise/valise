import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { recordHookRun } from "~/concepts/hook-manifest";
import { listRunnables, proposeRunnable } from "~/concepts/hook-runnables";
import {
  BRIEF_RESULT_CHARS,
  briefHookRunLines,
  readEntryRuns,
} from "~/concepts/hook-runs";
import { readStartupBrief } from "~/concepts/startup-brief";
import { nowSeconds } from "~/r2/objects";

// ADR-0023, amendment of 2026-11-30: run reports in the console's runs view
// and in the next session's brief.

const USER = "local";
const provenance = {
  userId: USER,
  agent: "vitest",
  client: "test",
  session: null,
};
let handoff: { runnableId: string; versionHash: string };
let counter = 0;

async function approved(name: string) {
  const proposed = await proposeRunnable(
    env,
    {
      name,
      event: "Stop",
      argv: ["sh", "./run.sh"],
      outputs: ["HANDOFF.md"],
      files: [{ path: "run.sh", content: `#!/bin/sh\necho ${name}\n` }],
    },
    provenance,
  );
  if ("error" in proposed) throw new Error(proposed.error);
  await env.DB.prepare(
    `INSERT INTO hook_runnable_decisions (user_id, version_hash, decision, credential_id, at)
     VALUES (?, ?, 'approved', 'cred', ?)`,
  )
    .bind(USER, proposed.version.versionHash, nowSeconds())
    .run();
  const entry = (await listRunnables(env.DB, USER)).find(
    (e) => e.name === name,
  );
  if (!entry?.running) throw new Error("not running");
  return {
    runnableId: entry.runnableId,
    versionHash: entry.running.versionHash,
  };
}

async function report(
  name: string,
  versionHash: string,
  fields: {
    outcome?: "ok" | "failed" | "timeout" | "violation";
    result?: string;
    cost?: number;
    repo?: string;
    ago?: number;
    machine?: string;
  } = {},
) {
  counter += 1;
  const recorded = await recordHookRun(env.DB, USER, {
    run_id: `run_${counter}_${Math.random().toString(36).slice(2, 10)}`,
    name,
    version_hash: versionHash,
    machine: fields.machine ?? "dumky-mbp",
    session: "1a2b3c4d-0000-4000-8000-000000000000",
    repo: fields.repo ?? "valise",
    started_at: nowSeconds() - (fields.ago ?? 60),
    duration_ms: 1500,
    outcome: fields.outcome ?? "ok",
    cost_usd: fields.cost ?? 0.0021,
    result: fields.result ?? "HANDOFF.md written",
  });
  if (!recorded.ok) throw new Error(JSON.stringify(recorded));
}

beforeEach(async () => {
  handoff = await approved("handoff");
});

afterEach(async () => {
  for (const table of [
    "hook_runs",
    "hook_runnable_decisions",
    "hook_runnable_versions",
    "hook_runnables",
    "assets",
    "objects",
  ]) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
});

describe("the console's runs view", () => {
  it("lists the last runs newest first, sums each day, and counts today", async () => {
    await report("handoff", handoff.versionHash, {
      ago: 2 * 86_400,
      cost: 0.5,
    });
    await report("handoff", handoff.versionHash, { ago: 120, cost: 0.001 });
    await report("handoff", handoff.versionHash, {
      ago: 60,
      outcome: "failed",
      cost: 0.002,
      result: "exited 1: no git",
    });
    const runs = await readEntryRuns(env.DB, USER, handoff.runnableId);
    expect(runs.recent.map((run) => [run.outcome, run.result])).toEqual([
      ["failed", "exited 1: no git"],
      ["ok", "HANDOFF.md written"],
      ["ok", "HANDOFF.md written"],
    ]);
    expect(runs.days).toHaveLength(2);
    expect(runs.days[0]).toMatchObject({ runs: 2, failures: 1 });
    expect(runs.days[0].costUsd).toBeCloseTo(0.003);
    expect(runs.today.runs).toBe(2);
    expect(runs.today.costUsd).toBeCloseTo(0.003);
  });

  it("keeps an unpriced run unpriced", async () => {
    counter += 1;
    await recordHookRun(env.DB, USER, {
      run_id: `run_unpriced_${counter}`,
      name: "handoff",
      version_hash: handoff.versionHash,
      machine: "vm",
      session: null,
      repo: null,
      started_at: nowSeconds() - 5,
      duration_ms: 10,
      outcome: "ok",
      cost_usd: null,
      result: null,
    });
    const runs = await readEntryRuns(env.DB, USER, handoff.runnableId);
    expect(runs.recent[0]).toMatchObject({
      costUsd: null,
      result: null,
      repo: null,
    });
    expect(runs.today.costUsd).toBe(0);
  });
});

describe("the brief's lines", () => {
  const since = () => nowSeconds() - 86_400;

  it("names each entry's latest result in this project, with time, session and machine", async () => {
    await report("handoff", handoff.versionHash, {
      ago: 3600,
      result: "older handoff",
    });
    await report("handoff", handoff.versionHash, {
      ago: 60,
      result: "HANDOFF.md written",
    });
    await report("handoff", handoff.versionHash, {
      ago: 30,
      repo: "elsewhere",
      result: "the other repo's handoff",
    });
    const lines = await briefHookRunLines(env.DB, USER, "valise", since());
    expect(lines[0]).toMatch(/^Hook results in the last day/);
    expect(lines[1]).toMatch(
      /^- handoff: HANDOFF\.md written \(\d\d:\d\d UTC, session 1a2b3c4d, on dumky-mbp\)$/,
    );
    expect(lines).toHaveLength(2);
    // With no project, the newest result anywhere.
    const all = await briefHookRunLines(env.DB, USER, null, since());
    expect(all[1]).toContain("the other repo's handoff");
  });

  it("shows the newest result whole with its lines, cuts the others, and keeps to the window", async () => {
    const upload = await approved("upload");
    const longText = `uploaded ${"many turns, ".repeat(60)}`;
    await report("upload", upload.versionHash, { ago: 600, result: longText });
    const handoffNote = `> Written by haiku\n\n# Handoff\n\n${"Next: finish the approval page.\n".repeat(40)}`;
    await report("handoff", handoff.versionHash, {
      ago: 60,
      result: handoffNote,
    });
    const lines = await briefHookRunLines(env.DB, USER, "valise", since());
    expect(lines[1]).toMatch(
      /^- handoff \(\d\d:\d\d UTC, session 1a2b3c4d, on dumky-mbp\):$/,
    );
    expect(lines.slice(2, 5)).toEqual([
      "  > Written by haiku",
      "",
      "  # Handoff",
    ]);
    expect(
      lines.filter((line) => line === "  Next: finish the approval page."),
    ).toHaveLength(40);
    const older = lines.find((line) => line.startsWith("- upload: ")) ?? "";
    const shown = older.slice("- upload: ".length, older.lastIndexOf(" ("));
    expect(shown.length).toBe(BRIEF_RESULT_CHARS);
    expect(shown.endsWith("…")).toBe(true);
    await env.DB.prepare(
      "UPDATE hook_runs SET started_at = started_at - 2 * 86400",
    ).run();
    expect(await briefHookRunLines(env.DB, USER, "valise", since())).toEqual(
      [],
    );
  });

  it("names the last three failures in this project, newest first", async () => {
    for (const [ago, outcome] of [
      [400, "failed"],
      [300, "timeout"],
      [200, "failed"],
      [100, "failed"],
    ] as const) {
      await report("handoff", handoff.versionHash, {
        ago,
        outcome,
        result: `exited 1 at ${ago}`,
      });
    }
    await report("handoff", handoff.versionHash, {
      outcome: "failed",
      repo: "elsewhere",
    });
    const lines = await briefHookRunLines(env.DB, USER, "valise", since());
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(
      /^Hook handoff failed at \d\d:\d\d UTC on dumky-mbp in valise: exited 1 at 100\.$/,
    );
    expect(lines[2]).toContain("timed out");
  });

  it("names a suspension whatever the project, and the startup brief leads with it", async () => {
    await report("handoff", handoff.versionHash, {
      outcome: "violation",
      result: "changed tracked files: README.md",
    });
    const lines = await briefHookRunLines(
      env.DB,
      USER,
      "another-project",
      since(),
    );
    expect(lines).toEqual([
      expect.stringMatching(
        /^Hook handoff was suspended at \d\d:\d\d UTC because a run changed a tracked file;/,
      ),
    ]);
    const brief = await readStartupBrief(env.DB, USER, Date.now(), {
      project: "valise",
    });
    expect(brief.split("\n").slice(0, 2)).toEqual([
      expect.stringMatching(
        /^Hook handoff changed a tracked file at .* in valise: changed tracked files: README\.md\.$/,
      ),
      expect.stringMatching(/^Hook handoff was suspended at /),
    ]);
  });
});
