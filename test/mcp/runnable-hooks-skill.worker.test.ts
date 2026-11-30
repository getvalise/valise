import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { BUILTIN_SKILLS, ensureBuiltinSkills } from "~/concepts/builtin-skills";
import {
  DEFAULT_DAILY_CAP_USD,
  DEFAULT_MAX_RUNS_PER_DAY,
  DEFAULT_TIMEOUT_SECONDS,
  MAX_DAILY_CAP_USD,
  MAX_TIMEOUT_SECONDS,
  parseRunnableContent,
  RUNNABLE_EVENTS,
} from "~/concepts/hook-config";
import {
  MAX_HOOK_FILE_BYTES,
  MAX_HOOK_FILES,
  MAX_HOOK_TOTAL_BYTES,
  PROPOSAL_TTL_SECONDS,
} from "~/concepts/hook-runnables";
import { getSkill, readFrontmatter } from "~/concepts/skills";
import { STANDARD_HANDOFF } from "~/hooks/standard/entries";
import skill from "../../skills/runnable-hooks/SKILL.md?raw";

// The runnable-hooks skill (todo:tdo_dccdec53) says what the code enforces;
// these checks fail when one of them moves without the other.

afterEach(async () => {
  for (const table of [
    "builtin_skill_sync",
    "builtin_skill_sweep",
    "search_docs",
    "skill_versions",
    "skills",
  ]) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
});

describe("the runnable-hooks skill", () => {
  it("ships as a built-in skill whose frontmatter names it", () => {
    const builtin = BUILTIN_SKILLS.find(
      (item) => item.name === "runnable-hooks",
    );
    expect(builtin?.body).toBe(skill);
    expect(readFrontmatter(skill)).toMatchObject({
      name: "runnable-hooks",
      description: expect.stringContaining("propose_hook"),
    });
  });

  it("is provisioned into the owner's skills", async () => {
    const result = await ensureBuiltinSkills(env, "local");
    expect(result.status).toBe("complete");
    expect(await getSkill(env.DB, "local", "runnable-hooks")).toMatchObject({
      body: skill,
    });
  });

  it("gives the shipped handoff entry as its worked example", () => {
    const block = /## A worked example[\s\S]*?```json\n([\s\S]*?)\n```/.exec(
      skill,
    )?.[1];
    expect(block).toBeDefined();
    const example = JSON.parse(block ?? "{}");
    const { files, ...shipped } = STANDARD_HANDOFF;
    expect({ ...example, files: undefined }).toEqual({
      ...shipped,
      files: undefined,
    });
    expect(example.files.map((file: { path: string }) => file.path)).toEqual(
      files?.map((file) => file.path),
    );
    expect(parseRunnableContent(example)).not.toHaveProperty("error");
  });

  it("names every event and gate, and states the limits the code enforces", () => {
    for (const event of RUNNABLE_EVENTS)
      expect(skill).toContain(`\`${event}\``);
    for (const gate of [
      "every_turns",
      "min_context_tokens",
      "cooldown_minutes",
      "git_repo_only",
      "changed_since_last_run",
    ])
      expect(skill).toContain(`\`${gate}`);
    const flat = skill.replace(/\s+/g, " ");
    expect(flat).toContain(
      `default ${DEFAULT_TIMEOUT_SECONDS}, at most ${MAX_TIMEOUT_SECONDS.toLocaleString("en-US")}`,
    );
    expect(flat).toContain(
      `(default ${DEFAULT_DAILY_CAP_USD.toFixed(2)}, at most ${MAX_DAILY_CAP_USD})`,
    );
    expect(flat).toContain(
      `\`max_runs_per_day\` (default ${DEFAULT_MAX_RUNS_PER_DAY})`,
    );
    expect(flat).toContain(
      `at most ${MAX_HOOK_FILES} files, ${MAX_HOOK_FILE_BYTES / 1024} KiB each, ${MAX_HOOK_TOTAL_BYTES / 1024} KiB in all`,
    );
    expect(flat).toContain(
      `expires after ${PROPOSAL_TTL_SECONDS / 86_400} days`,
    );
  });
});
