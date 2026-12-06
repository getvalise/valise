import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { fakeClaude, HANDOFF_SCRIPT, transcript } from "./handoff-fixtures";

/**
 * The runner for runnable hook entries (ADR-0023, "The runner"), off the
 * network: a fake Valise answers the manifest, the signed file URLs and the
 * run reports; a scratch repository is where entries run.
 */

const SCRIPTS = path.resolve(__dirname, "../../clients/valise/scripts");
const RUNNER = path.join(SCRIPTS, "valise-runner.mjs");
const HOOK = path.join(SCRIPTS, "valise-hook.mjs");
const scratch = mkdtempSync(path.join(tmpdir(), "valise-runner-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

type Runner = {
  evaluate: (input: {
    manifest: unknown;
    event: string;
    payload: unknown;
    turn: number | null;
    now?: number;
  }) => { name: string; due: boolean; gate?: string }[];
  contextTokens: (file: string) => number | null;
  trackedChanges: (before: string, after: string) => string[];
};
const runner = (): Promise<Runner> => import(RUNNER);

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const VERSION = "a".repeat(64);

type Entry = {
  name: string;
  event: string;
  argv: string[];
  gates?: Record<string, unknown>;
  outputs?: string[];
  timeout_seconds?: number;
  daily_cap_usd?: number;
  max_runs_per_day?: number;
  today?: { cost_usd: number; runs: number };
  files?: Record<string, string>;
};

/** A Valise that serves `entries` and keeps every run report it is sent. */
async function fakeValise() {
  const state = {
    entries: [] as Entry[],
    manifestStatus: 200,
    runsStatus: 200,
    corrupt: false,
    reports: [] as Record<string, unknown>[],
    manifestCalls: 0,
    refreshes: [] as Record<string, string>[],
  };
  const blobs = new Map<string, string>();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://fake");
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/mcp/hooks/manifest") {
      state.manifestCalls += 1;
      if (req.headers.authorization !== "Bearer t") return json(401, {});
      if (state.manifestStatus !== 200) return json(state.manifestStatus, {});
      return json(200, {
        generated_at: 1,
        entries: state.entries.map(({ files = {}, today, ...content }) => ({
          version_hash: VERSION,
          gates: {},
          outputs: [],
          timeout_seconds: 600,
          daily_cap_usd: 0.5,
          max_runs_per_day: 20,
          ...content,
          today: today ?? { cost_usd: 0, runs: 0 },
          files: Object.entries(files).map(([file, body]) => {
            const id = sha(`${content.name}:${file}`);
            blobs.set(id, state.corrupt ? `${body}tampered` : body);
            return {
              path: file,
              sha256: sha(body),
              size: Buffer.byteLength(body),
              url: `${origin}/hook-files/${id}?signature=s`,
              expires_at: 0,
            };
          }),
        })),
      });
    }
    if (url.pathname.startsWith("/hook-files/")) {
      const body = blobs.get(url.pathname.split("/").pop() ?? "");
      if (body === undefined) return json(404, {});
      res.writeHead(200);
      return res.end(body);
    }
    if (url.pathname === "/token" && req.method === "POST") {
      // The OAuth refresh the Valise CLI makes for an expiring access token.
      let raw = "";
      req.on("data", (chunk) => {
        raw += chunk;
      });
      req.on("end", () => {
        state.refreshes.push(Object.fromEntries(new URLSearchParams(raw)));
        json(200, {
          access_token: "t",
          refresh_token: "r2",
          token_type: "bearer",
          expires_in: 3600,
          scope: "search:read transcripts:write transcripts:read hooks:exec",
        });
      });
      return;
    }
    if (url.pathname === "/mcp/hooks/runs" && req.method === "POST") {
      let raw = "";
      req.on("data", (chunk) => {
        raw += chunk;
      });
      req.on("end", () => {
        if (state.runsStatus !== 200) return json(state.runsStatus, {});
        state.reports.push(JSON.parse(raw));
        json(200, { recorded: true, suspended: false });
      });
      return;
    }
    json(404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const origin = `http://127.0.0.1:${port}`;
  return { origin, state, close: () => server.close() };
}

let valise: Awaited<ReturnType<typeof fakeValise>>;
let cache: string;
let repo: string;
let env: Record<string, string | undefined>;

function git(...args: string[]) {
  execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
}

beforeEach(async () => {
  valise = await fakeValise();
  const dir = mkdtempSync(path.join(scratch, "case-"));
  cache = path.join(dir, "cache");
  repo = path.join(dir, "repo");
  mkdirSync(repo);
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(path.join(repo, ".gitignore"), "HANDOFF.md\n");
  writeFileSync(path.join(repo, "README.md"), "readme\n");
  git("add", ".");
  git("commit", "-qm", "init");
  env = {
    ...process.env,
    HOME: dir,
    VALISE_HOOKS_CACHE: cache,
    VALISE_TOKEN: "t",
    VALISE_ORIGIN: valise.origin,
    VALISE_CONFIG: path.join(dir, "no-config.json"),
    VALISE_HOOK_RUN: "",
  };
  process.env.VALISE_HOOKS_CACHE = cache;
});

afterEach(() => {
  valise.close();
  delete process.env.VALISE_HOOKS_CACHE;
});

function node(
  script: string,
  args: string[],
  input = "",
  extraEnv: Record<string, string | undefined> = {},
): Promise<{ code: number; stdout: string; stderr: string; ms: number }> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [script, ...args],
      { env: { ...env, ...extraEnv } as NodeJS.ProcessEnv },
      (error, stdout, stderr) =>
        resolve({
          code: error ? Number(error.code ?? 1) : 0,
          stdout,
          stderr,
          ms: Date.now() - started,
        }),
    );
    child.stdin?.end(input);
  });
}

