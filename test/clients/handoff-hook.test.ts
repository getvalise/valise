import { execFile, execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { fakeClaude, HANDOFF_SCRIPT, transcript } from "./handoff-fixtures";

/**
 * The standard handoff entry's script (ADR-0023, amendment of 2026-11-30),
 * run as the hook runner runs it: in the repository root, the Stop payload
 * on stdin, `VALISE_HOOK_REPORT` set. A stand-in `claude` on PATH records
 * what it was asked and answers as `claude -p --output-format json` does.
 */

const scratch = mkdtempSync(path.join(tmpdir(), "valise-handoff-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let dir: string;
let repo: string;
let bin: string;
let reportFile: string;
let claudeLog: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(scratch, "case-"));
  repo = path.join(dir, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(path.join(repo, ".gitignore"), "HANDOFF.md\n");
  writeFileSync(path.join(repo, "README.md"), "readme\n");
  git("add", ".");
  git("commit", "-qm", "init");
  bin = fakeClaude(dir);
  reportFile = path.join(dir, "report.json");
  claudeLog = path.join(dir, "claude.json");
});

function runScript(
  payload: Record<string, unknown>,
  env: Record<string, string> = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [HANDOFF_SCRIPT],
      {
        cwd: repo,
        env: {
          ...process.env,
          PATH: `${bin}${path.delimiter}${process.env.PATH}`,
          VALISE_HOOK_RUN: "1",
          VALISE_HOOK_REPORT: reportFile,
          FAKE_CLAUDE_LOG: claudeLog,
          CLAUDE_CODE_REMOTE: "",
          ...env,
        } as NodeJS.ProcessEnv,
      },
      (error, stdout, stderr) =>
        resolve({
          code: error ? Number(error.code ?? 1) : 0,
          stdout,
          stderr,
        }),
    );
    child.stdin?.end(JSON.stringify(payload));
  });
}

const payload = () => ({
  session_id: "1a2b3c4d-0000-4000-8000-000000000000",
  transcript_path: transcript(dir),
  cwd: repo,
  stop_hook_active: false,
});

const report = () => JSON.parse(readFileSync(reportFile, "utf8"));
const claudeCall = () => JSON.parse(readFileSync(claudeLog, "utf8"));

describe("on a local machine", () => {
  test("writes HANDOFF.md with the scripted header and the model's note, and reports its cost", async () => {
    const result = await runScript(payload());
    expect(result).toMatchObject({ code: 0, stdout: "", stderr: "" });
    const note = readFileSync(path.join(repo, "HANDOFF.md"), "utf8");
    const lines = note.split("\n");
    expect(lines[0]).toMatch(
      /^> Written \d{4}-\d\d-\d\d \d\d:\d\d UTC by haiku at 125k tokens of context\.$/,
    );
    expect(lines[1]).toBe(
      '> Session "Port the handoff hook" `1a2b3c4d-0000-4000-8000-000000000000`, started 2026-11-30 09:00 UTC. Resume with `claude --resume 1a2b3c4d-0000-4000-8000-000000000000`.',
    );
    expect(lines[2]).toMatch(
      /^> Git: `main` at `[0-9a-f]{7}` \(.+\), uncommitted files: 0\./,
    );
    expect(lines[3]).toBe("> Last prompt: keep going");
    expect(note).toContain(
      "# Handoff\n\nBranch work, PR #40.\n\nNext: npm test\n",
    );
    expect(report()).toEqual({
      cost_usd: 0.0042,
      result: `HANDOFF.md written, ${lines.length - 1} lines`,
    });
    // Nothing left behind in .git, and the tree's status is unchanged.
    expect(
      readdirSync(path.join(repo, ".git")).some((name) =>
        name.startsWith("HANDOFF.md.tmp"),
      ),
    ).toBe(false);
    expect(
      execFileSync("git", ["-C", repo, "status", "--porcelain"], {
        encoding: "utf8",
      }),
    ).toBe("");
  });

  test("asks claude -p with no settings, tools or MCP, outside the repository, from a condensed transcript", async () => {
    await runScript(payload());
    const call = claudeCall();
    expect(call.args).toEqual(
      expect.arrayContaining([
        "-p",
        "--model",
        "haiku",
        "--output-format",
        "json",
        "--setting-sources",
        "",
        "--tools",
        "--strict-mcp-config",
        "--no-session-persistence",
      ]),
    );
    expect(path.resolve(call.cwd)).not.toContain(repo);
    // The recursion guard stays set for anything claude starts.
    expect(call.run).toBe("1");
    expect(call.input).toContain("## user\nPort handoff-on-stop.sh to Valise.");
    expect(call.input).toContain('- tool Bash: {"command":"npm test"}');
    expect(call.input).toContain(
      "- tool error: 1 test failed: secret tool output",
    );
    expect(call.input).not.toContain("SHOULD NOT APPEAR");
    expect(call.input).toContain("$ git log --oneline -15");
    expect(call.input).toContain("Keep it under 60 lines.");
  });

  test("drops a code fence the model added, and HANDOFF_MODEL picks the model", async () => {
    await runScript(payload(), {
      FAKE_CLAUDE: "fenced",
      HANDOFF_MODEL: "sonnet",
    });
    const note = readFileSync(path.join(repo, "HANDOFF.md"), "utf8");
    expect(note).not.toContain("```");
    expect(note).toContain("by sonnet at");
    expect(claudeCall().args).toEqual(
      expect.arrayContaining(["--model", "sonnet"]),
    );
  });
});

describe("on a cloud VM", () => {
  test("writes no file and sends the note as the run's result, under 2,000 characters", async () => {
    const result = await runScript(payload(), { CLAUDE_CODE_REMOTE: "true" });
    expect(result.code).toBe(0);
    expect(existsSync(path.join(repo, "HANDOFF.md"))).toBe(false);
    const sent = report();
    expect(sent.cost_usd).toBe(0.0042);
    expect(sent.result).toMatch(/^> Written /);
    expect(sent.result).toContain("Next: npm test");
    expect(sent.result.length).toBeLessThanOrEqual(2000);
    expect(claudeCall().input).toContain("Keep it under 1,800 characters");
  });
});

describe("when it does nothing, or fails", () => {
  test("a stop after a blocked stop runs no model and reports nothing", async () => {
    const result = await runScript({ ...payload(), stop_hook_active: true });
    expect(result.code).toBe(0);
    expect(existsSync(claudeLog)).toBe(false);
    expect(existsSync(reportFile)).toBe(false);
  });

  test("a failed claude -p writes no file, exits 1 with the reason, and reports no result", async () => {
    const result = await runScript(payload(), { FAKE_CLAUDE: "fail" });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      "claude -p wrote no handoff: API Error: overloaded",
    );
    expect(existsSync(path.join(repo, "HANDOFF.md"))).toBe(false);
    expect(report()).toEqual({ cost_usd: null });
  });
});
