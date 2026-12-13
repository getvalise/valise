import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

/**
 * The Valise CLI's pure parts and its proxy, off the network: the distillers
 * over each client's record shapes, the resume handshake against a fake
 * server, the config file's mode, and the proxy forwarding a streamed
 * response while sending the session's turns on the side.
 */

const cli = (file: string) => import(`../../clients/valise-cli/${file}`);

describe("distillation", () => {
  it("keeps human, assistant, tool calls and tool errors from a Claude Code transcript", async () => {
    const { distillClaudeCode } = await cli("distill.mjs");
    const lines = [
      { type: "mode", sessionId: "s1" },
      {
        type: "user",
        sessionId: "s1",
        cwd: "/w/valise",
        gitBranch: "main",
        timestamp: "2026-11-05T10:00:00Z",
        message: {
          role: "user",
          content:
            "<system-reminder>Today is Thursday</system-reminder>\nFix the hedgerow flake",
        },
      },
      {
        type: "assistant",
        sessionId: "s1",
        timestamp: "2026-11-05T10:00:05Z",
        message: {
          role: "assistant",
          model: "claude-fable-5-1",
          content: [
            { type: "thinking", thinking: "Check the flaky spec first" },
            { type: "thinking", thinking: "", signature: "sig" },
            {
              type: "tool_use",
              id: "t1",
              name: "Bash",
              input: { command: "npm test", description: "Run tests" },
            },
          ],
        },
      },
      {
        type: "user",
        sessionId: "s1",
        timestamp: "2026-11-05T10:00:09Z",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "t1",
              content: "FAIL\nexit 1",
              is_error: true,
            },
          ],
        },
      },
      {
        type: "user",
        sessionId: "s1",
        timestamp: "2026-11-05T10:00:09Z",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "t1",
              content: "FAIL\nexit 1",
              is_error: true,
            },
          ],
        },
      },
      {
        type: "assistant",
        sessionId: "s1",
        timestamp: "2026-11-05T10:00:12Z",
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "t2",
              name: "Read",
              input: { file_path: "/w/valise/a.ts" },
            },
          ],
        },
      },
      {
        type: "user",
        sessionId: "s1",
        isSidechain: true,
        message: { role: "user", content: "subagent chatter" },
      },
      {
        type: "user",
        sessionId: "s1",
        timestamp: "2026-11-05T10:00:14Z",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "t2",
              content: "file text",
              is_error: false,
            },
          ],
        },
      },
      {
        type: "assistant",
        sessionId: "s1",
        timestamp: "2026-11-05T10:00:20Z",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "The brief straddles a second." }],
        },
      },
      "not json",
    ].map((r) => (typeof r === "string" ? r : JSON.stringify(r)));
    const result = distillClaudeCode(lines);
    expect(result).toMatchObject({
      sessionId: "s1",
      cwd: "/w/valise",
      gitBranch: "main",
      model: "claude-fable-5-1",
    });
    expect(
      result.turns.map(
        (t: { kind: string; tool_name: string | null; text: string }) => [
          t.kind,
          t.tool_name,
          t.text,
        ],
      ),
    ).toEqual([
      ["human", null, "Fix the hedgerow flake"],
      // The reminder leaves the prompt and follows it as system text.
      ["system", "Reminder", "Today is Thursday"],
      ["thinking", null, "Check the flaky spec first"],
      ["tool_call", "Bash", "command: npm test"],
      ["tool_error", "Bash", "FAIL\nexit 1"],
      ["tool_call", "Read", "file_path: /w/valise/a.ts"],
      ["assistant", null, "The brief straddles a second."],
    ]);
    expect(result.turns[0].at).toBe(Date.parse("2026-11-05T10:00:00Z") / 1000);
  });

  it("sends a blocking Stop hook as the feedback the model saw", async () => {
    const { distillClaudeCode } = await cli("distill.mjs");
    const result = distillClaudeCode(
      [
        {
          type: "assistant",
          timestamp: "2026-11-05T10:00:00Z",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "Done." }],
          },
        },
        {
          type: "user",
          isMeta: true,
          timestamp: "2026-11-05T10:00:01Z",
          message: { role: "user", content: "Stop hook feedback:\nSave it" },
        },
        {
          type: "attachment",
          timestamp: "2026-11-05T10:00:01Z",
          attachment: {
            type: "hook_blocking_error",
            hookEvent: "Stop",
            hookName: "Stop",
            blockingError: { blockingError: "Save it", command: "hook.mjs" },
          },
        },
        {
          type: "attachment",
          attachment: {
            type: "hook_blocking_error",
            hookEvent: "PreToolUse",
            blockingError: { blockingError: "No" },
          },
        },
        {
          type: "assistant",
          timestamp: "2026-11-05T10:00:05Z",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "Nothing to save." }],
          },
        },
      ].map((r) => JSON.stringify(r)),
    );
    expect(
      result.turns.map((t: { kind: string; text: string }) => [t.kind, t.text]),
    ).toEqual([
      ["assistant", "Done."],
      ["human", "Stop hook feedback:\nSave it"],
      ["assistant", "Nothing to save."],
    ]);
  });

  it("sends what the client put in front of the model as system turns, each text once", async () => {
    const { distillClaudeCode } = await cli("distill.mjs");
    const agents = {
      path: "/w/valise/AGENTS.md",
      type: "Project",
      content: "# Working in this repo",
    };
    const result = distillClaudeCode(
      [
        {
          type: "attachment",
          attachment: {
            type: "hook_additional_context",
            content: ["Valise is connected."],
          },
        },
        {
          type: "user",
          message: { role: "user", content: "Fix the hedgerow flake" },
        },
        {
          type: "attachment",
          attachment: { type: "instructions", files: [agents] },
        },
        {
          type: "attachment",
          attachment: {
            type: "prompt_snapshot",
            systemPrompt: [
              "You are an agent.",
              "__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__",
              "# Environment",
            ],
            tools: [{ name: "Bash", description: "Runs a command" }],
          },
        },
        // Bookkeeping and tool definitions are not prompts.
        {
          type: "attachment",
          attachment: { type: "credential_org", organizationUuid: "o1" },
        },
        {
          type: "attachment",
          attachment: {
            type: "deferred_tools_record",
            entries: [{ name: "WebSearch" }],
          },
        },
        {
          type: "attachment",
          attachment: {
            type: "total_tokens_reminder",
            text: "<total_tokens>9</total_tokens>",
          },
        },
        // The client re-sends its instructions; Valise keeps them once.
        {
          type: "attachment",
          attachment: { type: "instructions", files: [agents] },
        },
        {
          type: "user",
          isMeta: true,
          message: {
            role: "user",
            content: [
              {
                type: "text",
                text: "Base directory for this skill: /s/tdd\n\n# TDD",
              },
            ],
          },
        },
        {
          type: "user",
          isMeta: true,
          message: { role: "user", content: "[Image: original 1280x3400]" },
        },
        {
          type: "user",
          message: {
            role: "user",
            content: [
              { type: "tool_result", tool_use_id: "t1", content: "ok" },
              {
                type: "text",
                text: "<system-reminder>\nThe date changed.\n</system-reminder>",
              },
            ],
          },
        },
        {
          type: "assistant",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "Fixed." }],
          },
        },
      ].map((r) => JSON.stringify(r)),
    );
    expect(
      result.turns.map(
        (t: { kind: string; tool_name: string | null; text: string }) => [
          t.kind,
          t.tool_name,
          t.text,
        ],
      ),
    ).toEqual([
      ["system", "Hook context", "Valise is connected."],
      ["human", null, "Fix the hedgerow flake"],
      ["system", "/w/valise/AGENTS.md", "# Working in this repo"],
      ["system", "System prompt", "You are an agent.\n\n# Environment"],
      ["system", "Skill", "Base directory for this skill: /s/tdd\n\n# TDD"],
      ["system", "Reminder", "The date changed."],
      ["assistant", null, "Fixed."],
    ]);
  });

  it("sends Codex instructions and developer messages as system turns", async () => {
    const { distillCodex } = await cli("distill.mjs");
    const codex = distillCodex(
      [
        {
          type: "session_meta",
          payload: { id: "c1", instructions: "You are Codex." },
        },
        {
          type: "response_item",
          payload: {
            type: "message",
            role: "developer",
            content: [{ type: "input_text", text: "Sandbox: workspace-write" }],
          },
        },
        {
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [
              {
                type: "input_text",
                text: "<user_instructions>Use pnpm</user_instructions>",
              },
            ],
          },
        },
        {
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "hello" }],
          },
        },
      ].map((r) => JSON.stringify(r)),
    );
    expect(
      codex.turns.map((t: { kind: string; tool_name: string | null }) => [
        t.kind,
        t.tool_name,
      ]),
    ).toEqual([
      ["system", "System prompt"],
      ["system", "Developer instructions"],
      ["system", "Instructions"],
      ["human", null],
    ]);
  });

  it("reads OpenCode rows and Codex items", async () => {
    const { distillOpenCode, distillCodex } = await cli("distill.mjs");
    const open = distillOpenCode([
      {
        type: "user",
        data: JSON.stringify({
          text: "set my model",
          time: { created: 1792595159383 },
        }),
      },
      {
        type: "assistant",
        data: JSON.stringify({
          model: { id: "gpt-6-luna" },
          time: { created: 1792595159399 },
          content: [
            { type: "reasoning", text: "Find the model setting" },
            { type: "reasoning", text: "  " },
            {
              type: "tool",
              name: "skill",
              state: { status: "completed", input: { id: "opencode" } },
            },
            {
              type: "tool",
              name: "bash",
              state: {
                status: "error",
                input: { command: "ls /nope" },
                error: "No such file",
              },
            },
            { type: "text", text: "Done." },
          ],
        }),
      },
      {
        // The older name for the same list still reads.
        type: "assistant",
        data: JSON.stringify({
          time: { created: 1792595159400 },
          parts: [{ type: "text", text: "Also done." }],
        }),
      },
      {
        type: "idle",
        data: JSON.stringify({
          outcome: "failed",
          error: { type: "provider.invalid-request", message: "model unknown" },
          time: { created: 1793096227716 },
        }),
      },
    ]);
    expect(open.model).toBe("gpt-6-luna");
    expect(
      open.turns.map(
        (t: { kind: string; tool_name: string | null; text: string }) => [
          t.kind,
          t.tool_name,
          t.text,
        ],
      ),
    ).toEqual([
      ["human", null, "set my model"],
      ["thinking", null, "Find the model setting"],
      ["tool_call", "skill", "id: opencode"],
      ["tool_call", "bash", "command: ls /nope"],
      ["tool_error", "bash", "No such file"],
      ["assistant", null, "Done."],
      ["assistant", null, "Also done."],
      ["api_error", null, "provider.invalid-request: model unknown"],
    ]);
    expect(open.turns[0].at).toBe(1792595159);
  });

  it("distills Antigravity transcripts (human requests, thinking, tool calls, errors, system)", async () => {
    const { distillAntigravity } = await cli("distill.mjs");
    const lines = [
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        status: "DONE",
        created_at: "2026-12-12T14:13:40Z",
        content:
          "<USER_REQUEST>\nConnect Linear MCP\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-12T15:13:40+01:00.\n</ADDITIONAL_METADATA>\n<USER_SETTINGS_CHANGE>\nModel changed\n</USER_SETTINGS_CHANGE>",
      },
      {
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-12T14:13:42Z",
        model: "gemini-4-neon-medium",
        thinking: "Read the customization skill first.",
        content: "Checking the MCP docs.",
        tool_calls: [
          {
            name: "read_file",
            args: { Path: '"/Users/me/SKILL.md"' },
          },
          {
            name: "call_mcp_tool",
            args: { ServerName: "valise", ToolName: "list_todos" },
          },
        ],
      },
      {
        step_index: 2,
        source: "MODEL",
        type: "GENERIC",
        status: "ERROR",
        error: "permission denied",
        created_at: "2026-12-12T14:13:43Z",
        content: "Encountered error in step execution: permission denied",
      },
      {
        step_index: 3,
        source: "MODEL",
        type: "GENERIC",
        status: "DONE",
        created_at: "2026-12-12T14:13:44Z",
        content: '{"todos":[]}',
      },
      {
        step_index: 4,
        source: "SYSTEM",
        type: "ERROR_MESSAGE",
        status: "DONE",
        error: "API error (attempt 1): Error 429",
        created_at: "2026-12-12T14:13:45Z",
      },
      {
        step_index: 5,
        source: "SYSTEM",
        type: "CHECKPOINT",
        status: "DONE",
        created_at: "2026-12-12T14:13:46Z",
        content: "# Resuming from a compaction",
      },
      {
        step_index: 6,
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        status: "DONE",
        created_at: "2026-12-12T14:13:47Z",
        content: "Important notice",
      },
      {
        step_index: 7,
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        status: "DONE",
        created_at: "2026-12-12T14:13:48Z",
        content: "Important notice",
      },
      "not json",
    ].map((r) => (typeof r === "string" ? r : JSON.stringify(r)));

    const result = distillAntigravity(lines);
    expect(result.model).toBe("gemini-4-neon-medium");
    expect(
      result.turns.map(
        (t: { kind: string; tool_name: string | null; text: string }) => [
          t.kind,
          t.tool_name,
          t.text,
        ],
      ),
    ).toEqual([
      ["human", null, "Connect Linear MCP"],
      ["thinking", null, "Read the customization skill first."],
      ["assistant", null, "Checking the MCP docs."],
      ["tool_call", "read_file", "path: /Users/me/SKILL.md"],
      ["tool_call", "call_mcp_tool", "valise/list_todos"],
      ["tool_error", "read_file", "permission denied"],
      ["api_error", null, "API error (attempt 1): Error 429"],
      ["system", "Checkpoint", "# Resuming from a compaction"],
      ["system", "System message", "Important notice"],
    ]);
    expect(result.turns[0].at).toBe(Date.parse("2026-12-12T14:13:40Z") / 1000);
  });

  it("keeps Codex turns alongside OpenCode", async () => {
    const { distillCodex } = await cli("distill.mjs");

    const codex = distillCodex([
      JSON.stringify({
        type: "session_meta",
        payload: { id: "cx1", cwd: "/w/app", model: "gpt-6" },
      }),
      JSON.stringify({
        type: "response_item",
        timestamp: "2026-11-05T10:00:00Z",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "hello" }],
        },
      }),
      JSON.stringify({
        type: "response_item",
        payload: {
          type: "reasoning",
          summary: [{ type: "summary_text", text: "List the files" }],
          encrypted_content: "opaque",
        },
      }),
      JSON.stringify({
        type: "response_item",
        payload: { type: "reasoning", summary: [], encrypted_content: "x" },
      }),
      JSON.stringify({
        type: "response_item",
        payload: {
          type: "function_call",
          name: "shell",
          arguments: '{"command":["ls"]}',
        },
      }),
      JSON.stringify({
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "hi" }],
        },
      }),
    ]);
    expect(codex).toMatchObject({
      sessionId: "cx1",
      cwd: "/w/app",
      model: "gpt-6",
    });
    expect(
      codex.turns.map((t: { kind: string; text: string }) => [t.kind, t.text]),
    ).toEqual([
      ["human", "hello"],
      ["thinking", "List the files"],
      ["tool_call", "command: ls"],
      ["assistant", "hi"],
    ]);
  });
});

