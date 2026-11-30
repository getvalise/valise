#!/usr/bin/env node
// Generated from app/hooks/standard/transcript-upload.src.mjs by scripts/build-standard-hooks.mjs; do not edit.
// It bundles the Valise CLI's distiller and resume handshake, so this one
// file is everything the hook runs.
// app/hooks/standard/transcript-upload.src.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { hostname as hostname2 } from "node:os";

// clients/valise-cli/distill.mjs
var SUMMARY_LENGTH = 200;
var ERROR_LENGTH = 4e3;
var TEXT_LENGTH = 6e4;
function summarizeInput(input) {
  if (input === null || input === void 0) return "";
  if (typeof input === "string") return clip(oneLine(input), SUMMARY_LENGTH);
  if (typeof input !== "object") return clip(String(input), SUMMARY_LENGTH);
  for (const key of [
    "command",
    "description",
    "query",
    "file_path",
    "path",
    "pattern",
    "url",
    "prompt",
    "id",
    "name",
    "title"
  ]) {
    const value = Array.isArray(input[key]) && input[key].every((v) => typeof v === "string") ? input[key].join(" ") : input[key];
    if (typeof value === "string" && value.trim()) {
      return clip(`${key}: ${oneLine(value)}`, SUMMARY_LENGTH);
    }
  }
  return clip(oneLine(JSON.stringify(input)), SUMMARY_LENGTH);
}
function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((block) => {
    if (typeof block === "string") return block;
    if (block && typeof block === "object") {
      if (block.type === "text" && typeof block.text === "string")
        return block.text;
      if ((block.type === "input_text" || block.type === "output_text") && typeof block.text === "string")
        return block.text;
    }
    return "";
  }).filter(Boolean).join("\n");
}
var REMINDER = /<system-reminder>([\s\S]*?)<\/system-reminder>|<system_instruction>([\s\S]*?)<\/system_instruction>/g;
function stripReminders(text) {
  return text.replace(REMINDER, "").trim();
}
function remindersIn(text) {
  return [...text.matchAll(REMINDER)].map((match) => (match[1] ?? match[2]).trim()).filter(Boolean);
}
function reminderLabel(text) {
  if (/^(Codebase and user instructions|Contents of )/.test(text))
    return "Instructions";
  if (text.startsWith("As you answer the user's questions")) return "Context";
  if (/^Called the \w+ tool/.test(text)) return "Attached file";
  if (text.startsWith("Attribution for git commits")) return "Attribution";
  return "Reminder";
}
function pushSystem(turns, seen, label, text, at) {
  const body = typeof text === "string" ? text.trim() : "";
  if (!body || seen.has(body)) return;
  seen.add(body);
  const name = label.length > 200 ? `\u2026${label.slice(-199)}` : label;
  turns.push(turn("system", body, name, at));
}
var BOUNDARY = "__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__";
function attachmentTexts(attachment) {
  const a = attachment ?? {};
  const strings = (value) => Array.isArray(value) ? value.filter((v) => typeof v === "string").join("\n\n") : typeof value === "string" ? value : "";
  switch (a.type) {
    case "prompt_snapshot":
      return [
        [
          "System prompt",
          (Array.isArray(a.systemPrompt) ? a.systemPrompt : []).filter(
            (part) => typeof part === "string" && part.trim() !== BOUNDARY
          ).map((part) => part.trim()).join("\n\n")
        ]
      ];
    case "instructions":
      return (a.files ?? []).map((file) => [
        file?.path ?? "Instructions",
        strings(file?.content)
      ]);
    case "nested_memory":
      return [
        [
          a.content?.path ?? a.path ?? "Instructions",
          strings(a.content?.content)
        ]
      ];
    case "hook_additional_context":
      return [["Hook context", strings(a.content)]];
    case "skill_listing":
      return [["Skill list", strings(a.content)]];
    case "invoked_skills":
      return (a.skills ?? []).map((skill) => [
        `Skill ${skill?.name ?? ""}`.trim(),
        strings(skill?.content)
      ]);
    case "mcp_instructions_delta":
      return [["MCP server instructions", strings(a.addedBlocks)]];
    case "agent_listing_delta":
      return [["Agent list", strings(a.addedLines)]];
    case "session_context":
      return [
        [
          "Session context",
          Object.values(a.context ?? {}).filter((v) => typeof v === "string").join("\n\n")
        ]
      ];
    case "environment":
      return [
        [
          "Environment",
          Object.entries(a.snapshot ?? {}).filter(([, v]) => v !== null && v !== "" && typeof v !== "object").map(([k, v]) => `${k}: ${v}`).join("\n")
        ]
      ];
    case "model":
    case "silent_turn_reminder":
    case "batching_reminder_sent":
      return [[a.type === "model" ? "Model" : "Reminder", strings(a.text)]];
    case "date":
      return [["Date", strings(a.date)]];
    default:
      return [];
  }
}
function distillMessages(messages, { at = null, tools = /* @__PURE__ */ new Map(), seen = /* @__PURE__ */ new Set() } = {}) {
  const turns = [];
  for (const message of messages ?? []) {
    if (!message || typeof message !== "object") continue;
    const content = message.content;
    if (message.role === "user") {
      if (typeof content === "string") {
        const text = stripReminders(content);
        if (text) turns.push(turn("human", text, null, at));
        for (const reminder of remindersIn(content))
          pushSystem(turns, seen, reminderLabel(reminder), reminder, at);
        continue;
      }
      if (!Array.isArray(content)) continue;
      const texts = [];
      const reminders = [];
      for (const block of content) {
        if (!block || typeof block !== "object") continue;
        if (block.type === "text" && typeof block.text === "string") {
          const text = stripReminders(block.text);
          if (text) texts.push(text);
          reminders.push(...remindersIn(block.text));
        } else if (block.type === "tool_result") {
          if (block.is_error === true) {
            turns.push(
              turn(
                "tool_error",
                clip(textOf(block.content) || "(no output)", ERROR_LENGTH),
                tools.get(block.tool_use_id) ?? "unknown",
                at
              )
            );
          }
        }
      }
      if (texts.length) turns.push(turn("human", texts.join("\n"), null, at));
      for (const reminder of reminders)
        pushSystem(turns, seen, reminderLabel(reminder), reminder, at);
    } else if (message.role === "assistant") {
      if (typeof content === "string") {
        if (content.trim())
          turns.push(turn("assistant", content.trim(), null, at));
        continue;
      }
      if (!Array.isArray(content)) continue;
      for (const block of content) {
        if (!block || typeof block !== "object") continue;
        if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
          turns.push(turn("assistant", block.text.trim(), null, at));
        } else if (block.type === "thinking" && typeof block.thinking === "string" && block.thinking.trim()) {
          turns.push(turn("thinking", block.thinking.trim(), null, at));
        } else if (block.type === "tool_use") {
          if (typeof block.id === "string") tools.set(block.id, block.name);
          turns.push(
            turn(
              "tool_call",
              summarizeInput(block.input),
              String(block.name ?? "unknown"),
              at
            )
          );
        }
      }
    }
  }
  return turns;
}
function distillClaudeCode(lines) {
  const tools = /* @__PURE__ */ new Map();
  const seen = /* @__PURE__ */ new Set();
  const turns = [];
  const meta = { sessionId: null, cwd: null, gitBranch: null, model: null };
  for (const line of lines) {
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (!record || typeof record !== "object") continue;
    if (record.sessionId && !meta.sessionId) meta.sessionId = record.sessionId;
    if (record.cwd && !meta.cwd) meta.cwd = record.cwd;
    if (record.gitBranch && !meta.gitBranch) meta.gitBranch = record.gitBranch;
    if (record.isSidechain === true) continue;
    const at = seconds(record.timestamp);
    const hook = record.type === "attachment" ? record.attachment : null;
    if (hook?.type === "hook_blocking_error" && (hook.hookEvent === "Stop" || hook.hookEvent === "SubagentStop")) {
      const message = String(hook.blockingError?.blockingError ?? "").trim();
      turns.push(
        turn("human", `${hook.hookEvent} hook feedback:
${message}`, null, at)
      );
      continue;
    }
    if (record.type === "attachment") {
      for (const [label, text] of attachmentTexts(record.attachment))
        pushSystem(turns, seen, label, text, at);
      continue;
    }
    if (record.isMeta === true) {
      const content = record.message?.content;
      const text = (typeof content === "string" ? content : textOf(content)).trim();
      if (text && !/^(Stop hook feedback:|SubagentStop hook feedback:|\[Image|<local-command-caveat>|Caveat: )/.test(
        text
      )) {
        const label = text.startsWith("Base directory for this skill:") ? "Skill" : text.startsWith("Another Claude session sent a message") ? "Message from another session" : "Injected message";
        pushSystem(turns, seen, label, stripReminders(text) || text, at);
      }
      continue;
    }
    if (record.type === "user" || record.type === "assistant") {
      const message = record.message;
      if (!message || typeof message !== "object") continue;
      if (record.type === "assistant" && typeof message.model === "string" && !meta.model)
        meta.model = message.model;
      turns.push(
        ...distillMessages([{ role: record.type, content: message.content }], {
          at,
          tools,
          seen
        })
      );
    } else if (record.type === "system" && record.subtype === "api_error") {
      turns.push(
        turn(
          "api_error",
          clip(String(record.content ?? "API error"), ERROR_LENGTH),
          null,
          at
        )
      );
    }
  }
  return { ...meta, turns: dedupe(turns) };
}
function turn(kind, text, toolName, at) {
  return { kind, text: clip(text, TEXT_LENGTH), tool_name: toolName, at };
}
function dedupe(turns) {
  return turns.filter((current, index) => {
    const previous = turns[index - 1];
    return !(previous && previous.kind === current.kind && previous.text === current.text && previous.tool_name === current.tool_name);
  });
}
function seconds(value) {
  if (typeof value === "number")
    return Math.floor(value > 1e10 ? value / 1e3 : value);
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : Math.floor(parsed / 1e3);
  }
  return null;
}
function oneLine(text) {
  return text.replace(/\s+/g, " ").trim();
}
function clip(text, max) {
  return text.length > max ? `${text.slice(0, max - 1)}\u2026` : text;
}

