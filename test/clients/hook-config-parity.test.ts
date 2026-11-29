import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import {
  EMPTY_HOOK_CONFIG,
  editHookConfig,
  type HookConfigEdit,
  hookEntries,
  parseRunnableContent,
  type RunnableContentInput,
  relativePathError,
} from "../../app/concepts/hook-config";

/**
 * The console validates and writes the hook document in TypeScript; the hook
 * script parses it in plain Node. These run each document through both, so a
 * rule changed on one side and not the other fails here rather than as a hook
 * error on someone's machine.
 */

const SCRIPT = path.resolve(
  __dirname,
  "../../clients/valise/scripts/valise-hook.mjs",
);
const home = mkdtempSync(path.join(tmpdir(), "valise-parity-"));

afterAll(() => rmSync(home, { recursive: true, force: true }));

type PrintedEntry = {
  event: string;
  enabled: boolean;
  text: string;
  every_turns?: number;
};
type Printed = { entries: (PrintedEntry & { id?: string })[] };

function hookPrint(document: string): Promise<Printed | { error: string }> {
  const configPath = path.join(home, `${crypto.randomUUID()}.json`);
  writeFileSync(configPath, document, "utf8");
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [SCRIPT, "--print"],
      { env: { ...process.env, HOME: home, VALISE_CONFIG: configPath } },
      (error, stdout, stderr) => {
        resolve(error ? { error: stderr.trim() } : JSON.parse(stdout));
      },
    );
  });
}

function asPrinted(document: string): PrintedEntry[] {
  const read = hookEntries(document);
  if ("error" in read) throw new Error(read.error);
  return read.entries.map((entry) => ({
    event: entry.event,
    enabled: entry.enabled,
    text: entry.text,
    ...(entry.everyTurns === null ? {} : { every_turns: entry.everyTurns }),
  }));
}

function applyAll(edits: HookConfigEdit[]): string {
  let document = EMPTY_HOOK_CONFIG;
  for (const edit of edits) {
    const edited = editHookConfig(document, edit);
    if ("error" in edited) throw new Error(edited.error);
    document = edited.document;
  }
  return document;
}

describe("a document the console writes", () => {
  test.each([
    ["the empty document", []],
    [
      "edited shipped entries",
      [
        { kind: "text", id: "recall-reminder", text: "Search Valise first." },
        { kind: "enabled", id: "capture-nudge", enabled: false },
        { kind: "every-turns", id: "capture-nudge", everyTurns: 25 },
      ],
    ],
    [
      "custom entries on both events",
      [
        {
          kind: "add",
          event: "SessionStart",
          text: "Tag with priority:today.",
        },
        { kind: "add", event: "Stop", text: "Prefer plain words." },
        { kind: "every-turns", id: "custom-1", everyTurns: 4 },
        { kind: "enabled", id: "custom-0", enabled: false },
      ],
    ],
    [
      "the failed-command hook, shipped and custom",
      [
        { kind: "text", id: "recall-on-error", text: "Search on failure." },
        { kind: "enabled", id: "recall-on-error", enabled: false },
        {
          kind: "add",
          event: "PostToolUseFailure",
          text: "Name the command in the query.",
        },
        { kind: "enabled", id: "custom-0", enabled: false },
      ],
    ],
    [
      "a removal",
      [
        { kind: "add", event: "Stop", text: "First." },
        { kind: "add", event: "Stop", text: "Second." },
        { kind: "remove", id: "custom-0" },
      ],
    ],
  ] as [string, HookConfigEdit[]][])(
    "%s reads the same in the hook script",
    async (_, edits) => {
      const document = applyAll(edits);
      const printed = await hookPrint(document);
      expect("error" in printed ? printed.error : null).toBeNull();
      // --print names the shipped entries; the comparison is on what they inject.
      const injected = (printed as Printed).entries.map(
        ({ id: _id, ...entry }) => entry,
      );
      expect(injected).toEqual(asPrinted(document));
    },
  );

  test("going back to the shipped text drops the override", () => {
    const edited = applyAll([
      { kind: "text", id: "recall-reminder", text: "Custom." },
    ]);
    const read = hookEntries(edited);
    if ("error" in read) throw new Error(read.error);
    const shipped = read.entries[1]?.defaultText ?? "";
    expect(
      applyAll([
        { kind: "text", id: "recall-reminder", text: "Custom." },
        { kind: "text", id: "recall-reminder", text: shipped },
      ]),
    ).toBe("{}");
  });
});