describe("resume handshake", () => {
  const turns = [
    { kind: "human", text: "a", tool_name: null, at: null },
    { kind: "assistant", text: "b", tool_name: null, at: null },
    { kind: "human", text: "c", tool_name: null, at: null },
  ];
  it("hashes like the server, finds the common prefix, and resends after a 409", async () => {
    const { turnHash, commonPrefix, pushTurns } = await cli("sync.mjs");
    const hashes = turns.map(turnHash);
    expect(hashes[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(commonPrefix(turns, hashes.slice(0, 2))).toBe(2);
    expect(commonPrefix(turns, [hashes[0], "x"])).toBe(1);

    const posts: { from: number; turns: unknown[] }[] = [];
    const api = {
      get: async () => ({ turn_count: 2, hashes: hashes.slice(0, 2) }),
      post: async (body: { from: number; turns: unknown[] }) => {
        posts.push(body);
        return posts.length === 1
          ? { status: 409, body: { turn_count: 1, hashes: hashes.slice(0, 1) } }
          : { status: 200, body: { appended: body.turns.length } };
      },
    };
    const result = await pushTurns(
      api,
      { client: "c", device: "d", session_id: "s" },
      turns,
    );
    expect(posts.map((p) => [p.from, p.turns.length])).toEqual([
      [2, 1],
      [1, 2],
    ]);
    expect(result.body.appended).toBe(2);

    const held = await pushTurns(
      {
        get: async () => ({ turn_count: 3, hashes }),
        post: async () => {
          throw new Error("must not post");
        },
      },
      { client: "c", device: "d", session_id: "s" },
      turns,
    );
    expect(held.skipped).toBe(true);
  });

  it("replaces Valise's tail when its history differs partway, as after a distiller update", async () => {
    const { turnHash, pushTurns } = await cli("sync.mjs");
    // Valise holds a, c: an older distiller dropped b.
    const old = [turns[0], turns[2]].map(turnHash);
    const posts: { from: number; replace?: boolean; turns: unknown[] }[] = [];
    const result = await pushTurns(
      {
        get: async () => ({ turn_count: 2, hashes: old }),
        post: async (body: { from: number; turns: unknown[] }) => {
          posts.push(body);
          return { status: 200, body: { appended: body.turns.length } };
        },
      },
      { client: "c", device: "d", session_id: "s" },
      turns,
    );
    expect(posts).toEqual([
      expect.objectContaining({ from: 1, replace: true }),
    ]);
    expect(posts[0].turns).toHaveLength(2);
    expect(result.body.appended).toBe(2);

    // Known position, no state read: the 409 says how far they agree.
    const after409: { from: number; replace?: boolean }[] = [];
    await pushTurns(
      {
        get: async () => {
          throw new Error("must not read");
        },
        post: async (body: { from: number; replace?: boolean }) => {
          after409.push(body);
          return after409.length === 1
            ? { status: 409, body: { turn_count: 2, hashes: old } }
            : { status: 200, body: { appended: 2 } };
        },
      },
      { client: "c", device: "d", session_id: "s" },
      turns,
      { from: 2 },
    );
    expect(after409.map((p) => [p.from, p.replace ?? false])).toEqual([
      [2, false],
      [1, true],
    ]);
  });
});

describe("config", () => {
  const previous = process.env.VALISE_HOME;
  afterEach(() => {
    if (previous === undefined) delete process.env.VALISE_HOME;
    else process.env.VALISE_HOME = previous;
  });
  it("writes a 0600 file", async () => {
    process.env.VALISE_HOME = mkdtempSync(path.join(tmpdir(), "valise-cli-"));
    const { readConfig, writeConfig, configPath } = await cli("config.mjs");
    writeConfig(readConfig());
    expect(statSync(configPath()).mode & 0o777).toBe(0o600);
  });
});

/** A Claude Code session file with `n` human turns, under `<root>/<dir>/`. */
function claudeSession(root: string, id: string, n: number, cwd = "/nowhere") {
  const dir = path.join(root, "-w-proj");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  const lines = Array.from({ length: n }, (_, i) =>
    JSON.stringify({
      type: "user",
      sessionId: id,
      cwd,
      timestamp: `2026-11-06T10:00:0${i}Z`,
      message: { role: "user", content: `message ${i}` },
    }),
  );
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}

/** A fake Valise that holds whatever it is sent. */
function fakeValise() {
  const held = new Map<string, unknown[]>();
  const posts: Record<string, unknown>[] = [];
  const gets: string[] = [];
  return {
    held,
    posts,
    gets,
    api: {
      get: async (s: { session_id: string }) => {
        gets.push(s.session_id);
        const turns = held.get(s.session_id);
        if (!turns) return null;
        const { turnHash } = await cli("sync.mjs");
        return { turn_count: turns.length, hashes: turns.map(turnHash) };
      },
      post: async (body: Record<string, unknown>) => {
        posts.push(body);
        const turns = held.get(body.session_id as string) ?? [];
        if (body.from !== turns.length) {
          const { turnHash } = await cli("sync.mjs");
          return { status: 409, body: { hashes: turns.map(turnHash) } };
        }
        held.set(body.session_id as string, [
          ...turns,
          ...(body.turns as unknown[]),
        ]);
        return { status: 200, body: {} };
      },
    },
  };
}

const ID = "0b8f9a52-1c2d-4e5f-8a9b-0c1d2e3f4a5b";

describe("sender", () => {
  it("skips a session file removed after it was listed, without a failure", async () => {
    const { createSender } = await cli("import.mjs");
    const dir = mkdtempSync(path.join(tmpdir(), "valise-gone-"));
    const logged: string[] = [];
    const sender = createSender({
      config: { device: "laptop" },
      api: fakeValise().api,
      stateFile: path.join(dir, "sent.json"),
      repo: () => null,
      log: (line: string) => logged.push(line),
    });
    const outcome = await sender.send({
      client: "claude-code",
      file: path.join(dir, "projects", "-w-proj", `${ID}.jsonl`),
      sessionId: ID,
    });
    expect(outcome).toBe("unchanged");
    expect(logged).toEqual([]);
  });

  it("sends every session, skips an unchanged file without asking, and resends only what grew", async () => {
    const { createSender, runImport } = await cli("import.mjs");
    const dir = mkdtempSync(path.join(tmpdir(), "valise-send-"));
    const claude = path.join(dir, "projects");
    const file = claudeSession(claude, ID, 2);
    const valise = fakeValise();
    const sender = () =>
      createSender({
        config: { device: "laptop" },
        api: valise.api,
        stateFile: path.join(dir, "sent.json"),
        repo: () => null,
        log: () => {},
      });
    const roots = {
      claude,
      codex: path.join(dir, "none"),
      opencode: path.join(dir, "none.db"),
    };
    const clients = ["claude-code", "codex", "opencode"];

    const first = await runImport({ sender: sender(), clients, roots });
    expect(first).toMatchObject({ found: 1, sent: 1 });
    expect(valise.posts[0]).toMatchObject({
      project: null,
      from: 0,
      device: "laptop",
    });

    // A new sender reads sent.json: an untouched file needs no request.
    const again = await runImport({ sender: sender(), clients, roots });
    expect(again).toMatchObject({ unchanged: 1, sent: 0 });
    expect(valise.gets).toHaveLength(1);

    claudeSession(claude, ID, 3);
    const grown = await runImport({ sender: sender(), clients, roots });
    expect(grown.sent).toBe(1);
    expect(valise.gets).toHaveLength(1);
    expect(valise.posts.at(-1)).toMatchObject({ from: 2 });
    expect(valise.held.get(ID)).toHaveLength(3);
    expect(file.endsWith(`${ID}.jsonl`)).toBe(true);

    // An entry from an older distiller is not trusted: the session goes
    // through the handshake again, though its file has not changed.
    const stateFile = path.join(dir, "sent.json");
    const state = JSON.parse(readFileSync(stateFile, "utf8"));
    for (const entry of Object.values(state) as { v?: number }[])
      delete entry.v;
    writeFileSync(stateFile, JSON.stringify(state));
    const upgraded = await runImport({ sender: sender(), clients, roots });
    expect(upgraded.unchanged).toBe(0);
    expect(valise.gets).toHaveLength(2);
    const after = await runImport({ sender: sender(), clients, roots });
    expect(after).toMatchObject({ unchanged: 1, sent: 0 });
  });

  it("labels a session with its repository, and a worktree with the main one", async () => {
    const { repoName } = await cli("import.mjs");
    const dir = mkdtempSync(path.join(tmpdir(), "valise-repo-"));
    const main = path.join(dir, "hedgerow");
    mkdirSync(main);
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", main, ...args], { stdio: "ignore" });
    git("init", "-q");
    git(
      "-c",
      "user.email=a@b",
      "-c",
      "user.name=a",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "x",
    );
    git("worktree", "add", "-q", path.join(dir, "elsewhere", "feature"));
    expect(repoName(main)).toBe("hedgerow");
    expect(repoName(path.join(dir, "elsewhere", "feature"))).toBe("hedgerow");
    expect(repoName(dir)).toBeNull();
    expect(repoName(path.join(dir, "gone"))).toBeNull();
  });

  it("discovers and imports Antigravity sessions with workspace cwd and archive layout", async () => {
    const { antigravitySessions, archiveSessions, createSender, runImport } =
      await cli("import.mjs");
    const { DatabaseSync } = await import("node:sqlite");
    const dir = mkdtempSync(path.join(tmpdir(), "valise-agy-"));
    const root = path.join(dir, "antigravity-cli");
    const id1 = "0f982007-fd39-459c-890e-780b4bda2896";
    const id2 = "43f432e2-acc6-4f51-8be1-b66d2dd955e5";
    const logs1 = path.join(root, "brain", id1, ".system_generated", "logs");
    const logs2 = path.join(root, "brain", id2, ".system_generated", "logs");
    mkdirSync(logs1, { recursive: true });
    mkdirSync(logs2, { recursive: true });
    writeFileSync(
      path.join(logs1, "transcript.jsonl"),
      `${JSON.stringify({ type: "USER_INPUT", content: "compact copy" })}\n`,
    );
    writeFileSync(
      path.join(logs1, "transcript_full.jsonl"),
      `${JSON.stringify({ type: "USER_INPUT", content: "<USER_REQUEST>\nfull copy\n</USER_REQUEST>" })}\n`,
    );
    writeFileSync(
      path.join(logs2, "transcript.jsonl"),
      `${JSON.stringify({ type: "USER_INPUT", content: "<USER_REQUEST>\ncompact only\n</USER_REQUEST>" })}\n`,
    );
    const db = new DatabaseSync(path.join(root, "conversation_summaries.db"));
    db.exec(
      "CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, workspace_uris TEXT NOT NULL)",
    );
    db.prepare(
      "INSERT INTO conversation_summaries (conversation_id, workspace_uris) VALUES (?, ?)",
    ).run(id1, JSON.stringify(["file:///w/valise"]));
    db.close();

    const found = await antigravitySessions([root]);
    expect(found).toHaveLength(2);
    const s1 = found.find((s: { sessionId: string }) => s.sessionId === id1);
    const s2 = found.find((s: { sessionId: string }) => s.sessionId === id2);
    expect(s1).toMatchObject({
      client: "antigravity",
      cwd: "/w/valise",
      file: path.join(logs1, "transcript_full.jsonl"),
    });
    expect(s2).toMatchObject({
      client: "antigravity",
      cwd: null,
      file: path.join(logs2, "transcript.jsonl"),
    });

    const valise = fakeValise();
    const sender = createSender({
      config: { device: "laptop" },
      api: valise.api,
      stateFile: path.join(dir, "sent.json"),
      repo: (cwd: string) => (cwd === "/w/valise" ? "valise" : null),
      log: () => {},
    });
    const report = await runImport({
      sender,
      clients: ["antigravity"],
      roots: { antigravity: [root] },
    });
    expect(report).toMatchObject({ found: 2, sent: 2, failed: 0 });
    expect(valise.posts.find((p) => p.session_id === id1)).toMatchObject({
      client: "antigravity",
      cwd: "/w/valise",
      project: "valise",
    });
    expect(valise.held.get(id1)?.[0]).toMatchObject({ text: "full copy" });
    expect(valise.held.get(id2)?.[0]).toMatchObject({ text: "compact only" });

    const archived = archiveSessions(root);
    expect(archived).toHaveLength(2);
    expect(
      archived.find((s: { sessionId: string }) => s.sessionId === id1)?.file,
    ).toBe(path.join(logs1, "transcript_full.jsonl"));
  });
});

describe("watch", () => {
  it("maps a changed file to its session, ignoring subagent transcripts", async () => {
    const { sessionForFile } = await cli("watch.mjs");
    expect(sessionForFile("claude-code", "/r", `-w-proj/${ID}.jsonl`)).toEqual({
      client: "claude-code",
      file: `/r/-w-proj/${ID}.jsonl`,
      sessionId: ID,
    });
    expect(
      sessionForFile(
        "claude-code",
        "/r",
        `-w-proj/${ID}/subagents/agent-1.jsonl`,
      ),
    ).toBeNull();
    expect(sessionForFile("claude-code", "/r", "-w-proj/notes.txt")).toBeNull();
    expect(
      sessionForFile("codex", "/c", "2026/11/06/rollout-1.jsonl"),
    ).toMatchObject({
      client: "codex",
      sessionId: "rollout-1",
    });
    expect(
      sessionForFile(
        "antigravity",
        "/a/brain",
        `${ID}/.system_generated/logs/transcript_full.jsonl`,
      ),
    ).toEqual({
      client: "antigravity",
      file: `/a/brain/${ID}/.system_generated/logs/transcript_full.jsonl`,
      sessionId: ID,
    });
    expect(
      sessionForFile("antigravity", "/a/brain", `${ID}/scratch/notes.jsonl`),
    ).toBeNull();
  });

  it("sends existing sessions at start and a new one once its file is written", async () => {
    const { createSender } = await cli("import.mjs");
    const { watchSessions } = await cli("watch.mjs");
    const dir = mkdtempSync(path.join(tmpdir(), "valise-watch-"));
    const claude = path.join(dir, "projects");
    claudeSession(claude, ID, 1);
    const valise = fakeValise();
    const heartbeat = path.join(dir, "watch.json");
    const watcher = watchSessions({
      sender: createSender({
        config: { device: "laptop" },
        api: valise.api,
        stateFile: path.join(dir, "sent.json"),
        repo: () => null,
        log: () => {},
      }),
      roots: {
        claude,
        codex: path.join(dir, "none"),
        opencode: path.join(dir, "none.db"),
        antigravity: [],
      },
      debounceMs: 50,
      // The pass that catches events the OS dropped. macOS drops or delays
      // file events under load, so the test leans on the same guarantee the
      // watcher gives in use, every sweepMs, instead of the event alone.
      sweepMs: 2000,
      heartbeat,
      log: () => {},
    });
    await watcher.ready;
    expect(valise.held.get(ID)).toHaveLength(1);

    const other = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
    claudeSession(claude, other, 2);
    // An event sends it within the debounce; a dropped one, by the sweep.
    const deadline = Date.now() + 15_000;
    while (!valise.held.get(other) && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 50));
    await watcher.flush();
    watcher.close();
    expect(valise.held.get(other)).toHaveLength(2);
    const beat = JSON.parse(readFileSync(heartbeat, "utf8"));
    expect(beat).toMatchObject({ pid: process.pid, sent: 2 });
  }, 30_000);
});

describe("login agent", () => {
  it("runs valise watch at login and restarts it", async () => {
    const { plist, LABEL } = await cli("service.mjs");
    const text = plist({
      program: [
        "/opt/homebrew/bin/node",
        "/usr/local/lib/node_modules/valise-cli/valise.mjs",
        "watch",
      ],
      log: "/Users/a&b/watch.log",
      env: { VALISE_HOME: "/v", XDG_CONFIG_HOME: undefined },
    });
    expect(text).toContain(`<string>${LABEL}</string>`);
    expect(text).toMatch(/valise\.mjs<\/string>\s*<string>watch<\/string>/);
    expect(text).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(text).toMatch(/<key>KeepAlive<\/key>\s*<true\/>/);
    expect(text).toContain("<string>/Users/a&amp;b/watch.log</string>");
    expect(text).toContain("<key>VALISE_HOME</key>");
    expect(text).not.toContain("XDG_CONFIG_HOME");
  });

  it("reports the watcher started only once it writes a fresh heartbeat, and removes the agent", async () => {
    const { install, uninstall, paths } = await cli("service.mjs");
    const home = mkdtempSync(path.join(tmpdir(), "valise-agent-"));
    const heartbeat = path.join(home, "watch.json");
    writeFileSync(
      heartbeat,
      JSON.stringify({ pid: process.pid, started_at: 1 }),
    );
    const calls: string[][] = [];
    await expect(
      install({
        program: ["/n/node", "/x/valise.mjs", "watch"],
        platform: "darwin",
        home,
        heartbeat,
        startTimeoutMs: 300,
        run: (...args: string[]) => calls.push(args),
      }),
    ).rejects.toThrow(/did not start/);

    const started = install({
      program: ["/n/node", "/x/valise.mjs", "watch"],
      platform: "darwin",
      home,
      heartbeat,
      run: (...args: string[]) => {
        calls.push(args);
        if (args[0] === "bootstrap")
          writeFileSync(
            heartbeat,
            JSON.stringify({ pid: process.pid, started_at: Date.now() }),
          );
      },
    });
    await expect(started).resolves.toMatchObject({ pid: process.pid });
    expect(calls.map((c) => c[0])).toContain("bootstrap");
    expect(readFileSync(paths(home).plist, "utf8")).toContain(
      "<string>/x/valise.mjs</string>",
    );

    uninstall({ platform: "darwin", home, run: () => {} });
    expect(() => readFileSync(paths(home).plist)).toThrow();
  });

  it("retries bootstrap while the old watcher is still exiting", async () => {
    const { install } = await cli("service.mjs");
    const home = mkdtempSync(path.join(tmpdir(), "valise-agent-"));
    const heartbeat = path.join(home, "watch.json");
    let refusals = 2;
    const calls: string[] = [];
    const started = install({
      program: ["/n/node", "/x/valise.mjs", "watch"],
      platform: "darwin",
      home,
      heartbeat,
      run: (...args: string[]) => {
        calls.push(args[0]);
        if (args[0] !== "bootstrap") return;
        if (refusals-- > 0)
          throw new Error("Bootstrap failed: 5: Input/output error");
        writeFileSync(
          heartbeat,
          JSON.stringify({ pid: process.pid, started_at: Date.now() }),
        );
      },
    });
    await expect(started).resolves.toMatchObject({ pid: process.pid });
    expect(calls).toEqual(["bootout", "bootstrap", "bootstrap", "bootstrap"]);

    await expect(
      install({
        program: ["/n/node", "/x/valise.mjs", "watch"],
        platform: "darwin",
        home,
        heartbeat,
        startTimeoutMs: 300,
        run: (...args: string[]) => {
          if (args[0] === "bootstrap")
            throw new Error("Bootstrap failed: 5: Input/output error");
        },
      }),
    ).rejects.toThrow(/Input\/output error/);
  });

  it("runs the packaged binary itself, and node with the entry otherwise", async () => {
    const { watchProgram, plist } = await cli("service.mjs");
    const app = "/Applications/Valise.app/Contents/Resources/valise";
    const packaged = watchProgram({
      packaged: true,
      execPath: app,
      entry: () => {
        throw new Error("a packaged binary has no entry script");
      },
    });
    expect(packaged).toEqual([app, "watch"]);
    expect(plist({ program: packaged, log: "/l" })).toMatch(
      /<array>\s*<string>\/Applications\/Valise\.app\/Contents\/Resources\/valise<\/string>\s*<string>watch<\/string>\s*<\/array>/,
    );
    expect(
      watchProgram({
        packaged: false,
        node: () => "/opt/homebrew/bin/node",
        entry: () => "/x/valise.mjs",
      }),
    ).toEqual(["/opt/homebrew/bin/node", "/x/valise.mjs", "watch"]);
  });

  it("refuses outside macOS", async () => {
    const { install } = await cli("service.mjs");
    await expect(
      install({ program: ["x"], platform: "linux" }),
    ).rejects.toThrow(/macOS/);
  });
});

describe("sign-in", () => {
  /** A token endpoint that answers every refresh with `status` and `body`. */
  async function tokenServer(status: number, body: object) {
    const server = http.createServer((_req, res) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as { port: number };
    return { origin: `http://127.0.0.1:${port}`, close: () => server.close() };
  }
  const expired = (origin: string) => ({
    origin,
    auth: {
      refresh_token: "r",
      client_id: "c",
      access_token: "old",
      expires_at: 0,
    },
  });

  it("needs a sign-in when there is none or Valise refuses it, and not when the server fails", async () => {
    process.env.VALISE_HOME = mkdtempSync(path.join(tmpdir(), "valise-auth-"));
    const { accessToken, SignInNeeded } = await cli("auth.mjs");

    await expect(accessToken({ origin: "http://127.0.0.1:1" })).rejects.toThrow(
      SignInNeeded,
    );

    for (const error of ["invalid_grant", "invalid_client"]) {
      const server = await tokenServer(400, { error });
      const refused = await accessToken(expired(server.origin)).catch(
        (e: Error) => e,
      );
      server.close();
      expect(refused).toBeInstanceOf(SignInNeeded);
      expect((refused as { reason: string }).reason).toContain(error);
    }

    const down = await tokenServer(503, { error: "unavailable" });
    const failed = await accessToken(expired(down.origin)).catch(
      (e: Error) => e,
    );
    down.close();
    expect(failed).toBeInstanceOf(Error);
    expect(failed).not.toBeInstanceOf(SignInNeeded);
  });
});

describe("token refresh across processes", () => {
  const VALISE = path.resolve(__dirname, "../../clients/valise-cli/valise.mjs");
  const previous = process.env.VALISE_HOME;
  afterEach(() => {
    if (previous === undefined) delete process.env.VALISE_HOME;
    else process.env.VALISE_HOME = previous;
  });

  /**
   * A token endpoint that rotates the way the server does: each refresh
   * token works once, a spent one is refused, and every answer takes
   * `delayMs`, long enough for a second process to arrive meanwhile.
   */
  async function rotatingTokenServer(delayMs: number) {
    let current = "r0";
    const spent: string[] = [];
    const server = http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const sent = new URLSearchParams(body).get("refresh_token") ?? "";
      spent.push(sent);
      const ok = sent === current;
      if (ok) current = `r${spent.length}`;
      const n = spent.length;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      res.writeHead(ok ? 200 : 400, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          ok
            ? {
                access_token: `a${n}`,
                refresh_token: `r${n}`,
                expires_in: 3600,
              }
            : { error: "invalid_grant" },
        ),
      );
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as { port: number };
    return {
      origin: `http://127.0.0.1:${port}`,
      spent,
      close: () => server.close(),
    };
  }

  /** A config directory whose saved access token has expired. */
  function expiredHome(origin: string) {
    const home = mkdtempSync(path.join(tmpdir(), "valise-lock-"));
    writeFileSync(
      path.join(home, "cli.json"),
      JSON.stringify({
        origin,
        auth: {
          client_id: "c",
          access_token: "a0",
          refresh_token: "r0",
          expires_at: 0,
          scope: "search:read",
        },
      }),
    );
    return home;
  }
  const saved = (home: string) =>
    JSON.parse(readFileSync(path.join(home, "cli.json"), "utf8"));

  it("spends the refresh token once when four processes find the access token expired together", async () => {
    const server = await rotatingTokenServer(400);
    const home = expiredHome(server.origin);
    // Async, because execFileSync would block the token server above.
    const runs = await Promise.all(
      Array.from({ length: 4 }, () =>
        promisify(execFile)(process.execPath, [VALISE, "otel-headers"], {
          env: { ...process.env, VALISE_HOME: home },
        }),
      ),
    );
    server.close();

    expect(server.spent).toEqual(["r0"]);
    for (const run of runs)
      expect(JSON.parse(run.stdout)).toEqual({ Authorization: "Bearer a1" });
    expect(saved(home).auth).toMatchObject({
      access_token: "a1",
      refresh_token: "r1",
      scope: "search:read",
    });
    // The lock and the temporary file are both gone.
    expect(readdirSync(home)).toEqual(["cli.json"]);
    expect(statSync(path.join(home, "cli.json")).mode & 0o777).toBe(0o600);
  });

  it("shares one refresh between two calls in one process and updates each caller's config", async () => {
    const server = await rotatingTokenServer(100);
    process.env.VALISE_HOME = expiredHome(server.origin);
    const { accessToken } = await cli("auth.mjs");
    const { readConfig } = await cli("config.mjs");
    const [first, second] = [readConfig(), readConfig()];
    const tokens = await Promise.all([accessToken(first), accessToken(second)]);
    server.close();

    expect(server.spent).toEqual(["r0"]);
    expect(tokens).toEqual(["a1", "a1"]);
    expect(first.auth.refresh_token).toBe("r1");
    expect(second.auth.refresh_token).toBe("r1");
  });

  it("does not sign back in a caller whose copy predates a logout", async () => {
    const server = await rotatingTokenServer(0);
    process.env.VALISE_HOME = expiredHome(server.origin);
    const { accessToken, logout, SignInNeeded } = await cli("auth.mjs");
    const { readConfig } = await cli("config.mjs");
    const before = readConfig();
    await logout();
    await expect(accessToken(before)).rejects.toThrow(SignInNeeded);
    server.close();
    expect(server.spent).toEqual([]);
    expect(readConfig().auth).toBeNull();
  });

  it("takes over a lock whose process is gone, and waits for one whose process is alive", async () => {
    const server = await rotatingTokenServer(0);
    const home = expiredHome(server.origin);
    process.env.VALISE_HOME = home;
    const { accessToken } = await cli("auth.mjs");
    const { readConfig, lockPath } = await cli("config.mjs");

    // A pid no process has: the child has exited by the time this returns.
    const gone = Number(
      execFileSync(process.execPath, ["-e", "console.log(process.pid)"]),
    );
    writeFileSync(lockPath(), JSON.stringify({ pid: gone, nonce: "dead" }));
    await expect(accessToken(readConfig())).resolves.toBe("a1");
    expect(readdirSync(home)).toEqual(["cli.json"]);

    // This process is alive, so its lock holds until it is released.
    const expire = saved(home);
    expire.auth.expires_at = 0;
    writeFileSync(path.join(home, "cli.json"), JSON.stringify(expire));
    writeFileSync(
      lockPath(),
      JSON.stringify({ pid: process.pid, nonce: "held" }),
    );
    let done = false;
    const waiting = accessToken(readConfig()).then((token: string) => {
      done = true;
      return token;
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(done).toBe(false);
    expect(server.spent).toEqual(["r0"]);
    unlinkSync(lockPath());
    await expect(waiting).resolves.toBe("a2");
    server.close();
    expect(server.spent).toEqual(["r0", "r1"]);
  });
});

describe("two-program sign-in", () => {
  const previous = process.env.VALISE_HOME;
  afterEach(() => {
    if (previous === undefined) delete process.env.VALISE_HOME;
    else process.env.VALISE_HOME = previous;
  });
  /**
   * A Valise that registers clients, answers /authorize as if the person
   * clicked Allow, and exchanges codes, recording what each step received.
   */
  async function fakeValise({ companionCode = "app-code" } = {}) {
    const registered: { client_name: string; redirect_uris: string[] }[] = [];
    const exchanged: Record<string, string>[] = [];
    let authorized: URLSearchParams | null = null;
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      let body = "";
      for await (const chunk of req) body += chunk;
      if (url.pathname === "/register") {
        const client = JSON.parse(body);
        registered.push(client);
        res.writeHead(201, { "content-type": "application/json" });
        res.end(JSON.stringify({ client_id: `id-${client.client_name}` }));
      } else if (url.pathname === "/authorize") {
        authorized = url.searchParams;
        const back = new URL(url.searchParams.get("redirect_uri") ?? "");
        back.searchParams.set("code", "engine-code");
        back.searchParams.set("state", url.searchParams.get("state") ?? "");
        if (url.searchParams.has("companion_client_id") && companionCode)
          back.searchParams.set("companion_code", companionCode);
        res.writeHead(302, { location: back.href }).end();
      } else if (url.pathname === "/token") {
        exchanged.push(Object.fromEntries(new URLSearchParams(body)));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            access_token: "a",
            refresh_token: "r",
            expires_in: 3600,
          }),
        );
      } else res.writeHead(404).end();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as { port: number };
    return {
      origin: `http://127.0.0.1:${port}`,
      registered,
      exchanged,
      authorized: () => authorized,
      close: () => server.close(),
    };
  }
  const companion = {
    name: "Valise for Mac",
    scope: "search:read todos:read todos:write",
    challenge: "app-challenge",
  };
  const browse = (url: string) => {
    void fetch(url).then((r) => r.text());
  };

  it("asks one consent for both programs, keeps its own grant and hands back the companion's code", async () => {
    process.env.VALISE_HOME = mkdtempSync(path.join(tmpdir(), "valise-auth-"));
    const { login } = await cli("auth.mjs");
    const valise = await fakeValise();
    const result = await login({
      origin: valise.origin,
      openBrowser: browse,
      companion,
    });
    valise.close();

    // Both clients sit on the one loopback redirect the codes come back to.
    expect(valise.registered.map((c) => c.client_name)).toEqual([
      "Valise CLI",
      "Valise for Mac",
    ]);
    const redirect = valise.registered[0].redirect_uris[0];
    expect(redirect).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(valise.registered[1].redirect_uris).toEqual([redirect]);

    const asked = valise.authorized();
    expect(asked?.get("client_id")).toBe("id-Valise CLI");
    expect(asked?.get("companion_client_id")).toBe("id-Valise for Mac");
    expect(asked?.get("companion_scope")).toBe(companion.scope);
    expect(asked?.get("companion_code_challenge")).toBe("app-challenge");

    // The engine exchanges its own code only; the app's needs the app's verifier.
    expect(valise.exchanged).toHaveLength(1);
    expect(valise.exchanged[0]).toMatchObject({
      code: "engine-code",
      client_id: "id-Valise CLI",
    });
    expect(result.companion).toEqual({
      client_id: "id-Valise for Mac",
      code: "app-code",
      redirect_uri: redirect,
      resource: `${valise.origin}/mcp`,
      origin: valise.origin,
    });
    const saved = JSON.parse(readFileSync(result.file, "utf8"));
    expect(saved.auth).toMatchObject({
      client_id: "id-Valise CLI",
      refresh_token: "r",
    });
  });

  it("asks for the write scopes for itself, not the companion, when the app signs in with --write", async () => {
    process.env.VALISE_HOME = mkdtempSync(path.join(tmpdir(), "valise-auth-"));
    const { login, CLI_SCOPES, WRITE_SCOPES } = await cli("auth.mjs");
    const valise = await fakeValise();
    await login({
      origin: valise.origin,
      openBrowser: browse,
      companion,
      write: true,
    });
    valise.close();
    const asked = valise.authorized();
    expect(asked?.get("scope")).toBe(`${CLI_SCOPES} ${WRITE_SCOPES}`);
    expect(asked?.get("companion_scope")).toBe(companion.scope);
  });

  it("signs in alone without a companion, and fails when a companion's code does not come back", async () => {
    process.env.VALISE_HOME = mkdtempSync(path.join(tmpdir(), "valise-auth-"));
    const { login } = await cli("auth.mjs");
    const alone = await fakeValise();
    const result = await login({ origin: alone.origin, openBrowser: browse });
    alone.close();
    expect(alone.registered).toHaveLength(1);
    expect(alone.authorized()?.has("companion_client_id")).toBe(false);
    expect(result.companion).toBeNull();

    const halfway = await fakeValise({ companionCode: "" });
    await expect(
      login({ origin: halfway.origin, openBrowser: browse, companion }),
    ).rejects.toThrow("Consent did not return a code");
    halfway.close();
    expect(halfway.exchanged).toHaveLength(0);
  });
});