const sync = () => node(RUNNER, ["sync"]);
const manifest = () =>
  JSON.parse(readFileSync(path.join(cache, "manifest.json"), "utf8"));
const runsLog = () => {
  try {
    return readFileSync(path.join(cache, "runs.log"), "utf8");
  } catch {
    return "";
  }
};

function payloadFile(payload: object) {
  const file = path.join(cache, `payload-${Date.now()}.json`);
  mkdirSync(cache, { recursive: true });
  writeFileSync(file, JSON.stringify(payload));
  return file;
}

const run = (name: string, payload: object = { cwd: repo, session_id: "s1" }) =>
  node(RUNNER, ["run", name, VERSION, payloadFile(payload)]);

const WRITE_HANDOFF = [
  "payload=$(cat)",
  'printf "%s %s\\n%s\\n" "$VALISE_HOOK_RUN" "$VALISE_HOOK_ENTRY" "$payload" > HANDOFF.md',
  'printf \'{"cost_usd":0.0042,"result":"HANDOFF.md written"}\' > "$VALISE_HOOK_REPORT"',
].join("\n");

const handoff = (overrides: Partial<Entry> = {}): Entry => ({
  name: "handoff",
  event: "Stop",
  argv: ["sh", "./handoff.sh"],
  outputs: ["HANDOFF.md"],
  files: { "handoff.sh": WRITE_HANDOFF },
  ...overrides,
});

