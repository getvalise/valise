import { execFile } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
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

/**
 * The standard transcript upload entry (ADR-0023, amendment of 2026-11-30):
 * the committed bundle is current, and run as the hook runner runs it, it
 * sends a Claude Code transcript to a stand-in Valise with the CLI's resume
 * handshake, only where VALISE_TOKEN is set.
 */

const ROOT = path.resolve(__dirname, "../..");
// Plain .mjs modules without declarations, typed here at the point of use.
const SYNC_MODULE = path.join(ROOT, "clients/valise-cli/sync.mjs");
const BUILD_MODULE = path.join(ROOT, "scripts/build-standard-hooks.mjs");
const { turnHash } = (await import(SYNC_MODULE)) as {
  turnHash: (turn: Turn) => string;
};
const { BUNDLES, bundle } = (await import(BUILD_MODULE)) as {
  BUNDLES: { source: string; out: string }[];
  bundle: (entry: { source: string; out: string }) => Promise<string>;
};
const SCRIPT = path.join(ROOT, "app/hooks/standard/transcript-upload.mjs");
const scratch = mkdtempSync(path.join(tmpdir(), "valise-upload-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

type Turn = { kind: string; tool_name?: string | null; text: string };

/** A Valise that keeps turns per session and answers the resume handshake. */
async function fakeValise() {
  const held = new Map<string, Turn[]>();
  const requests: { method: string; body?: Record<string, unknown> }[] = [];
  const state = { status: 200 };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://fake");
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname !== "/mcp/transcripts") return json(404, {});
    if (req.headers.authorization !== "Bearer t") return json(401, {});
    if (state.status !== 200) return json(state.status, { error: "refused" });
    if (req.method === "GET") {
      requests.push({ method: "GET" });
      const turns = held.get(url.searchParams.get("session") ?? "");
      if (!turns) return json(404, {});
      return json(200, {
        turn_count: turns.length,
        hashes: turns.map(turnHash),
      });
    }
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      const body = JSON.parse(raw);
      requests.push({ method: "POST", body });
      const turns = held.get(body.session_id) ?? [];
      if (body.from !== turns.length && !body.replace)
        return json(409, { hashes: turns.map(turnHash) });
      held.set(body.session_id, [...turns.slice(0, body.from), ...body.turns]);
      json(200, { appended: body.turns.length });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return {
    origin: `http://127.0.0.1:${port}`,
    held,
    requests,
    state,
    close: () => server.close(),
  };
}

let valise: Awaited<ReturnType<typeof fakeValise>>;
let dir: string;
let transcript: string;
const SESSION = "5e5c7c1a-0000-4000-8000-000000000001";

function line(i: number, role: "user" | "assistant") {
  return JSON.stringify({
    type: role,
    sessionId: SESSION,
    cwd: dir,
    gitBranch: "cloud-vm",
    timestamp: `2026-11-30T10:00:${String(i).padStart(2, "0")}Z`,
    message:
      role === "user"
        ? { role, content: `question ${i}` }
        : {
            role,
            model: "claude-test",
            content: [{ type: "text", text: `answer ${i}` }],
          },
  });
}

beforeEach(async () => {
  valise = await fakeValise();
  dir = mkdtempSync(path.join(scratch, "case-"));
  mkdirSync(path.join(dir, "repo"));
  transcript = path.join(dir, "session.jsonl");
  writeFileSync(
    transcript,
    `${[line(1, "user"), line(2, "assistant")].join("\n")}\n`,
  );
});
afterEach(() => valise.close());

function run(env: Record<string, string | undefined> = {}) {
  const reportFile = path.join(dir, `report-${Math.random()}.json`);
  return new Promise<{ code: number; stderr: string; report: unknown }>(
    (resolve) => {
      const child = execFile(
        process.execPath,
        [SCRIPT],
        {
          cwd: dir,
          env: {
            ...process.env,
            VALISE_HOOK_RUN: "1",
            VALISE_HOOK_REPORT: reportFile,
            VALISE_TOKEN: "t",
            VALISE_ORIGIN: valise.origin,
            VALISE_DEVICE: "cloud-vm-7",
            ...env,
          } as NodeJS.ProcessEnv,
        },
        (error, _stdout, stderr) =>
          resolve({
            code: error ? Number(error.code ?? 1) : 0,
            stderr,
            report: existsSync(reportFile)
              ? JSON.parse(readFileSync(reportFile, "utf8"))
              : null,
          }),
      );
      child.stdin?.end(
        JSON.stringify({
          session_id: SESSION,
          transcript_path: transcript,
          cwd: dir,
          hook_event_name: "Stop",
        }),
      );
    },
  );
}

describe("the bundle", () => {
  test("is what a fresh build of its source produces", async () => {
    for (const entry of BUNDLES) {
      expect(readFileSync(path.join(ROOT, entry.out), "utf8")).toBe(
        await bundle(entry),
      );
    }
  });
});

describe("on a cloud VM", () => {
  test("sends the session once, then only what is new", async () => {
    const first = await run();
    expect(first).toMatchObject({
      code: 0,
      report: { result: "2 new turns sent (2 in Valise)" },
    });
    const post = valise.requests.find((request) => request.method === "POST");
    expect(post?.body).toMatchObject({
      client: "claude-code",
      device: "cloud-vm-7",
      session_id: SESSION,
      git_branch: "cloud-vm",
      model: "claude-test",
      from: 0,
    });
    expect(valise.held.get(SESSION)?.map((turn) => turn.text)).toEqual([
      "question 1",
      "answer 2",
    ]);

    expect((await run()).report).toEqual({
      result: "held already (2 turns in Valise)",
    });

    appendFileSync(transcript, `${line(3, "user")}\n`);
    expect((await run()).report).toEqual({
      result: "1 new turn sent (3 in Valise)",
    });
    expect(valise.held.get(SESSION)).toHaveLength(3);
  });

  test("fails with the reason when Valise refuses", async () => {
    valise.state.status = 403;
    const result = await run();
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("transcript upload failed");
    expect(result.report).toBeNull();
  });
});

describe("on a laptop", () => {
  test("does nothing without VALISE_TOKEN: valise watch sends sessions there", async () => {
    const result = await run({ VALISE_TOKEN: undefined });
    expect(result).toEqual({ code: 0, stderr: "", report: null });
    expect(valise.requests).toEqual([]);
  });
});
