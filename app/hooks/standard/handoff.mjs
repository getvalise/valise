#!/usr/bin/env node
// Valise's standard handoff hook (ADR-0023, amendment of 2026-11-30), a
// port of handoff-on-stop.sh from dumkydewilde/tools #107.
//
// When a long session stops, a small model writes a handoff note, so a
// fresh session can continue from the note and git instead of reloading
// the transcript. The Valise hook runner runs this detached, in the
// repository root, with the Stop payload on stdin, and only after its
// gates passed: a git repository, at least 120,000 tokens of context, and
// a change since the last run. It also holds the per-repository lock.
//
// Locally the note is HANDOFF.md at the repository root, for the Herdr
// handoff-md pane. On a cloud VM (CLAUDE_CODE_REMOTE=true), which is
// discarded, no file is written: the note is the run's result, and the
// next session's brief shows it.
//
// It prints nothing. Its cost and result go to $VALISE_HOOK_REPORT.
// HANDOFF_MODEL picks the model (default haiku). Only Node built-ins: this
// file runs from the runner's cache, beside nothing else.

import { spawnSync } from "node:child_process";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const MODEL = process.env.HANDOFF_MODEL || "haiku";
const CLOUD = process.env.CLAUDE_CODE_REMOTE === "true";
const DIGEST_CHARS = 200_000;
/** The server keeps 2 KiB of a result; a cloud note stays under it. */
const CLOUD_RESULT_CHARS = 2000;
const CLAUDE_TIMEOUT_MS = 240_000;

function report(fields) {
  const file = process.env.VALISE_HOOK_REPORT;
  if (file) writeFileSync(file, JSON.stringify(fields));
}

function run(command, args, options = {}) {
  const out = spawnSync(command, args, {
    encoding: "utf8",
    timeout: 15_000,
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  });
  return out.status === 0 ? out.stdout : null;
}

const git = (...args) => run("git", args)?.trimEnd() ?? "";

function readJsonl(file) {
  const rows = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {}
  }
  return rows;
}

/** The latest model call's context: what a resume would have to reread. */
function contextTokens(rows) {
  for (const row of rows.slice(-400).reverse()) {
    const usage = row?.message?.usage;
    if (usage)
      return (
        (usage.input_tokens ?? 0) +
        (usage.cache_read_input_tokens ?? 0) +
        (usage.cache_creation_input_tokens ?? 0)
      );
  }
  return 0;
}

/** User and assistant text, tool calls and tool errors; tool output dropped. */
function digest(rows) {
  const parts = [];
  for (const row of rows) {
    if ((row.type !== "user" && row.type !== "assistant") || row.isMeta)
      continue;
    const content = row.message?.content;
    const blocks =
      typeof content === "string" ? [{ type: "text", text: content }] : content;
    if (!Array.isArray(blocks)) continue;
    for (const block of blocks) {
      if (block?.type === "text")
        parts.push(`\n## ${row.type}\n${String(block.text).slice(0, 4000)}`);
      else if (block?.type === "tool_use")
        parts.push(
          `- tool ${block.name}: ${JSON.stringify(block.input ?? {}).slice(0, 300)}`,
        );
      else if (block?.type === "tool_result" && block.is_error === true)
        parts.push(
          `- tool error: ${(typeof block.content === "string" ? block.content : JSON.stringify(block.content)).slice(0, 300)}`,
        );
    }
  }
  return parts.join("\n").slice(-DIGEST_CHARS);
}

function lastOf(rows, type, field) {
  for (const row of [...rows].reverse())
    if (row.type === type && row[field]) return String(row[field]);
  return null;
}

function minute(date) {
  return date.toISOString().slice(0, 16).replace("T", " ");
}

/** The header the script writes, not the model: when, which session, which commit. */
function header({ rows, session, tokens, root }) {
  const title = lastOf(rows, "ai-title", "aiTitle");
  const prompt = lastOf(rows, "last-prompt", "lastPrompt")
    ?.replace(/\s+/g, " ")
    .slice(0, 200);
  const first = rows.find((row) => row.timestamp)?.timestamp;
  const started = first ? minute(new Date(first)) : null;
  const branch = git("-C", root, "branch", "--show-current") || "detached";
  const head = git("-C", root, "log", "-1", "--format=%h");
  const headTime = git(
    "-C",
    root,
    "log",
    "-1",
    "--format=%cd",
    "--date=format:%F %H:%M",
  );
  const dirty = git("-C", root, "status", "--porcelain")
    .split("\n")
    .filter(Boolean).length;
  return [
    `> Written ${minute(new Date())} UTC by ${MODEL} at ${Math.round(tokens / 1000)}k tokens of context.`,
    `> Session ${title ? `"${title}" ` : ""}\`${session}\`${started ? `, started ${started} UTC` : ""}. Resume with \`claude --resume ${session}\`.`,
    `> Git: \`${branch}\` at \`${head}\` (${headTime}), uncommitted files: ${dirty}. If HEAD has moved, run \`git log ${head}..HEAD\`.`,
    ...(prompt ? [`> Last prompt: ${prompt}`] : []),
    "",
  ].join("\n");
}