async function until<T>(read: () => T | undefined, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe("sync", () => {
  test("caches each file once under its hash, executable, and writes the manifest", async () => {
    valise.state.entries = [handoff()];
    await sync();
    const cached = manifest();
    expect(cached.entries).toHaveLength(1);
    const [file] = cached.entries[0].files;
    expect(file.local).toBe(path.join(cache, sha(WRITE_HANDOFF), "handoff.sh"));
    expect(readFileSync(file.local, "utf8")).toBe(WRITE_HANDOFF);
    expect(statSync(file.local).mode & 0o111).not.toBe(0);
    expect(cached.entries[0]).toMatchObject({
      name: "handoff",
      event: "Stop",
      gates: {},
      timeout_seconds: 600,
    });
  });

  test("leaves out an entry whose file does not match its hash", async () => {
    valise.state.entries = [handoff()];
    valise.state.corrupt = true;
    await sync();
    expect(manifest().entries).toEqual([]);
    expect(runsLog()).toContain("does not match its sha256");
    expect(readdirSync(cache).some((name) => /^[0-9a-f]{64}$/.test(name))).toBe(
      false,
    );
  });

  test("leaves out an entry the content rules refuse", async () => {
    valise.state.entries = [
      handoff({ outputs: ["../escape"] }),
      handoff({ name: "ok" }),
    ];
    await sync();
    expect(manifest().entries.map((e: Entry) => e.name)).toEqual(["ok"]);
    expect(runsLog()).toContain('entry "handoff" left out');
  });

  test("forgets the cached manifest when Valise refuses the sign-in", async () => {
    valise.state.entries = [handoff()];
    await sync();
    valise.state.manifestStatus = 403;
    await sync();
    expect(existsSync(path.join(cache, "manifest.json"))).toBe(false);
    expect(runsLog()).toContain("hooks:exec");
  });

  test("keeps the cached manifest when Valise is down", async () => {
    valise.state.entries = [handoff()];
    await sync();
    valise.state.manifestStatus = 503;
    await sync();
    expect(manifest().entries).toHaveLength(1);
  });
});

describe("credentials", () => {
  // ADR-0023, "Credentials on each kind of machine": without VALISE_TOKEN the
  // runner asks the real Valise CLI on PATH for a token, so OAuth refresh
  // lives in the CLI alone.
  const CLI = path.resolve(__dirname, "../../clients/valise-cli/valise.mjs");
  const ALL = "search:read transcripts:write transcripts:read hooks:exec";

  /** A signed-in CLI home and a PATH whose `valise` is the real CLI. */
  function signedIn(auth: Record<string, unknown>) {
    const home = path.join(cache, "..", "cli");
    mkdirSync(home, { recursive: true });
    writeFileSync(
      path.join(home, "cli.json"),
      JSON.stringify({
        origin: valise.origin,
        device: "laptop",
        auth: {
          client_id: "c",
          refresh_token: "r",
          access_token: "t",
          expires_at: Date.now() + 3_600_000,
          scope: ALL,
          ...auth,
        },
      }),
    );
    const bin = path.join(cache, "..", "bin");
    mkdirSync(bin, { recursive: true });
    if (!existsSync(path.join(bin, "valise")))
      symlinkSync(CLI, path.join(bin, "valise"));
    return {
      VALISE_TOKEN: undefined,
      VALISE_ORIGIN: undefined,
      VALISE_CLI: undefined,
      VALISE_HOME: home,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    };
  }
  const cliJson = () =>
    JSON.parse(readFileSync(path.join(cache, "..", "cli", "cli.json"), "utf8"));

  test("without VALISE_TOKEN, syncs with the token of the valise CLI on PATH", async () => {
    valise.state.entries = [handoff()];
    await node(RUNNER, ["sync"], "", signedIn({}));
    expect(valise.state.manifestCalls).toBe(1);
    expect(manifest()).toMatchObject({ origin: valise.origin });
    expect(manifest().entries).toHaveLength(1);
    expect(valise.state.refreshes).toEqual([]);
  });

  test("the CLI refreshes an expiring token first and keeps the new one", async () => {
    valise.state.entries = [handoff()];
    await node(
      RUNNER,
      ["sync"],
      "",
      signedIn({ access_token: "stale", expires_at: Date.now() }),
    );
    expect(valise.state.refreshes).toEqual([
      expect.objectContaining({
        grant_type: "refresh_token",
        refresh_token: "r",
      }),
    ]);
    expect(manifest().entries).toHaveLength(1);
    expect(cliJson().auth).toMatchObject({
      access_token: "t",
      refresh_token: "r2",
    });
  });

  test("with no valise on PATH, uses the engine inside Valise.app", async () => {
    // ADR-0027: stock macOS has no ~/.local/bin on PATH, so a person with
    // only the Mac app installed has its engine and nothing on PATH.
    valise.state.entries = [handoff()];
    const home = path.join(cache, "..");
    const resources = path.join(
      home,
      "Applications/Valise.app/Contents/Resources",
    );
    mkdirSync(resources, { recursive: true });
    symlinkSync(CLI, path.join(resources, "valise"));
    const nodeOnly = path.join(home, "node-only");
    mkdirSync(nodeOnly);
    symlinkSync(process.execPath, path.join(nodeOnly, "node"));
    await node(RUNNER, ["sync"], "", {
      ...signedIn({}),
      PATH: [nodeOnly, "/usr/bin", "/bin"].join(path.delimiter),
    });
    expect(manifest().entries).toHaveLength(1);
  });

  test("a run reports under the CLI's device name", async () => {
    valise.state.entries = [handoff()];
    const cliEnv = signedIn({});
    await node(RUNNER, ["sync"], "", cliEnv);
    const result = await node(
      RUNNER,
      ["run", "handoff", VERSION, payloadFile({ cwd: repo, session_id: "s1" })],
      "",
      cliEnv,
    );
    expect(result.code).toBe(0);
    expect(valise.state.reports).toEqual([
      expect.objectContaining({
        name: "handoff",
        machine: "laptop",
        outcome: "ok",
      }),
    ]);
  });

  test("a sign-in from before hooks:exec fetches nothing and says to log in again", async () => {
    valise.state.entries = [handoff()];
    await node(
      RUNNER,
      ["sync"],
      "",
      signedIn({ scope: "search:read transcripts:write transcripts:read" }),
    );
    expect(valise.state.manifestCalls).toBe(0);
    expect(existsSync(path.join(cache, "manifest.json"))).toBe(false);
    expect(runsLog()).toContain("valise login");
  });

  test("VALISE_TOKEN comes first, so a cloud VM needs no CLI", async () => {
    valise.state.entries = [handoff()];
    await node(RUNNER, ["sync"], "", {
      ...signedIn({ access_token: "not-this-one" }),
      VALISE_TOKEN: "t",
      VALISE_ORIGIN: valise.origin,
    });
    expect(valise.state.manifestCalls).toBe(1);
    expect(manifest().entries).toHaveLength(1);
  });
});

describe("the standard handoff entry", () => {
  // ADR-0023, amendment of 2026-11-30: the entry the console proposes,
  // synced from the manifest and run by the runner end to end, with a
  // stand-in claude on PATH.
  const standard = (): Entry => ({
    name: "handoff",
    event: "Stop",
    argv: ["node", "./handoff.mjs"],
    gates: {
      min_context_tokens: 120000,
      changed_since_last_run: true,
      git_repo_only: true,
    },
    outputs: ["HANDOFF.md"],
    timeout_seconds: 300,
    files: { "handoff.mjs": readFileSync(HANDOFF_SCRIPT, "utf8") },
  });

  test("syncs, writes HANDOFF.md and reports its cost; on a cloud VM it reports the note instead", async () => {
    valise.state.entries = [standard()];
    await sync();
    expect(manifest().entries.map((entry: Entry) => entry.name)).toEqual([
      "handoff",
    ]);
    const bin = fakeClaude(path.dirname(repo));
    const stop = {
      cwd: repo,
      session_id: "1a2b3c4d-0000-4000-8000-000000000000",
      transcript_path: transcript(path.dirname(repo)),
      hook_event_name: "Stop",
    };
    const runWith = (env: Record<string, string>) =>
      node(RUNNER, ["run", "handoff", VERSION, payloadFile(stop)], "", {
        PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        FAKE_CLAUDE_LOG: path.join(path.dirname(repo), "claude.json"),
        ...env,
      });

    expect((await runWith({ CLAUDE_CODE_REMOTE: "" })).code).toBe(0);
    const note = readFileSync(path.join(repo, "HANDOFF.md"), "utf8");
    expect(note).toContain("Next: npm test");
    expect(valise.state.reports[0]).toMatchObject({
      name: "handoff",
      outcome: "ok",
      cost_usd: 0.0042,
      result: expect.stringMatching(/^HANDOFF\.md written, \d+ lines$/),
    });

    rmSync(path.join(repo, "HANDOFF.md"));
    // changed_since_last_run: nothing changed, so nothing runs.
    expect((await runWith({ CLAUDE_CODE_REMOTE: "true" })).code).toBe(0);
    expect(valise.state.reports).toHaveLength(1);
    writeFileSync(path.join(repo, "notes.txt"), "new work\n");
    expect((await runWith({ CLAUDE_CODE_REMOTE: "true" })).code).toBe(0);
    expect(existsSync(path.join(repo, "HANDOFF.md"))).toBe(false);
    expect(valise.state.reports[1]).toMatchObject({
      outcome: "ok",
      cost_usd: 0.0042,
      result: expect.stringContaining("Next: npm test"),
    });
  });

  test("is refused before it runs where git would track HANDOFF.md", async () => {
    writeFileSync(path.join(repo, ".gitignore"), "");
    valise.state.entries = [standard()];
    await sync();
    const bin = fakeClaude(path.dirname(repo));
    await node(
      RUNNER,
      [
        "run",
        "handoff",
        VERSION,
        payloadFile({
          cwd: repo,
          session_id: "s1",
          transcript_path: transcript(path.dirname(repo)),
        }),
      ],
      "",
      {
        PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        FAKE_CLAUDE_LOG: path.join(path.dirname(repo), "claude.json"),
      },
    );
    expect(existsSync(path.join(path.dirname(repo), "claude.json"))).toBe(
      false,
    );
    expect(valise.state.reports[0]).toMatchObject({
      outcome: "failed",
      result: expect.stringContaining("HANDOFF.md"),
    });
  });
});

describe("a run", () => {
  test("runs argv in the repo root with the payload, then reports cost and result", async () => {
    valise.state.entries = [handoff()];
    await sync();
    const result = await run("handoff", {
      cwd: path.join(repo),
      session_id: "s1",
      hook_event_name: "Stop",
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("");
    const written = readFileSync(path.join(repo, "HANDOFF.md"), "utf8");
    expect(written).toContain("1 handoff");
    expect(written).toContain('"session_id":"s1"');
    expect(valise.state.reports).toHaveLength(1);
    expect(valise.state.reports[0]).toMatchObject({
      name: "handoff",
      version_hash: VERSION,
      session: "s1",
      outcome: "ok",
      cost_usd: 0.0042,
      result: "HANDOFF.md written",
      repo: "repo",
    });
  });

  test("a changed tracked file is a violation", async () => {
    valise.state.entries = [
      handoff({ files: { "handoff.sh": "echo more >> README.md" } }),
    ];
    await sync();
    await run("handoff");
    expect(valise.state.reports[0]).toMatchObject({
      outcome: "violation",
      result: "changed tracked files: README.md",
    });
  });

  test("an output git would track is refused before anything runs", async () => {
    valise.state.entries = [handoff({ outputs: ["HANDOFF.md", "notes.md"] })];
    await sync();
    await run("handoff");
    expect(existsSync(path.join(repo, "HANDOFF.md"))).toBe(false);
    expect(valise.state.reports[0]).toMatchObject({ outcome: "failed" });
    expect(valise.state.reports[0].result).toContain("notes.md");
  });

  test("a run past its timeout is killed with its children", async () => {
    valise.state.entries = [
      handoff({
        timeout_seconds: 1,
        files: { "handoff.sh": "sleep 30 & sleep 30\n" },
      }),
    ];
    await sync();
    const result = await run("handoff");
    expect(result.ms).toBeLessThan(15_000);
    expect(valise.state.reports[0]).toMatchObject({ outcome: "timeout" });
  });

  test("a failing command reports its exit and the end of its stderr", async () => {
    valise.state.entries = [
      handoff({ files: { "handoff.sh": "echo broken >&2\nexit 3\n" } }),
    ];
    await sync();
    await run("handoff");
    expect(valise.state.reports[0]).toMatchObject({
      outcome: "failed",
      result: "exited 3: broken",
    });
  });

  test("git gates and the lock skip a run without a report", async () => {
    valise.state.entries = [
      handoff({ gates: { git_repo_only: true, changed_since_last_run: true } }),
    ];
    await sync();
    const outside = mkdtempSync(path.join(scratch, "no-repo-"));
    await run("handoff", { cwd: outside });
    expect(valise.state.reports).toHaveLength(0);

    await run("handoff");
    expect(valise.state.reports).toHaveLength(1);
    // Nothing changed in the repo since: not again.
    await run("handoff");
    expect(valise.state.reports).toHaveLength(1);
    writeFileSync(path.join(repo, "README.md"), "edited\n");
    await run("handoff");
    expect(valise.state.reports).toHaveLength(2);

    // A finished run gives its lock back.
    expect(readdirSync(path.join(cache, "locks"))).toEqual([]);

    // While one run of an entry holds the repo's lock, a second does not start.
    const before = valise.state.reports.length;
    valise.state.entries = [
      handoff({ name: "slow", files: { "handoff.sh": "sleep 4\n" } }),
    ];
    await sync();
    const first = run("slow");
    await until(() =>
      readdirSync(path.join(cache, "locks")).length ? true : undefined,
    );
    await run("slow");
    await first;
    expect(valise.state.reports.length - before).toBe(1);
  });

  test("a report Valise cannot take waits in the outbox for the next sync", async () => {
    valise.state.entries = [handoff()];
    await sync();
    valise.state.runsStatus = 503;
    await run("handoff");
    expect(readdirSync(path.join(cache, "outbox"))).toHaveLength(1);
    valise.state.runsStatus = 200;
    await sync();
    expect(valise.state.reports).toHaveLength(1);
    expect(readdirSync(path.join(cache, "outbox"))).toHaveLength(0);
  });
});

describe("gates read from files", () => {
  const base = (entry: Partial<Entry>, extra: object = {}) => ({
    day: new Date().toISOString().slice(0, 10),
    synced_at: Date.now() - 1000,
    entries: [
      {
        version_hash: VERSION,
        name: "handoff",
        event: "Stop",
        argv: ["true"],
        gates: {},
        outputs: [],
        timeout_seconds: 600,
        daily_cap_usd: 0.5,
        max_runs_per_day: 20,
        today: { cost_usd: 0, runs: 0 },
        files: [],
        ...entry,
      },
    ],
    ...extra,
  });

  test("each gate says why an entry is not due", async () => {
    const { evaluate } = await runner();
    const payload = { cwd: repo };
    const gate = (entry: Partial<Entry>, turn: number | null = 1) =>
      evaluate({ manifest: base(entry), event: "Stop", payload, turn })[0];

    expect(gate({})).toMatchObject({ due: true });
    expect(gate({ event: "SessionEnd" })).toBeUndefined();
    expect(gate({ gates: { every_turns: 3 } }, 2)).toMatchObject({
      gate: "every_turns",
    });
    expect(gate({ gates: { every_turns: 3 } }, 6)).toMatchObject({ due: true });
    expect(gate({ today: { cost_usd: 0, runs: 20 } })).toMatchObject({
      gate: "max_runs_per_day",
    });
    expect(gate({ today: { cost_usd: 0.5, runs: 1 } })).toMatchObject({
      gate: "daily_cap_usd",
    });
    expect(
      gate({ daily_cap_usd: 0, today: { cost_usd: 0, runs: 1 } }),
    ).toMatchObject({ due: true });
    expect(gate({ gates: { min_context_tokens: 1 } })).toMatchObject({
      gate: "min_context_tokens",
    });
    expect(gate({ argv: [] })).toMatchObject({ gate: "invalid" });
  });

  test("yesterday's manifest figures do not count today", async () => {
    const { evaluate } = await runner();
    const manifest = base(
      { today: { cost_usd: 9, runs: 99 } },
      { day: "2000-01-01" },
    );
    expect(
      evaluate({ manifest, event: "Stop", payload: { cwd: repo }, turn: 1 })[0],
    ).toMatchObject({ due: true });
  });

  test("context tokens come from the transcript's latest model call", async () => {
    const { contextTokens } = await runner();
    const claude = path.join(scratch, `claude-${Date.now()}.jsonl`);
    writeFileSync(
      claude,
      [
        { type: "assistant", message: { usage: { input_tokens: 5 } } },
        {
          type: "assistant",
          message: {
            usage: {
              input_tokens: 10,
              cache_creation_input_tokens: 200,
              cache_read_input_tokens: 130_000,
            },
          },
        },
        { type: "user", message: { content: "hi" } },
      ]
        .map((row) => JSON.stringify(row))
        .join("\n"),
    );
    expect(contextTokens(claude)).toBe(130_210);
    const codex = path.join(scratch, `codex-${Date.now()}.jsonl`);
    writeFileSync(
      codex,
      JSON.stringify({
        type: "event_msg",
        payload: {
          type: "token_count",
          info: { last_token_usage: { input_tokens: 42_000 } },
        },
      }),
    );
    expect(contextTokens(codex)).toBe(42_000);
    expect(contextTokens(path.join(scratch, "missing.jsonl"))).toBeNull();
  });

  test("a cooldown counts from the last run in the same repo", async () => {
    valise.state.entries = [handoff({ gates: { cooldown_minutes: 30 } })];
    await sync();
    const { evaluate } = await runner();
    const due = () =>
      evaluate({
        manifest: manifest(),
        event: "Stop",
        payload: { cwd: path.join(repo) },
        turn: 1,
      })[0];
    expect(due()).toMatchObject({ due: true });
    await run("handoff");
    expect(due()).toMatchObject({ gate: "cooldown_minutes" });
    const other = mkdtempSync(path.join(scratch, "other-"));
    expect(
      evaluate({
        manifest: manifest(),
        event: "Stop",
        payload: { cwd: other },
        turn: 1,
      })[0],
    ).toMatchObject({ due: true });
  });

  test("runs this machine started since the sync count toward the cap", async () => {
    valise.state.entries = [handoff({ max_runs_per_day: 1 })];
    await sync();
    await run("handoff");
    const { evaluate } = await runner();
    expect(
      evaluate({
        manifest: manifest(),
        event: "Stop",
        payload: { cwd: repo },
        turn: 1,
      })[0],
    ).toMatchObject({ gate: "max_runs_per_day" });
  });

  test("the hook looks for the manifest where the runner writes it", async () => {
    const { cacheRoot } = (await import(RUNNER)) as { cacheRoot: () => string };
    const { runnerManifestPath } = (await import(HOOK)) as {
      runnerManifestPath: () => string;
    };
    const saved = { ...process.env };
    try {
      for (const vars of [
        { VALISE_HOOKS_CACHE: "/x/cache" },
        { VALISE_HOOKS_CACHE: "", XDG_CACHE_HOME: "/x/xdg" },
        { VALISE_HOOKS_CACHE: "", XDG_CACHE_HOME: "" },
      ]) {
        Object.assign(process.env, vars);
        expect(runnerManifestPath()).toBe(
          path.join(cacheRoot(), "manifest.json"),
        );
      }
    } finally {
      process.env = saved;
    }
  });

  test("a rename in git status names the new path", async () => {
    const { trackedChanges } = await runner();
    expect(trackedChanges("", "R  b.md\0a.md\0 M c.md\0")).toEqual([
      "b.md",
      "c.md",
    ]);
    expect(trackedChanges(" M c.md\0", " M c.md\0")).toEqual([]);
  });
});

describe("the hook", () => {
  const stop = (extra: object = {}) =>
    JSON.stringify({
      hook_event_name: "Stop",
      session_id: `s-${Date.now()}`,
      cwd: repo,
      transcript_path: path.join(scratch, "none.jsonl"),
      ...extra,
    });

  test("Stop spawns a due entry detached and prints only the text entries", async () => {
    valise.state.entries = [handoff()];
    await sync();
    const result = await node(HOOK, [], stop());
    expect(result.code).toBe(0);
    // capture-nudge fires on the first turn; nothing of the runnable entry shows.
    const output = JSON.parse(result.stdout);
    expect(output.decision).toBe("block");
    expect(output.reason).not.toContain("handoff");
    expect(result.stderr).toBe("");
    const report = await until(() => valise.state.reports[0]);
    expect(report).toMatchObject({ name: "handoff", outcome: "ok" });
  });

  test("a broken text config does not stop an approved entry", async () => {
    valise.state.entries = [handoff()];
    await sync();
    writeFileSync(env.VALISE_CONFIG as string, "{");
    const result = await node(HOOK, [], stop());
    expect(result.code).toBe(1);
    await until(() => valise.state.reports[0]);
  });

  test("SessionStart syncs in the background; SessionEnd runs its entries", async () => {
    valise.state.entries = [handoff({ event: "SessionEnd" })];
    const start = await node(
      HOOK,
      [],
      JSON.stringify({
        hook_event_name: "SessionStart",
        source: "startup",
        cwd: repo,
      }),
    );
    expect(start.code).toBe(0);
    await until(() =>
      existsSync(path.join(cache, "manifest.json")) ? true : undefined,
    );
    const end = await node(
      HOOK,
      [],
      JSON.stringify({
        hook_event_name: "SessionEnd",
        session_id: "e1",
        cwd: repo,
      }),
    );
    expect(end).toMatchObject({ code: 0, stdout: "", stderr: "" });
    expect(await until(() => valise.state.reports[0])).toMatchObject({
      session: "e1",
      outcome: "ok",
    });
  });

  test("compaction neither syncs nor runs", async () => {
    await node(
      HOOK,
      [],
      JSON.stringify({
        hook_event_name: "SessionStart",
        source: "compact",
        cwd: repo,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(valise.state.manifestCalls).toBe(0);
  });

  test("inside a hook's own run, the hook does nothing at all", async () => {
    valise.state.entries = [handoff()];
    await sync();
    for (const event of ["SessionStart", "Stop", "SessionEnd"]) {
      const result = await node(
        HOOK,
        [],
        stop({ hook_event_name: event, source: "startup" }),
        { VALISE_HOOK_RUN: "1" },
      );
      expect(result).toMatchObject({ code: 0, stdout: "", stderr: "" });
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(valise.state.reports).toHaveLength(0);
    expect(valise.state.manifestCalls).toBe(1);
  });
});