describe("help", () => {
  const VALISE = path.resolve(__dirname, "../../clients/valise-cli/valise.mjs");
  /** Runs the CLI against a Valise that records every request it gets. */
  async function run(args: string[]) {
    const hits: string[] = [];
    const server = http.createServer((req, res) => {
      hits.push(req.url ?? "");
      res.writeHead(500).end();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as { port: number };
    const home = mkdtempSync(path.join(tmpdir(), "valise-help-"));
    writeFileSync(
      path.join(home, "cli.json"),
      JSON.stringify({ origin: `http://127.0.0.1:${port}`, device: "laptop" }),
    );
    const { spawnSync } = await import("node:child_process");
    const result = spawnSync(process.execPath, [VALISE, ...args], {
      env: { ...process.env, VALISE_HOME: home, PATH: "/usr/bin:/bin" },
      encoding: "utf8",
      timeout: 10_000,
    });
    server.close();
    return {
      code: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      hits,
    };
  }

  it("prints a command's usage for --help, -h and help <command>, and runs nothing", async () => {
    for (const args of [
      ["login", "--help"],
      ["login", "-h"],
      ["help", "login"],
    ]) {
      const result = await run(args);
      expect(result.code, result.stderr).toBe(0);
      expect(result.hits).toEqual([]);
      expect(result.stdout).toContain("valise login [--origin URL]");
      expect(result.stdout).toContain("--companion-name");
      expect(result.stdout).not.toContain("valise import");
    }
  });

  it("prints every command for --help or help alone, and for an unknown command's --help", async () => {
    for (const args of [["--help"], ["-h"], ["help"], ["nonsense", "--help"]]) {
      const result = await run(args);
      expect(result.code, result.stderr).toBe(0);
      expect(result.stdout).toContain("valise login [--origin URL]");
      expect(result.stdout).toContain("valise hooks token");
    }
    const unknown = await run(["nonsense"]);
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain("valise login [--origin URL]");
  });
});

describe("hooks token", () => {
  const VALISE = path.resolve(__dirname, "../../clients/valise-cli/valise.mjs");
  function hooksToken(scope: string) {
    const home = mkdtempSync(path.join(tmpdir(), "valise-hooks-token-"));
    writeFileSync(
      path.join(home, "cli.json"),
      JSON.stringify({
        origin: "https://valise.example",
        device: "laptop",
        auth: {
          client_id: "c",
          refresh_token: "r",
          access_token: "live",
          expires_at: Date.now() + 3_600_000,
          scope,
        },
      }),
    );
    try {
      const stdout = execFileSync(
        process.execPath,
        [VALISE, "hooks", "token"],
        {
          env: { ...process.env, VALISE_HOME: home },
          stdio: ["ignore", "pipe", "pipe"],
          encoding: "utf8",
        },
      );
      return { code: 0, stdout, stderr: "" };
    } catch (error) {
      const e = error as { status: number; stdout: string; stderr: string };
      return { code: e.status, stdout: e.stdout, stderr: e.stderr };
    }
  }

  it("prints a live token for the hook runner when the sign-in holds hooks:exec", () => {
    const result = hooksToken(
      "search:read transcripts:write transcripts:read hooks:exec",
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      origin: "https://valise.example",
      device: "laptop",
      access_token: "live",
    });
  });

  it("asks for a new sign-in when the one on this machine predates hooks:exec", () => {
    const result = hooksToken("search:read transcripts:write transcripts:read");
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("valise login");
  });

  it("asks for hooks:exec at sign-in", async () => {
    const { CLI_SCOPES } = await cli("auth.mjs");
    expect(CLI_SCOPES.split(" ")).toContain("hooks:exec");
  });
});

describe("import speed and output", () => {
  it("keeps the progress line on one terminal row", async () => {
    const { fitLine } = await cli("ui.mjs");
    const coloured =
      "  \x1b[33m…\x1b[0m Sending existing sessions  12/1094  \x1b[2mClaude Code\x1b[0m";
    expect(fitLine(coloured, 200)).toBe(coloured);
    const cut = fitLine(coloured, 30);
    expect(cut).toBe("  … Sending existing session…");
    expect(cut.length).toBeLessThan(30);
    expect(fitLine(coloured, undefined)).toBe(coloured);
  });

  it("sends several sessions at once, never more than the limit, and saves along the way", async () => {
    const { runImport } = await cli("import.mjs");
    const dir = mkdtempSync(path.join(tmpdir(), "valise-pool-"));
    const claude = path.join(dir, "projects");
    for (let i = 0; i < 20; i++)
      claudeSession(
        claude,
        `0b8f9a52-1c2d-4e5f-8a9b-0c1d2e3f4a${String(i).padStart(2, "0")}`,
        1,
      );
    let inFlight = 0;
    let most = 0;
    let saves = 0;
    const sender = {
      send: async () => {
        inFlight++;
        most = Math.max(most, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight--;
        return "sent";
      },
      save: () => saves++,
    };
    const report = await runImport({
      sender,
      clients: ["claude-code"],
      roots: { claude },
      concurrency: 4,
      saveEvery: 5,
    });
    expect(report).toMatchObject({ found: 20, done: 20, sent: 20 });
    expect(most).toBe(4);
    expect(saves).toBe(5);
  });
});

describe("archives and chat exports", () => {
  type Turn = { kind: string; text: string; tool_name: string | null };
  const shape = (turns: Turn[]) => turns.map((t) => [t.kind, t.tool_name]);

  it("reads Codex custom tool calls, the model, the branch, and harness parts of a user message", async () => {
    const { distillCodex } = await cli("distill.mjs");
    const codex = distillCodex(
      [
        {
          type: "session_meta",
          payload: { id: "c2", cwd: "/w", git: { branch: "me/x" } },
        },
        { type: "turn_context", payload: { model: "gpt-5.6-terra" } },
        {
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [
              {
                type: "input_text",
                text: "<recommended_plugins>\nlinear</recommended_plugins>",
              },
              {
                type: "input_text",
                text: "# AGENTS.md instructions\n\n<INSTRUCTIONS>Use uv</INSTRUCTIONS>",
              },
              {
                type: "input_text",
                text: "<environment_context><cwd>/w</cwd></environment_context>",
              },
            ],
          },
        },
        {
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "rebase onto main" }],
          },
        },
        {
          type: "response_item",
          payload: {
            type: "custom_tool_call",
            name: "apply_patch",
            input: "*** Begin Patch\n*** Update File: a.ts",
          },
        },
      ].map((r) => JSON.stringify(r)),
    );
    expect(codex).toMatchObject({
      sessionId: "c2",
      gitBranch: "me/x",
      model: "gpt-5.6-terra",
    });
    expect(shape(codex.turns)).toEqual([
      ["system", "recommended_plugins"],
      ["system", "Instructions"],
      ["system", "Environment"],
      ["human", null],
      ["tool_call", "apply_patch"],
    ]);
  });

  it("follows a claude.ai conversation's current branch and keeps pasted files out of the prompt", async () => {
    const { distillClaudeAi } = await cli("distill.mjs");
    const root = "00000000-0000-4000-8000-000000000000";
    const message = (
      uuid: string,
      parent: string,
      sender: string,
      content: unknown[],
      attachments: unknown[] = [],
    ) => ({
      uuid,
      parent_message_uuid: parent,
      sender,
      content,
      attachments,
      created_at: "2025-12-09T14:21:27Z",
    });
    const result = distillClaudeAi({
      uuid: "conv-1",
      model: "claude-opus-4-6",
      current_leaf_message_uuid: "a2",
      chat_messages: [
        message(
          "h1",
          root,
          "human",
          [{ type: "text", text: "why does this crawler fail?" }],
          [{ file_name: "", file_type: "txt", extracted_content: "apiKey: k" }],
        ),
        message("a1-old", "h1", "assistant", [
          { type: "text", text: "an abandoned regeneration" },
        ]),
        message("a2", "h1", "assistant", [
          { type: "thinking", thinking: "Look at the config" },
          { type: "tool_use", name: "web_fetch", input: { url: "https://x" } },
          {
            type: "tool_result",
            name: "web_fetch",
            is_error: true,
            content: [{ type: "text", text: "403" }],
          },
          { type: "tool_result", name: "web_fetch", content: [] },
          { type: "token_budget" },
          { type: "text", text: "The key is read-only." },
        ]),
      ],
    });
    expect(result).toMatchObject({
      sessionId: "conv-1",
      model: "claude-opus-4-6",
    });
    expect(shape(result.turns)).toEqual([
      ["system", "Attachment: pasted txt"],
      ["human", null],
      ["thinking", null],
      ["tool_call", "web_fetch"],
      ["tool_error", "web_fetch"],
      ["assistant", null],
    ]);
    expect(result.turns.map((t: Turn) => t.text)).not.toContain(
      "an abandoned regeneration",
    );
  });

  it("follows a ChatGPT conversation from its current node and leaves hidden and tool messages out", async () => {
    const { distillChatGpt } = await cli("distill.mjs");
    const node = (
      id: string,
      parent: string | null,
      message: Record<string, unknown> | null,
    ) => ({ id, parent, message });
    const msg = (
      role: string,
      content: Record<string, unknown>,
      extra: Record<string, unknown> = {},
    ) => ({ author: { role }, content, create_time: 1706109009.4, ...extra });
    const result = distillChatGpt({
      conversation_id: "g1",
      default_model_slug: "gpt-4o",
      current_node: "a2",
      mapping: {
        root: node("root", null, null),
        sys: node(
          "sys",
          "root",
          msg(
            "system",
            { content_type: "text", parts: [""] },
            { metadata: { is_visually_hidden_from_conversation: true } },
          ),
        ),
        ctx: node(
          "ctx",
          "sys",
          msg("user", {
            content_type: "user_editable_context",
            user_instructions: "Answer in Dutch",
          }),
        ),
        u1: node(
          "u1",
          "ctx",
          msg("user", {
            content_type: "multimodal_text",
            parts: [{ asset_pointer: "file-service://x" }, "what is this?"],
          }),
        ),
        old: node(
          "old",
          "u1",
          msg("assistant", { content_type: "text", parts: ["old answer"] }),
        ),
        t1: node(
          "t1",
          "u1",
          msg("assistant", {
            content_type: "thoughts",
            thoughts: [{ summary: "Look", content: "at the image" }],
          }),
        ),
        c1: node(
          "c1",
          "t1",
          msg(
            "assistant",
            { content_type: "code", text: "search('brie')" },
            { recipient: "web" },
          ),
        ),
        r1: node(
          "r1",
          "c1",
          msg("tool", { content_type: "text", parts: ["results"] }),
        ),
        a2: node(
          "a2",
          "r1",
          msg("assistant", { content_type: "text", parts: ["A brie."] }),
        ),
      },
    });
    expect(result).toMatchObject({ sessionId: "g1", model: "gpt-4o" });
    expect(shape(result.turns)).toEqual([
      ["system", "Custom instructions"],
      ["human", null],
      ["thinking", null],
      ["tool_call", "web"],
      ["assistant", null],
    ]);
    expect(result.turns[1].text).toBe("what is this?");
  });

  it("finds each kind of session in an archive once, and sends only those Valise does not hold", async () => {
    const { archiveSessions, createSender, runImport } =
      await cli("import.mjs");
    const dir = mkdtempSync(path.join(tmpdir(), "valise-archive-"));
    const archive = path.join(dir, "archive");
    // The same session in a copy of ~/.claude/projects and a dated folder.
    claudeSession(path.join(archive, "raw"), ID, 3);
    claudeSession(path.join(archive, "daily", "2026-05-16"), ID, 1);
    const subagents = path.join(archive, "raw", "-w-proj", ID, "subagents");
    mkdirSync(subagents, { recursive: true });
    writeFileSync(path.join(subagents, `${ID}.jsonl`), "{}\n");
    const codexDir = path.join(archive, "codex", "2026", "07");
    mkdirSync(codexDir, { recursive: true });
    const rollout = "rollout-2026-07-13T14-16-45-019f5b68";
    writeFileSync(
      path.join(codexDir, `${rollout}.jsonl`),
      `${JSON.stringify({
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "hi" }],
        },
      })}\n`,
    );
    writeFileSync(path.join(codexDir, `${rollout}.jsonl.zst`), "zstd");
    const claudeAi = {
      uuid: "conv-1",
      current_leaf_message_uuid: "h1",
      chat_messages: [
        {
          uuid: "h1",
          sender: "human",
          content: [{ type: "text", text: "hello" }],
        },
      ],
    };
    // The account export and the single-chat file hold the same chat.
    writeFileSync(
      path.join(archive, "claude_export.json"),
      JSON.stringify([claudeAi]),
    );
    mkdirSync(path.join(archive, "desktop"));
    writeFileSync(
      path.join(archive, "desktop", "conversation.json"),
      JSON.stringify(claudeAi),
    );
    writeFileSync(
      path.join(archive, "conversations.json"),
      JSON.stringify([
        {
          conversation_id: "g1",
          current_node: "u1",
          mapping: {
            u1: {
              parent: null,
              message: {
                author: { role: "user" },
                content: { content_type: "text", parts: ["hej"] },
              },
            },
          },
        },
      ]),
    );
    writeFileSync(path.join(archive, "notes.json"), '{"not":"an export"}');

    const found = archiveSessions(archive);
    expect(
      found
        .map((s: { client: string; sessionId: string }) => [
          s.client,
          s.sessionId,
        ])
        .sort(),
    ).toEqual([
      ["chatgpt", "g1"],
      ["claude-ai", "conv-1"],
      ["claude-code", ID],
      ["codex", rollout],
    ]);
    expect(
      found.find((s: { client: string }) => s.client === "claude-code").file,
    ).toContain(`${path.sep}raw${path.sep}`);

    const valise = fakeValise();
    // Valise holds a longer history of this session than the archive does.
    valise.held.set(ID, [{ kind: "human", text: "newer", tool_name: null }]);
    const report = await runImport({
      sender: createSender({
        config: { device: "laptop" },
        api: valise.api,
        stateFile: path.join(dir, "sent.json"),
        repo: () => null,
        log: () => {},
        onlyNew: true,
      }),
      clients: ["claude-code", "codex", "claude-ai", "chatgpt"],
      roots: { archive },
    });
    expect(report).toMatchObject({ found: 4, sent: 3, held: 1, failed: 0 });
    expect(valise.held.get(ID)).toHaveLength(1);
    expect(
      Object.fromEntries(
        valise.posts.map((p) => [p.client as string, p.device]),
      ),
    ).toEqual({
      codex: "laptop",
      "claude-ai": "claude.ai",
      chatgpt: "chatgpt.com",
    });
  });
});