function gitState(root) {
  const pr = run("gh", ["pr", "view", "--json", "url", "-q", ".url"], {
    cwd: root,
    timeout: 10_000,
  })?.trim();
  return [
    "$ git status -sb",
    git("-C", root, "status", "-sb").split("\n").slice(0, 40).join("\n"),
    "$ git log --oneline -15",
    git("-C", root, "log", "--oneline", "-15"),
    ...(pr ? [`PR: ${pr}`] : []),
  ].join("\n");
}

function prompt(root, state, transcript) {
  const size = CLOUD
    ? "Keep it under 1,800 characters: it is read back whole by the next session."
    : "Keep it under 60 lines.";
  return `Write HANDOFF.md for the repo at ${root}, so a fresh coding session can continue this work without the transcript below. Output only the Markdown file content, no preamble and no code fence.

Cover:
- Branch, base, and PR link if one exists
- What was done and how it was verified (commands, results)
- What was not done or not verified
- Open decisions for the user
- The exact next command or step

${size} Use identifiers, paths and values exactly as they appear. Only state what the transcript or git state shows. Where the transcript is unclear, say so. Your own working directory and environment are unrelated to this repo; ignore them.

<git_state>
${state}
</git_state>

<transcript>
${transcript}
</transcript>
`;
}

/** The model's Markdown, without a code fence it was asked not to add. */
function unfenced(text) {
  return text
    .trim()
    .replace(/^```(?:markdown|md)?\n/, "")
    .replace(/\n```$/, "")
    .trim();
}

function main() {
  const payload = JSON.parse(readFileSync(0, "utf8") || "{}");
  // A stop that follows a blocked stop is the same turn continuing.
  if (payload.stop_hook_active === true) return 0;
  const transcriptPath = payload.transcript_path;
  if (!transcriptPath) return 0;
  const root = git("rev-parse", "--show-toplevel");
  if (!root) return 0;
  const rows = readJsonl(transcriptPath);
  const tokens = contextTokens(rows);
  const session = payload.session_id ?? "unknown";

  const answer = spawnSync(
    "claude",
    [
      "-p",
      "--model",
      MODEL,
      "--output-format",
      "json",
      "--setting-sources",
      "",
      "--tools",
      "",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--system-prompt",
      "You write handoff notes for software engineers. Output only the requested Markdown.",
    ],
    {
      input: prompt(root, gitState(root), digest(rows)),
      encoding: "utf8",
      // Clear of the repository's .claude/ settings.
      cwd: tmpdir(),
      timeout: CLAUDE_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  let parsed = null;
  try {
    parsed = JSON.parse(answer.stdout);
  } catch {}
  const cost =
    typeof parsed?.total_cost_usd === "number" ? parsed.total_cost_usd : null;
  const body =
    typeof parsed?.result === "string" ? unfenced(parsed.result) : "";
  if (answer.status !== 0 || parsed?.is_error || !body) {
    report({ cost_usd: cost });
    const why =
      answer.error?.message ||
      (answer.stderr || "").trim().slice(-300) ||
      (parsed?.is_error
        ? String(parsed.result).slice(0, 300)
        : "no handoff text");
    process.stderr.write(`claude -p wrote no handoff: ${why}\n`);
    return 1;
  }
  const note = `${header({ rows, session, tokens, root })}\n${body}\n`;
  if (CLOUD) {
    report({ cost_usd: cost, result: note.slice(0, CLOUD_RESULT_CHARS) });
    return 0;
  }
  // Through a temp file under .git, so a dead run leaves nothing in the tree.
  const temp = path.join(
    git("rev-parse", "--absolute-git-dir"),
    `HANDOFF.md.tmp.${process.pid}`,
  );
  try {
    writeFileSync(temp, note);
    renameSync(temp, path.join(root, "HANDOFF.md"));
  } finally {
    rmSync(temp, { force: true });
  }
  report({
    cost_usd: cost,
    result: `HANDOFF.md written, ${note.split("\n").length - 1} lines`,
  });
  return 0;
}

process.exitCode = main();