describe("a document both sides refuse", () => {
  test.each([
    ["not JSON", "{"],
    ["an unknown key", '{"recal-reminder":{}}'],
    ["an unknown field", '{"capture-nudge":{"every":3}}'],
    ["empty text", '{"recall-reminder":{"text":""}}'],
    ["a zero cadence", '{"capture-nudge":{"every_turns":0}}'],
    [
      "a cadence on SessionStart",
      '{"custom":[{"event":"SessionStart","text":"x","every_turns":2}]}',
    ],
    [
      "a cadence on PostToolUseFailure",
      '{"custom":[{"event":"PostToolUseFailure","text":"x","every_turns":2}]}',
    ],
    [
      "too much PostToolUseFailure text",
      JSON.stringify({
        custom: Array.from({ length: 5 }, () => ({
          event: "PostToolUseFailure",
          text: "x".repeat(2000),
        })),
      }),
    ],
    [
      "too much Stop text",
      JSON.stringify({
        custom: Array.from({ length: 5 }, () => ({
          event: "Stop",
          text: "x".repeat(2000),
        })),
      }),
    ],
  ])("%s", async (_, document) => {
    const printed = await hookPrint(document);
    expect(printed).toHaveProperty("error");
    expect(hookEntries(document)).toHaveProperty("error");
  });

  test("an edit past the limits is refused before it is stored", () => {
    expect(
      editHookConfig(EMPTY_HOOK_CONFIG, {
        kind: "text",
        id: "recall-reminder",
        text: "x".repeat(2001),
      }),
    ).toHaveProperty("error");
    expect(
      editHookConfig(EMPTY_HOOK_CONFIG, {
        kind: "every-turns",
        id: "recall-reminder",
        everyTurns: 3,
      }),
    ).toHaveProperty("error");
    expect(
      editHookConfig(EMPTY_HOOK_CONFIG, {
        kind: "remove",
        id: "capture-nudge",
      }),
    ).toHaveProperty("error");
  });
});

// --- Runnable entries, ADR-0023 ---------------------------------------------
//
// The server parses a proposal with `parseRunnableContent` and stores what it
// answers; the hook script reads the manifest's copy with its own. Each input
// runs through both, and both must answer the same content or the same error.

type ScriptRunnables = {
  parseRunnableContent: (input: unknown) => unknown;
  relativePathError: (relative: unknown, label: string) => string | null;
  outputsRefused: (repoRoot: string, outputs: string[]) => string[];
};

const script = (): Promise<ScriptRunnables> => import(SCRIPT);

const handoff: RunnableContentInput = {
  name: "handoff",
  event: "Stop",
  argv: ["bash", "./handoff.sh"],
};