// clients/valise-cli/import.mjs
import { execFileSync } from "node:child_process";
import path from "node:path";

// clients/valise-cli/config.mjs
import { homedir, hostname } from "node:os";
var DEFAULTS = Object.freeze({
  origin: "https://app.valise.run",
  device: hostname(),
  auth: null
});

// clients/valise-cli/sync.mjs
import { createHash } from "node:crypto";
var TRANSCRIPTS_PATH = "/mcp/transcripts";
var DivergedHistory = class extends Error {
};
var TURNS_PER_WRITE = 500;
function turnHash(turn2) {
  return createHash("sha256").update(JSON.stringify([turn2.kind, turn2.tool_name ?? "", turn2.text])).digest("hex");
}
function commonPrefix(turns, hashes) {
  let n = 0;
  while (n < turns.length && n < hashes.length && turnHash(turns[n]) === hashes[n])
    n++;
  return n;
}
async function pushTurns(api, session, turns, { from = null, onlyNew = false } = {}) {
  if (turns.length === 0) return { skipped: true, reason: "no turns" };
  let start = from;
  let replace = false;
  if (start === null) {
    const state = await api.get(session);
    if (onlyNew && state !== null)
      return {
        skipped: true,
        reason: "held already",
        turn_count: state.turn_count
      };
    start = state === null ? 0 : commonPrefix(turns, state.hashes);
    if (state !== null && start === state.turn_count && start === turns.length) {
      return { skipped: true, reason: "held already", turn_count: start };
    }
    replace = state !== null && start < state.turn_count;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await postFrom(api, session, turns, start, replace);
    if (result.status !== 409) return result;
    const hashes = result.body.hashes ?? [];
    start = commonPrefix(turns, hashes);
    if (start === turns.length && start === hashes.length) {
      return { skipped: true, reason: "held already", turn_count: start };
    }
    replace = start < hashes.length;
  }
  throw new DivergedHistory(
    `Valise refused the session twice at ${TRANSCRIPTS_PATH}; its history differs from this machine's.`
  );
}
async function postFrom(api, session, turns, start, replace = false) {
  let result = null;
  for (let at = start; at < turns.length; at += TURNS_PER_WRITE) {
    const slice = turns.slice(at, at + TURNS_PER_WRITE);
    const body = { ...session, from: at, turns: slice };
    if (replace && at === start) body.replace = true;
    result = await api.post(body);
    if (result.status === 409) return result;
    if (result.status !== 200) {
      throw new Error(
        `${TRANSCRIPTS_PATH} answered ${result.status}: ${JSON.stringify(result.body)}`
      );
    }
  }
  return result ?? { status: 200, body: { appended: 0 } };
}
function transcriptsApi(origin, token) {
  const base = origin.replace(/\/+$/, "");
  const headers = async () => ({
    authorization: `Bearer ${typeof token === "function" ? await token() : token}`,
    "content-type": "application/json"
  });
  return {
    async get(session) {
      const url = new URL(`${base}${TRANSCRIPTS_PATH}`);
      url.search = new URLSearchParams({
        client: session.client,
        device: session.device,
        session: session.session_id
      }).toString();
      const response = await fetch(url, { headers: await headers() });
      if (response.status === 404) return null;
      if (!response.ok)
        throw new Error(
          `${TRANSCRIPTS_PATH} answered ${response.status}: ${await response.text()}`
        );
      return response.json();
    },
    async post(body) {
      const response = await fetch(`${base}${TRANSCRIPTS_PATH}`, {
        method: "POST",
        headers: await headers(),
        body: JSON.stringify(body)
      });
      return {
        status: response.status,
        body: await response.json().catch(() => ({}))
      };
    }
  };
}