describe("Codex subagents and long imports", () => {
  it("names a subagent's rollout by its own session_meta, not the parent's it repeats", async () => {
    const { distillCodex } = await cli("distill.mjs");
    const child = distillCodex(
      [
        {
          type: "session_meta",
          payload: {
            id: "child",
            cwd: "/w/child",
            forked_from_id: "parent",
            git: { branch: "audit" },
          },
        },
        {
          type: "session_meta",
          payload: { id: "parent", cwd: "/w", git: { branch: "main" } },
        },
      ].map((r) => JSON.stringify(r)),
    );
    expect(child).toMatchObject({
      sessionId: "child",
      cwd: "/w/child",
      gitBranch: "audit",
    });
  });

  it("asks an async token function for a bearer on every request", async () => {
    const { transcriptsApi } = await cli("sync.mjs");
    const seen: string[] = [];
    const server = http.createServer((req, res) => {
      seen.push(req.headers.authorization ?? "");
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as { port: number };
    let n = 0;
    const api = transcriptsApi(
      `http://127.0.0.1:${port}`,
      async () => `t${++n}`,
    );
    const session = { client: "c", device: "d", session_id: "s" };
    expect(await api.get(session)).toBeNull();
    expect(await api.get(session)).toBeNull();
    server.close();
    expect(seen).toEqual(["Bearer t1", "Bearer t2"]);
  });
});

describe("status for the Mac app", () => {
  const VALISE = path.resolve(__dirname, "../../clients/valise-cli/valise.mjs");

  it("keeps a refused sign-in in the heartbeat until a refresh says otherwise", async () => {
    const { watchSessions } = await cli("watch.mjs");
    const dir = mkdtempSync(path.join(tmpdir(), "valise-signin-"));
    const heartbeat = path.join(dir, "watch.json");
    const watcher = watchSessions({
      sender: { send: async () => "unchanged", save: () => {}, count: () => 0 },
      roots: {
        claude: path.join(dir, "none"),
        codex: path.join(dir, "none"),
        opencode: path.join(dir, "none.db"),
        antigravity: [],
      },
      heartbeat,
      log: () => {},
      signInError:
        "Valise no longer accepts this machine's sign-in (invalid_grant)",
    });
    const beat = () => JSON.parse(readFileSync(heartbeat, "utf8"));
    try {
      expect(beat().sign_in_error).toContain("invalid_grant");
      // A refresh that failed for another reason, such as no network.
      watcher.signIn(undefined);
      expect(beat().sign_in_error).toContain("invalid_grant");
      watcher.signIn(null);
      expect(beat().sign_in_error).toBeNull();
    } finally {
      watcher.close();
    }
  });

  it("clears the last error once a full pass sends without one", async () => {
    const { watchSessions } = await cli("watch.mjs");
    const dir = mkdtempSync(path.join(tmpdir(), "valise-last-error-"));
    const heartbeat = path.join(dir, "watch.json");
    claudeSession(path.join(dir, "projects"), ID, 1);
    // Refused until a sign-in, then sent.
    let refused = true;
    const watcher = watchSessions({
      sender: {
        send: async () => (refused ? "failed" : "sent"),
        save: () => {},
        count: () => 0,
      },
      roots: {
        claude: path.join(dir, "projects"),
        codex: path.join(dir, "none"),
        opencode: path.join(dir, "none.db"),
        antigravity: [],
      },
      heartbeat,
      sweepMs: 20,
      log: () => {},
    });
    const beat = () => JSON.parse(readFileSync(heartbeat, "utf8"));
    try {
      await watcher.ready;
      expect(beat().last_error).toBe("a session failed to send");
      refused = false;
      await new Promise((resolve) => setTimeout(resolve, 60));
      await watcher.flush();
      expect(beat().last_error).toBeNull();
      expect(beat().last_sent_at).not.toBeNull();
    } finally {
      watcher.close();
    }
  });

  it("prints the setup as one JSON object, from local files only", () => {
    const home = mkdtempSync(path.join(tmpdir(), "valise-status-json-"));
    writeFileSync(
      path.join(home, "cli.json"),
      JSON.stringify({
        // Unreachable: a status that touched the network would fail or hang.
        origin: "http://127.0.0.1:9",
        device: "laptop",
        auth: {
          client_id: "c",
          refresh_token: "r",
          access_token: "a",
          expires_at: 1,
          scope: "search:read transcripts:write",
        },
      }),
    );
    writeFileSync(
      path.join(home, "watch.json"),
      JSON.stringify({
        pid: process.pid,
        started_at: Date.UTC(2026, 11, 4, 9),
        last_pass_at: Date.UTC(2026, 11, 4, 9, 10),
        last_sent_at: null,
        last_error: "a session failed to send",
        sign_in_error: null,
      }),
    );
    const out = execFileSync(process.execPath, [VALISE, "status", "--json"], {
      env: { ...process.env, VALISE_HOME: home },
      encoding: "utf8",
      timeout: 10_000,
    });
    const status = JSON.parse(out);
    expect(status).toMatchObject({
      origin: "http://127.0.0.1:9",
      device: "laptop",
      config: path.join(home, "cli.json"),
      signed_in: true,
      scope: "search:read transcripts:write",
      sessions_sent: 0,
      agent: { label: "run.valise.watch" },
      watcher: {
        running: true,
        pid: process.pid,
        started_at: "2026-12-04T09:00:00.000Z",
        last_pass_at: "2026-12-04T09:10:00.000Z",
        last_sent_at: null,
        last_error: "a session failed to send",
        sign_in_error: null,
      },
    });
    expect(typeof status.agent.installed).toBe("boolean");
    expect(status.log).toMatch(/watch\.log$/);
    expect(out.trim().split("\n")).toHaveLength(1);
  });

  it("reports no sign-in and no watcher on a fresh machine", async () => {
    const { VERSION } = await cli("version.mjs");
    const home = mkdtempSync(path.join(tmpdir(), "valise-status-fresh-"));
    const status = JSON.parse(
      execFileSync(process.execPath, [VALISE, "status", "--json"], {
        env: { ...process.env, VALISE_HOME: home },
        encoding: "utf8",
      }),
    );
    expect(status).toMatchObject({
      version: VERSION,
      signed_in: false,
      scope: null,
      sessions_sent: 0,
      watcher: { running: false, pid: null, started_at: null },
    });
    const printed = execFileSync(process.execPath, [VALISE, "--version"], {
      encoding: "utf8",
    });
    expect(printed.trim()).toBe(`valise ${VERSION}`);
  });

  it("appends the watcher's output to its log when asked, for an agent inside the app bundle", async () => {
    const { spawn } = await import("node:child_process");
    const home = mkdtempSync(path.join(tmpdir(), "valise-watch-log-"));
    const log = path.join(home, "Library", "Logs", "valise", "watch.log");
    mkdirSync(path.dirname(log), { recursive: true });
    writeFileSync(log, "an earlier line\n");
    const child = spawn(process.execPath, [VALISE, "watch", "--log"], {
      env: { ...process.env, HOME: home, VALISE_HOME: path.join(home, "v") },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let printed = "";
    child.stdout.on("data", (d) => {
      printed += d;
    });
    child.stderr.on("data", (d) => {
      printed += d;
    });
    try {
      const deadline = Date.now() + 10_000;
      while (
        !readFileSync(log, "utf8").includes("valise watch: sending") &&
        Date.now() < deadline
      )
        await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      child.kill();
    }
    const text = readFileSync(log, "utf8");
    expect(text.startsWith("an earlier line\n")).toBe(true);
    expect(text).toContain("Not signed in");
    expect(text).toContain("valise watch: sending new sessions");
    expect(printed).toBe("");
  });

  it("bundles into one CommonJS file, which a Node single-executable needs", async () => {
    const { build } = await import("esbuild");
    const result = await build({
      entryPoints: [VALISE],
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      write: false,
      logLevel: "silent",
    });
    expect(result.errors).toEqual([]);
    expect(result.outputFiles[0].text).toContain("run.valise.watch");
  });
});

describe("writes from a headless machine", () => {
  const VALISE = path.resolve(__dirname, "../../clients/valise-cli/valise.mjs");
  type Hit = {
    method: string;
    url: string;
    headers: http.IncomingHttpHeaders;
    body: string;
  };

  /**
   * Runs the CLI with VALISE_TOKEN against a fake Valise. `answer` gets each
   * tools/call and returns the tool's structured result, or a status.
   */
  async function run(
    args: string[],
    {
      answer = () => ({ id: "todo:tdo_1" }),
      listAnswer = { tools: [] } as unknown,
      env = {},
      stdin,
      home = mkdtempSync(path.join(tmpdir(), "valise-writes-")),
    }: {
      answer?: (name: string, args: Record<string, unknown>) => unknown;
      listAnswer?: unknown;
      env?: Record<string, string | undefined>;
      stdin?: string;
      home?: string;
    } = {},
  ) {
    const hits: Hit[] = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        hits.push({
          method: req.method ?? "",
          url: req.url ?? "",
          headers: req.headers,
          body,
        });
        if (req.method === "PUT") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ id: "asset:x", state: "ready" }));
          return;
        }
        const rpc = JSON.parse(body);
        const result =
          rpc.method === "tools/call"
            ? answer(rpc.params.name, rpc.params.arguments)
            : listAnswer;
        if (typeof result === "number") {
          res.writeHead(result).end();
          return;
        }
        // Answer as one server-sent event, the way /mcp does.
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result:
              result instanceof Error
                ? {
                    isError: true,
                    content: [{ type: "text", text: result.message }],
                  }
                : {
                    structuredContent: result,
                    content: [{ type: "text", text: JSON.stringify(result) }],
                  },
          })}\n\n`,
        );
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as { port: number };
    const origin = `http://127.0.0.1:${port}`;
    const { spawn } = await import("node:child_process");
    const argv = args.map((arg) => (arg === "{origin}" ? origin : arg));
    const child = spawn(process.execPath, [VALISE, ...argv], {
      cwd: home,
      env: {
        ...process.env,
        VALISE_HOME: home,
        VALISE_TOKEN: "minted",
        VALISE_ORIGIN: origin,
        ...env,
      },
    });
    child.stdin.end(stdin ?? "");
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => {
      stdout += c;
    });
    child.stderr.on("data", (c) => {
      stderr += c;
    });
    const code = await new Promise<number | null>((resolve) =>
      child.on("close", resolve),
    );
    server.close();
    const calls = hits
      .filter((h) => h.method === "POST")
      .map((h) => JSON.parse(h.body))
      .filter((rpc) => rpc.method === "tools/call")
      .map((rpc) => rpc.params);
    return { code, stdout, stderr, hits, calls, home, origin };
  }

  it("files a to-do with VALISE_TOKEN, no sign-in on this machine", async () => {
    const result = await run([
      "todo",
      "add",
      "Import",
      "the",
      "notes",
      "--project",
      "valise",
      "--tag",
      "notes",
      "--tag",
      "cloud",
      "--body",
      "From a cloud VM.",
    ]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.hits[0].url).toBe("/mcp");
    expect(result.hits[0].headers.authorization).toBe("Bearer minted");
    expect(result.calls).toEqual([
      {
        name: "create_todo",
        arguments: {
          title: "Import the notes",
          project: "valise",
          body: "From a cloud VM.",
          tags: ["notes", "cloud"],
        },
        _meta: {
          "io.modelcontextprotocol/clientInfo": {
            name: "valise-cli",
            version: "0.1.0",
          },
        },
      },
    ]);
    expect(JSON.parse(result.stdout)).toEqual({ id: "todo:tdo_1" });
  });

  it("saves a memory from a file, titled by its first heading", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "valise-note-"));
    const note = path.join(home, "note.md");
    writeFileSync(note, "# D1 caps a statement at 100 KB\n\nSeen in prod.\n");
    const result = await run(
      ["memory", "add", "--body-file", note, "--tag", "d1", "--type", "fact"],
      { answer: () => ({ id: "memory:mem_1" }) },
    );
    expect(result.code, result.stderr).toBe(0);
    expect(result.calls[0].name).toBe("save_memory");
    expect(result.calls[0].arguments).toEqual({
      title: "D1 caps a statement at 100 KB",
      body: "# D1 caps a statement at 100 KB\n\nSeen in prod.\n",
      type: "fact",
      tags: ["d1"],
    });
  });

  it("reads a body from stdin with -, and refuses a memory without a tag before calling", async () => {
    const piped = await run(
      ["todo", "add", "Piped", "--project", "p", "--body-file", "-"],
      { stdin: "from stdin" },
    );
    expect(piped.code, piped.stderr).toBe(0);
    expect(piped.calls[0].arguments.body).toBe("from stdin");

    const untagged = await run(["memory", "add", "A claim", "--body", "b"]);
    expect(untagged.code).toBe(1);
    expect(untagged.hits).toEqual([]);
    expect(untagged.stderr).toContain("--tag");
  });

  it("saves a bookmark as a source of kind bookmark", async () => {
    const result = await run(
      [
        "bookmark",
        "add",
        "https://example.com/post",
        "--notes",
        "Why it matters.",
        "--project",
        "reading",
      ],
      { answer: () => ({ id: "source:src_1" }) },
    );
    expect(result.code, result.stderr).toBe(0);
    expect(result.calls[0]).toMatchObject({
      name: "save_source",
      arguments: {
        kind: "bookmark",
        url: "https://example.com/post",
        notes: "Why it matters.",
        project: "reading",
      },
    });
  });

  it("uploads each file with its size and SHA-256, then PUTs the bytes to the returned URL", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "valise-files-"));
    const a = path.join(dir, "a.md");
    const b = path.join(dir, "b.pdf");
    writeFileSync(a, "# A\n");
    writeFileSync(b, "%PDF-1.4");
    let n = 0;
    const result = await run(["upload", a, b, "--project", "notes"], {
      answer: (_name, args) => {
        n += 1;
        return {
          id: `asset:ast_${n}`,
          state: "pending",
          upload: {
            method: "PUT",
            // Relative, so the fake need not know its own port.
            url: `/uploads/${n}?token=secret`,
            headers: { "content-type": String(args.content_type) },
          },
        };
      },
    });
    expect(result.code, result.stderr).toBe(0);
    expect(result.calls.map((c) => c.arguments)).toEqual([
      {
        file_name: "a.md",
        size: 4,
        sha256: createHash("sha256").update("# A\n").digest("hex"),
        content_type: "text/markdown",
        project: "notes",
      },
      expect.objectContaining({
        file_name: "b.pdf",
        content_type: "application/pdf",
      }),
    ]);
    const puts = result.hits.filter((h) => h.method === "PUT");
    expect(puts.map((p) => [p.url, p.headers["content-type"], p.body])).toEqual(
      [
        ["/uploads/1?token=secret", "text/markdown", "# A\n"],
        ["/uploads/2?token=secret", "application/pdf", "%PDF-1.4"],
      ],
    );
    // The upload URL is a credential: it never reaches the output.
    expect(result.stdout + result.stderr).not.toContain("secret");
    expect(
      result.stdout
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l).id),
    ).toEqual(["asset:ast_1", "asset:ast_2"]);
  });

  it("calls any tool with a JSON object, and says which scope a 403 lacks", async () => {
    const ok = await run(["call", "list_ready", '{"project":"valise"}'], {
      answer: () => ({ todos: [] }),
    });
    expect(ok.code, ok.stderr).toBe(0);
    expect(ok.calls[0]).toMatchObject({
      name: "list_ready",
      arguments: { project: "valise" },
    });
    expect(JSON.parse(ok.stdout)).toEqual({ todos: [] });

    const forbidden = await run(["call", "save_memory", "{}"], {
      answer: () => 403,
    });
    expect(forbidden.code).toBe(1);
    expect(forbidden.stderr).toContain("VALISE_TOKEN lacks the scope");
    expect(forbidden.stderr).toContain("Connections");
  });

  it("shows a tool's refusal in its own words", async () => {
    const result = await run(
      ["memory", "add", "Status: done", "--body", "b", "--tag", "x"],
      { answer: () => new Error("A status snapshot belongs in a to-do.") },
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("A status snapshot belongs in a to-do.");
  });

  it("without VALISE_TOKEN and without a sign-in, asks for valise login", async () => {
    const result = await run(["todo", "add", "x", "--project", "p"], {
      env: { VALISE_TOKEN: undefined },
    });
    expect(result.code).toBe(1);
    expect(result.hits).toEqual([]);
    expect(result.stderr).toContain("valise login");
  });

  const MINTED = `vls_${"a".repeat(43)}`;

  it("signs in with a token from stdin, then writes with it and no VALISE_TOKEN", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "valise-token-"));
    // The fake's origin is known once it listens; `run` passes it as
    // VALISE_ORIGIN, and login takes it from --origin, so name it there.
    const login = await run(["login", "--token", "-", "--origin", "{origin}"], {
      stdin: `${MINTED}\n`,
      env: { VALISE_TOKEN: undefined },
      home,
    });
    expect(login.code, login.stderr).toBe(0);
    expect(login.hits).toHaveLength(1);
    expect(JSON.parse(login.hits[0].body).method).toBe("tools/list");
    expect(login.hits[0].headers.authorization).toBe(`Bearer ${MINTED}`);
    const file = path.join(home, "cli.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect(saved.origin).toBe(login.origin);
    expect(saved.auth).toEqual({
      kind: "token",
      access_token: MINTED,
      scope: null,
    });

    const todo = await run(
      ["todo", "add", "From", "the", "token", "--project", "p"],
      { env: { VALISE_TOKEN: undefined }, home },
    );
    expect(todo.code, todo.stderr).toBe(0);
    expect(todo.hits[0].headers.authorization).toBe(`Bearer ${MINTED}`);
    expect(todo.calls[0].arguments.title).toBe("From the token");
  });

  it("serves the saved token to the hook runner and reports it in status", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "valise-token-"));
    writeFileSync(
      path.join(home, "cli.json"),
      JSON.stringify({
        origin: "https://valise.example",
        device: "box",
        auth: { kind: "token", access_token: MINTED, scope: null },
      }),
    );
    const env = { ...process.env, VALISE_HOME: home, VALISE_TOKEN: "" };
    const token = JSON.parse(
      execFileSync(process.execPath, [VALISE, "hooks", "token"], {
        env,
        encoding: "utf8",
      }),
    );
    expect(token).toMatchObject({
      origin: "https://valise.example",
      device: "box",
      access_token: MINTED,
    });
    const status = JSON.parse(
      execFileSync(process.execPath, [VALISE, "status", "--json"], {
        env,
        encoding: "utf8",
      }),
    );
    expect(status).toMatchObject({ signed_in: true, sign_in: "token" });
  });

  it("refuses a token on the command line, a malformed one, and one Valise refuses, saving nothing", async () => {
    const argv = await run(["login", "--token", MINTED]);
    expect(argv.code).toBe(1);
    expect(argv.hits).toEqual([]);
    expect(argv.stderr).toContain("stdin");

    const malformed = await run(
      ["login", "--token", "-", "--origin", "{origin}"],
      {
        stdin: "not-a-token",
      },
    );
    expect(malformed.code).toBe(1);
    expect(malformed.hits).toEqual([]);
    expect(malformed.stderr).toContain("vls_");

    const refused = await run(
      ["login", "--token", "-", "--origin", "{origin}"],
      {
        stdin: MINTED,
        listAnswer: 401,
      },
    );
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("refused this token (401)");
    expect(() => readFileSync(path.join(refused.home, "cli.json"))).toThrow();
  });

  it("asks for the write scopes only with login --write", async () => {
    const { CLI_SCOPES, WRITE_SCOPES } = await cli("auth.mjs");
    expect(CLI_SCOPES.split(" ")).not.toContain("todos:write");
    expect(WRITE_SCOPES.split(" ")).toEqual(
      expect.arrayContaining([
        "todos:write",
        "memories:write",
        "sources:write",
        "assets:write",
      ]),
    );
  });
});