describe("a runnable entry both sides read alike", () => {
  test.each([
    ["the defaults", handoff],
    [
      "every field set",
      {
        name: " transcript-upload ",
        event: "Stop",
        argv: ["valise", "import", "--session", "$TRANSCRIPT"],
        gates: {
          min_context_tokens: 120_000,
          every_turns: 10,
          cooldown_minutes: 30,
          git_repo_only: true,
          changed_since_last_run: true,
        },
        outputs: ["HANDOFF.md", ".git/valise/state", "HANDOFF.md"],
        timeout_seconds: 1800,
        daily_cap_usd: 0.1234567,
        max_runs_per_day: 500,
      },
    ],
    [
      "false boolean gates and an undefined gate",
      {
        ...handoff,
        event: "SessionEnd",
        gates: {
          git_repo_only: false,
          changed_since_last_run: false,
          cooldown_minutes: undefined,
        },
      },
    ],
    ["a zero cap", { ...handoff, daily_cap_usd: 0 }],
    ["an unsorted list of outputs", { ...handoff, outputs: ["b/c", "a", "b"] }],
    ["a bad name", { ...handoff, name: "Hand_off" }],
    ["a name too long", { ...handoff, name: "a".repeat(65) }],
    ["a shipped entry's id", { ...handoff, name: "capture-nudge" }],
    ["a custom entry's id", { ...handoff, name: "custom-3" }],
    ["a text-only event", { ...handoff, event: "PostToolUseFailure" }],
    ["no argv", { ...handoff, argv: [] }],
    ["too many arguments", { ...handoff, argv: Array(33).fill("x") }],
    ["an argument too long", { ...handoff, argv: ["x", "y".repeat(1001)] }],
    ["a NUL in an argument", { ...handoff, argv: ["x", "a\u0000b"] }],
    ["a blank command", { ...handoff, argv: ["  ", "x"] }],
    ["an unknown gate", { ...handoff, gates: { every: 3 } }],
    ["a string boolean gate", { ...handoff, gates: { git_repo_only: "yes" } }],
    ["a zero gate", { ...handoff, gates: { cooldown_minutes: 0 } }],
    ["a fractional gate", { ...handoff, gates: { min_context_tokens: 1.5 } }],
    [
      "a cadence off Stop",
      { ...handoff, event: "SessionStart", gates: { every_turns: 2 } },
    ],
    [
      "too many outputs",
      { ...handoff, outputs: Array.from({ length: 21 }, (_, i) => `o${i}`) },
    ],
    ["an absolute output", { ...handoff, outputs: ["/etc/passwd"] }],
    ["a drive-letter output", { ...handoff, outputs: ["C:/x"] }],
    ["a parent segment", { ...handoff, outputs: ["a/../../b"] }],
    ["a dot segment", { ...handoff, outputs: ["./HANDOFF.md"] }],
    ["an empty segment", { ...handoff, outputs: ["a//b"] }],
    ["a trailing slash", { ...handoff, outputs: ["out/"] }],
    ["a backslash", { ...handoff, outputs: ["a\\b"] }],
    ["a control character", { ...handoff, outputs: ["a\nb"] }],
    ["an empty output", { ...handoff, outputs: [""] }],
    ["an output too long", { ...handoff, outputs: ["x".repeat(201)] }],
    [
      "the first bad output in sorted order",
      { ...handoff, outputs: ["z/../y", "/a"] },
    ],
    ["a zero timeout", { ...handoff, timeout_seconds: 0 }],
    ["a timeout past the limit", { ...handoff, timeout_seconds: 1801 }],
    ["a fractional timeout", { ...handoff, timeout_seconds: 1.5 }],
    ["a negative cap", { ...handoff, daily_cap_usd: -0.01 }],
    ["a cap past the limit", { ...handoff, daily_cap_usd: 20.01 }],
    ["an infinite cap", { ...handoff, daily_cap_usd: Infinity }],
    ["no runs a day", { ...handoff, max_runs_per_day: 0 }],
    ["too many runs a day", { ...handoff, max_runs_per_day: 501 }],
  ] as [string, RunnableContentInput][])("%s", async (_, input) => {
    const { parseRunnableContent: scriptParse } = await script();
    expect(scriptParse(input)).toEqual(parseRunnableContent(input));
  });

  test("a manifest entry reads as the content the server stored", async () => {
    const { parseRunnableContent: scriptParse } = await script();
    const stored = parseRunnableContent({
      ...handoff,
      gates: { min_context_tokens: 120_000, git_repo_only: true },
      outputs: ["HANDOFF.md"],
    });
    if ("error" in stored) throw new Error(stored.error);
    const manifestEntry = {
      ...stored.content,
      version_hash: "a".repeat(64),
      today: { cost_usd: 0.01, runs: 2 },
      files: [{ path: "handoff.sh", sha256: "b".repeat(64), size: 10 }],
    };
    expect(scriptParse(manifestEntry)).toEqual(stored);
  });

  test("the script refuses what the manifest should never carry", async () => {
    const { parseRunnableContent: scriptParse } = await script();
    for (const input of [
      null,
      [],
      { ...handoff, name: 7 },
      { ...handoff, argv: "bash" },
      { ...handoff, argv: ["bash", 1] },
      { ...handoff, gates: [] },
      { ...handoff, outputs: "HANDOFF.md" },
      { ...handoff, outputs: [1] },
      { ...handoff, daily_cap_usd: "0.5" },
    ]) {
      expect(scriptParse(input)).toHaveProperty("error");
    }
  });

  test.each([
    "HANDOFF.md",
    ".git/valise/state",
    "",
    "/abs",
    "a/./b",
    "a\u007fb",
    "x".repeat(200),
    "x".repeat(201),
  ])("the path %j is judged alike", async (relative) => {
    const { relativePathError: scriptPathError } = await script();
    expect(scriptPathError(relative, "path")).toBe(
      relativePathError(relative, "path"),
    );
  });
});

describe("outputs at run time", () => {
  const repo = mkdtempSync(path.join(tmpdir(), "valise-outputs-"));
  const run = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
  run("init", "-q");
  writeFileSync(
    path.join(repo, ".gitignore"),
    "HANDOFF.md\ncache/\ntracked.log\n",
  );
  writeFileSync(path.join(repo, "tracked.log"), "x");
  run("add", "-f", ".gitignore", "tracked.log");

  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  test("an ignored path or one under .git/ may be written", async () => {
    const { outputsRefused } = await script();
    expect(
      outputsRefused(repo, [
        "HANDOFF.md",
        "cache/handoff/state.json",
        ".git/valise/last-run",
      ]),
    ).toEqual([]);
  });

  test("a path git would track is refused, even one not there yet", async () => {
    const { outputsRefused } = await script();
    expect(
      outputsRefused(repo, ["HANDOFF.md", "README.md", "notes/new.md"]),
    ).toEqual(["README.md", "notes/new.md"]);
  });

  test("a tracked file is refused though .gitignore names it", async () => {
    const { outputsRefused } = await script();
    expect(outputsRefused(repo, ["tracked.log", ".gitignore"])).toEqual([
      "tracked.log",
      ".gitignore",
    ]);
  });

  test("the repository itself is never an output", async () => {
    const { outputsRefused } = await script();
    expect(outputsRefused(repo, [".git", ".git/x"])).toEqual([".git"]);
  });

  test("outside a repository, every path outside .git/ is refused", async () => {
    const { outputsRefused } = await script();
    const bare = mkdtempSync(path.join(tmpdir(), "valise-no-repo-"));
    try {
      expect(outputsRefused(bare, ["HANDOFF.md", ".git/x"])).toEqual([
        "HANDOFF.md",
      ]);
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });
});