// clients/valise-cli/import.mjs
function repoName(cwd) {
  try {
    const common = execFileSync(
      "git",
      ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2e3 }
    ).trim();
    const dir = path.basename(common) === ".git" ? path.dirname(common) : common;
    return path.basename(dir).replace(/\.git$/, "") || null;
  } catch {
    return null;
  }
}

// app/hooks/standard/transcript-upload.src.mjs
var DEFAULT_ORIGIN = "https://app.valise.run";
function sent(count) {
  return `${count} new ${count === 1 ? "turn" : "turns"}`;
}
function report(fields) {
  const file = process.env.VALISE_HOOK_REPORT;
  if (file) writeFileSync(file, JSON.stringify(fields));
}
async function main() {
  const token = process.env.VALISE_TOKEN;
  if (!token) return 0;
  const payload = JSON.parse(readFileSync(0, "utf8") || "{}");
  if (!payload.transcript_path) return 0;
  const lines = readFileSync(payload.transcript_path, "utf8").split("\n");
  const distilled = distillClaudeCode(lines);
  const sessionId = distilled.sessionId ?? payload.session_id;
  if (!sessionId || distilled.turns.length === 0) return 0;
  const cwd = distilled.cwd ?? payload.cwd ?? null;
  const api = transcriptsApi(
    process.env.VALISE_ORIGIN || DEFAULT_ORIGIN,
    token
  );
  const result = await pushTurns(
    api,
    {
      client: "claude-code",
      device: process.env.VALISE_DEVICE || hostname2(),
      session_id: sessionId,
      cwd,
      git_branch: distilled.gitBranch ?? null,
      project: cwd ? repoName(cwd) : null,
      model: distilled.model ?? null
    },
    distilled.turns
  );
  const total = distilled.turns.length;
  report({
    result: result.skipped ? `held already (${total} turns in Valise)` : `${sent(result.body?.appended ?? 0)} sent (${total} in Valise)`
  });
  return 0;
}
main().then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    process.stderr.write(`transcript upload failed: ${error.message}
`);
    process.exitCode = 1;
  }
);
