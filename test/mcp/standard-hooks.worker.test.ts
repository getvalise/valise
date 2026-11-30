import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { parseRunnableContent } from "~/concepts/hook-config";
import {
  listRunnables,
  proposeRunnable,
  readHookFileText,
} from "~/concepts/hook-runnables";
import {
  STANDARD_HANDOFF,
  STANDARD_OFFERS,
  STANDARD_TRANSCRIPT_UPLOAD,
  STANDARD_TRANSCRIPT_UPLOAD_END,
} from "~/hooks/standard/entries";
import script from "~/hooks/standard/handoff.mjs?raw";
import upload from "~/hooks/standard/transcript-upload.mjs?raw";
import { sha256Hex } from "~/r2/objects";

// ADR-0023, amendment of 2026-11-30: the standard handoff entry the console
// proposes is the file in the repository, and only a proposal.

const provenance = {
  userId: "local",
  agent: "console",
  client: "web",
  session: null,
};

afterEach(async () => {
  for (const table of [
    "hook_runnable_decisions",
    "hook_runnable_versions",
    "hook_runnables",
    "assets",
    "objects",
  ]) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
});

describe("the standard handoff entry", () => {
  it("passes the runner's own content rules", () => {
    expect(parseRunnableContent(STANDARD_HANDOFF)).toMatchObject({
      content: {
        name: "handoff",
        event: "Stop",
        argv: ["node", "./handoff.mjs"],
        gates: {
          min_context_tokens: 120000,
          changed_since_last_run: true,
          git_repo_only: true,
        },
        outputs: ["HANDOFF.md"],
      },
    });
  });

  it("is proposed as a pending version whose file is handoff.mjs byte for byte", async () => {
    const proposed = await proposeRunnable(env, STANDARD_HANDOFF, provenance);
    if ("error" in proposed) throw new Error(proposed.error);
    expect(proposed.outcome).toBe("proposed");
    const [entry] = await listRunnables(env.DB, "local");
    expect(entry.running).toBeNull();
    expect(entry.pending?.sourceAgent).toBe("console");
    const [file] = entry.pending?.files ?? [];
    expect(file.path).toBe("handoff.mjs");
    expect(file.sha256).toBe(
      await sha256Hex(new TextEncoder().encode(script).buffer as ArrayBuffer),
    );
    expect(await readHookFileText(env, "local", file)).toBe(script);
    expect(script).toMatch(/^#!\/usr\/bin\/env node\n/);
  });

  it("offers the upload pair as one row, sharing one stored bundle", async () => {
    expect(STANDARD_OFFERS.map((offer) => offer.key)).toEqual([
      "handoff",
      "transcript-upload",
    ]);
    for (const entry of [
      STANDARD_TRANSCRIPT_UPLOAD,
      STANDARD_TRANSCRIPT_UPLOAD_END,
    ])
      expect(parseRunnableContent(entry)).not.toHaveProperty("error");
    expect(STANDARD_TRANSCRIPT_UPLOAD).toMatchObject({
      event: "Stop",
      gates: { every_turns: 10 },
    });
    expect(STANDARD_TRANSCRIPT_UPLOAD_END.event).toBe("SessionEnd");
    for (const entry of [
      STANDARD_TRANSCRIPT_UPLOAD,
      STANDARD_TRANSCRIPT_UPLOAD_END,
    ]) {
      const proposed = await proposeRunnable(env, entry, provenance);
      if ("error" in proposed) throw new Error(proposed.error);
    }
    const entries = await listRunnables(env.DB, "local");
    const files = entries.map((entry) => entry.pending?.files[0]);
    expect(new Set(files.map((file) => file?.asset_id)).size).toBe(1);
    expect(await readHookFileText(env, "local", files[0] as never)).toBe(
      upload,
    );
    expect(upload).toContain(
      "Generated from app/hooks/standard/transcript-upload.src.mjs",
    );
  });
});
