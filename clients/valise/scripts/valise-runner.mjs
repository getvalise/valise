#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, hostname } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  outputsRefused,
  parseRunnableContent,
  projectOf,
  relativePathError,
  stopTurn,
} from "./valise-hook.mjs";

/**
 * The runner for runnable hook entries, ADR-0023 "The runner".
 *
 * `valise-hook.mjs` calls `dispatch` on SessionStart, Stop and SessionEnd.
 * `dispatch` reads the cached manifest and nothing else: no network, no git,
 * no download. It evaluates the gates that need only files, spawns each due
 * entry as a detached `valise-runner.mjs run`, and on SessionStart also
 * spawns a detached `valise-runner.mjs sync`. It prints nothing and never
 * throws, so a runnable entry never shows in the session.
 *
 * `sync` fetches the manifest with `hooks:exec`, downloads the files the
 * cache lacks into `<cache>/<sha256>/`, checks each hash, and writes the
 * resolved manifest with a rename. `run` evaluates the git gates, takes the
 * entry's lock for the repo, refuses outputs git would track, runs argv with
 * a timeout, compares tracked files before and after, and reports the run.
 *
 * Everything lives under `~/.cache/valise/hooks/` (`$XDG_CACHE_HOME`, or
 * `VALISE_HOOKS_CACHE` for tests). Failures go to `runs.log` there and to
 * `POST /mcp/hooks/runs`; a report that cannot be sent waits in `outbox/`
 * for the next sync.
 */

const DEFAULT_ORIGIN = "https://app.valise.run";
const RUNNER = fileURLToPath(import.meta.url);
const HEX64 = /^[0-9a-f]{64}$/;
/** ADR-0023: propose_hook takes files of at most 64 KiB. */
const MAX_FILE_BYTES = 64 * 1024;
const MAX_RESULT_BYTES = 2048;
const TRANSCRIPT_TAIL_BYTES = 4 * 1024 * 1024;
const TRANSCRIPT_TAIL_LINES = 400;
const NETWORK_TIMEOUT_MS = 30_000;
const CLI_TIMEOUT_MS = 30_000;
const GIT_TIMEOUT_MS = 10_000;
const KILL_GRACE_MS = 5_000;
const LOG_ROTATE_BYTES = 1024 * 1024;
const DAY_MS = 86_400_000;

export function cacheRoot() {
  if (process.env.VALISE_HOOKS_CACHE) return process.env.VALISE_HOOKS_CACHE;
  const xdg = process.env.XDG_CACHE_HOME;
  return path.join(xdg || path.join(homedir(), ".cache"), "valise", "hooks");
}

const inCache = (...parts) => path.join(cacheRoot(), ...parts);

export function utcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function runId() {
  return `run_${Date.now().toString(36)}_${randomBytes(9).toString("base64url")}`;
}

/** One line in `runs.log`; never throws, because nothing may reach the session. */
export function log(line) {
  try {
    mkdirSync(cacheRoot(), { recursive: true });
    const file = inCache("runs.log");
    try {
      if (statSync(file).size > LOG_ROTATE_BYTES) renameSync(file, `${file}.1`);
    } catch {}
    appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
  } catch {}
}

function writeAtomic(file, text, mode = 0o600) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, text, { mode });
  renameSync(tmp, file);
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function jsonLines(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const rows = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {}
  }
  return rows;
}

// --- The cached manifest ----------------------------------------------------

/** The manifest the last sync wrote, or null when there is none to run. */
export function readCachedManifest() {
  const manifest = readJson(inCache("manifest.json"));
  return manifest && Array.isArray(manifest.entries) ? manifest : null;
}

// --- Daily caps -------------------------------------------------------------

function appendLedger(row) {
  try {
    mkdirSync(inCache("ledger"), { recursive: true });
    appendFileSync(
      inCache("ledger", `${utcDay(row.at)}.jsonl`),
      `${JSON.stringify(row)}\n`,
    );
  } catch {}
}

/**
 * Runs started and cost reported today for one entry: the manifest's
 * cross-machine figures as of the last sync, plus this machine's ledger
 * since then. Two machines can each start one run past a cap before either
 * syncs; ADR-0023 accepts that overshoot.
 */
export function usageToday(manifest, name, now = Date.now()) {
  const day = utcDay(now);
  let runs = 0;
  let cost = 0;
  let since = 0;
  if (manifest.day === day) {
    const today = manifest.entries.find((e) => e.name === name)?.today;
    runs += Number(today?.runs) || 0;
    cost += Number(today?.cost_usd) || 0;
    since = Number(manifest.synced_at) || 0;
  }
  for (const row of jsonLines(inCache("ledger", `${day}.jsonl`))) {
    if (row.name !== name || !(row.at >= since)) continue;
    if (row.kind === "run") runs += 1;
    else if (row.kind === "cost") cost += Number(row.cost_usd) || 0;
  }
  return { runs, cost };
}

// --- Gates that need only files ---------------------------------------------

/** The directory holding `.git` at or above `cwd`, found without running git. */
export function repoRootOf(cwd) {
  if (typeof cwd !== "string" || !cwd) return null;
  let dir = path.resolve(cwd);
  for (;;) {
    if (existsSync(path.join(dir, ".git"))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

function entryKey(name, place) {
  return sha256(`${name}\0${place}`).slice(0, 24);
}

function readState(key) {
  return readJson(inCache("state", `${key}.json`)) ?? {};
}

function writeState(key, state) {
  try {
    writeAtomic(inCache("state", `${key}.json`), JSON.stringify(state));
  } catch {}
}

/**
 * The latest model call's context, in tokens, from the transcript's last 400
 * lines: input plus cache tokens for Claude Code, `last_token_usage` input
 * (which includes cached input) for Codex. null when none is found.
 */
export function contextTokens(transcriptPath) {
  if (typeof transcriptPath !== "string" || !transcriptPath) return null;
  let text;
  let fd;
  try {
    fd = openSync(transcriptPath, "r");
    const size = statSync(transcriptPath).size;
    const start = Math.max(0, size - TRANSCRIPT_TAIL_BYTES);
    const buffer = Buffer.alloc(size - start);
    readSync(fd, buffer, 0, buffer.length, start);
    text = buffer.toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  const lines = text.split("\n").slice(-TRANSCRIPT_TAIL_LINES);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes("tokens")) continue;
    let row;
    try {
      row = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    const usage = row?.message?.usage;
    if (usage && typeof usage.input_tokens === "number") {
      return (
        usage.input_tokens +
        (Number(usage.cache_creation_input_tokens) || 0) +
        (Number(usage.cache_read_input_tokens) || 0)
      );
    }
    const codex = row?.payload?.info?.last_token_usage;
    if (codex && typeof codex.input_tokens === "number") {
      return codex.input_tokens;
    }
  }
  return null;
}

/**
 * Each cached entry for this event, with whether it is due and, when it is
 * not, which gate said so. Reads files only. The git gates and the lock are
 * the detached child's.
 */
export function evaluate({ manifest, event, payload, turn, now = Date.now() }) {
  const results = [];
  let tokens;
  const place = repoRootOf(payload?.cwd) ?? payload?.cwd ?? "";
  for (const entry of manifest.entries) {
    if (entry?.event !== event) continue;
    const parsed = parseRunnableContent(entry);
    if ("error" in parsed) {
      results.push({ name: entry.name, due: false, gate: "invalid" });
      continue;
    }
    const { content } = parsed;
    const skip = (gate) =>
      results.push({ name: content.name, due: false, gate });
    const { gates } = content;
    if (gates.every_turns && !(turn && stopTurn(turn, gates.every_turns))) {
      skip("every_turns");
      continue;
    }
    const used = usageToday(manifest, content.name, now);
    if (used.runs >= content.max_runs_per_day) {
      skip("max_runs_per_day");
      continue;
    }
    if (used.cost > 0 && used.cost >= content.daily_cap_usd) {
      skip("daily_cap_usd");
      continue;
    }
    if (gates.cooldown_minutes) {
      const last = readState(entryKey(content.name, place)).last_started_at;
      if (
        typeof last === "number" &&
        now - last < gates.cooldown_minutes * 60_000
      ) {
        skip("cooldown_minutes");
        continue;
      }
    }
    if (gates.min_context_tokens) {
      if (tokens === undefined)
        tokens = contextTokens(payload?.transcript_path);
      if (tokens === null || tokens < gates.min_context_tokens) {
        skip("min_context_tokens");
        continue;
      }
    }
    results.push({
      name: content.name,
      version_hash: entry.version_hash,
      due: true,
    });
  }
  return results;
}

// --- Credentials, only ever in a detached child -----------------------------

function onPath(command) {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, command);
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return null;
}

/**
 * The engine inside Valise.app (ADR-0027). Stock macOS does not put
 * `~/.local/bin`, where the app links `valise`, on PATH, so someone who
 * installed only the app would otherwise have no CLI here.
 */
function appEngine() {
  for (const apps of [path.join(homedir(), "Applications"), "/Applications"]) {
    const candidate = path.join(apps, "Valise.app/Contents/Resources/valise");
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return null;
}

/**
 * The Valise CLI to ask for a token, or null. `VALISE_CLI` names one; then
 * `valise` on PATH, then the Mac app's engine.
 */
function cliPath() {
  return process.env.VALISE_CLI || onPath("valise") || appEngine();
}

/** Whether a sync has any credential to try, checked without spawning. */
export function credentialsConfigured() {
  return Boolean(process.env.VALISE_TOKEN) || cliPath() !== null;
}

/**
 * A bearer for `hooks:exec`. On a cloud VM, `VALISE_TOKEN` (a console-minted
 * bearer) and `VALISE_ORIGIN`. Elsewhere `valise hooks token`, so OAuth
 * refresh lives in the CLI alone. Throws with the reason when neither works.
 */
function credentials() {
  if (process.env.VALISE_TOKEN) {
    return {
      origin: (process.env.VALISE_ORIGIN || DEFAULT_ORIGIN).replace(/\/+$/, ""),
      token: process.env.VALISE_TOKEN,
      machine: process.env.VALISE_DEVICE || hostname(),
    };
  }
  const cli = cliPath();
  if (!cli) throw new Error("no VALISE_TOKEN and no valise CLI on PATH");
  let out;
  try {
    out = execFileSync(cli, ["hooks", "token"], {
      encoding: "utf8",
      timeout: CLI_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const reason = String(error.stderr ?? "").trim() || error.message;
    throw new Error(`valise hooks token failed: ${reason.slice(0, 300)}`);
  }
  const parsed = JSON.parse(out);
  return {
    origin: String(parsed.origin || DEFAULT_ORIGIN).replace(/\/+$/, ""),
    token: String(parsed.access_token),
    machine: String(parsed.device || hostname()),
  };
}

function headers(creds, session = null) {
  return {
    authorization: `Bearer ${creds.token}`,
    "user-agent": "valise-hook-runner",
    "x-valise-host": hostname().slice(0, 200),
    ...(session ? { "x-valise-session": String(session).slice(0, 200) } : {}),
  };
}

// --- dispatch: what the hook process itself does ----------------------------

function spawnDetached(args) {
  const child = spawn(process.execPath, [RUNNER, ...args], {
    detached: true,
    stdio: "ignore",
    env: process.env,
  });
  child.on("error", (error) => log(`spawn failed: ${error.message}`));
  child.unref();
}

/**
 * Spawn the due entries for this event, and on SessionStart the sync. Prints
 * nothing and never throws; the hook's own output is decided elsewhere.
 * `turn` is the Stop counter's value for this stop.
 */
export function dispatch({ event, payload, turn = null, now = Date.now() }) {
  try {
    if (event === "SessionStart" && credentialsConfigured())
      spawnDetached(["sync"]);
    const manifest = readCachedManifest();
    if (!manifest) return [];
    const results = evaluate({ manifest, event, payload, turn, now });
    const due = results.filter((r) => r.due);
    if (due.length === 0) return results;
    const payloadFile = inCache("payloads", `${runId()}.json`);
    writeAtomic(payloadFile, JSON.stringify(payload ?? {}));
    for (const entry of due)
      spawnDetached(["run", entry.name, entry.version_hash, payloadFile]);
    return results;
  } catch (error) {
    log(`dispatch ${event} failed: ${error.message}`);
    return [];
  }
}

// --- sync -------------------------------------------------------------------

/**
 * The cached copy of one manifest file, downloaded when missing or wrong.
 * Kept under its own name in `<cache>/<sha256>/`, so an interpreter that
 * reads the extension sees the one it was written for. null when the bytes
 * do not hash to what the manifest says.
 */
async function cachedFile(file) {
  const pathError = relativePathError(file?.path, `file "${file?.path}"`);
  if (pathError) throw new Error(pathError);
  if (!HEX64.test(file.sha256))
    throw new Error(`file "${file.path}": bad sha256`);
  const local = inCache(file.sha256, path.basename(file.path));
  try {
    if (sha256(readFileSync(local)) === file.sha256) return local;
    rmSync(local, { force: true });
  } catch {}
  const response = await fetch(file.url, {
    headers: { "user-agent": "valise-hook-runner" },
    signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS),
  });
  if (!response.ok)
    throw new Error(
      `file "${file.path}": download answered ${response.status}`,
    );
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_FILE_BYTES)
    throw new Error(`file "${file.path}": larger than ${MAX_FILE_BYTES} bytes`);
  if (sha256(bytes) !== file.sha256) return null;
  writeAtomic(local, bytes, 0o755);
  chmodSync(local, 0o755);
  return local;
}

export async function sync({ now = Date.now() } = {}) {
  const creds = credentials();
  const response = await fetch(`${creds.origin}/mcp/hooks/manifest`, {
    headers: headers(creds),
    signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS),
  });
  if (response.status === 401 || response.status === 403) {
    // A machine Valise no longer accepts runs nothing it cached before.
    rmSync(inCache("manifest.json"), { force: true });
    log(
      `sync: manifest answered ${response.status}; nothing runs until this machine signs in again with hooks:exec (valise login, or a new VALISE_TOKEN)`,
    );
    return null;
  }
  if (!response.ok) {
    log(`sync: manifest answered ${response.status}; keeping the cached one`);
    return null;
  }
  const body = await response.json();
  const entries = [];
  for (const raw of Array.isArray(body?.entries) ? body.entries : []) {
    const parsed = parseRunnableContent(raw);
    if ("error" in parsed) {
      log(`sync: entry "${raw?.name}" left out: ${parsed.error}`);
      continue;
    }
    if (!HEX64.test(raw.version_hash ?? "")) {
      log(`sync: entry "${raw.name}" left out: bad version_hash`);
      continue;
    }
    const files = [];
    let complete = true;
    for (const file of Array.isArray(raw.files) ? raw.files : []) {
      try {
        const local = await cachedFile(file);
        if (local === null) {
          log(
            `sync: entry "${raw.name}" left out: "${file.path}" does not match its sha256`,
          );
          complete = false;
          break;
        }
        files.push({ path: file.path, sha256: file.sha256, local });
      } catch (error) {
        log(`sync: entry "${raw.name}" left out: ${error.message}`);
        complete = false;
        break;
      }
    }
    if (!complete) continue;
    entries.push({
      ...parsed.content,
      version_hash: raw.version_hash,
      today: {
        runs: Number(raw.today?.runs) || 0,
        cost_usd: Number(raw.today?.cost_usd) || 0,
      },
      files,
    });
  }
  const manifest = {
    origin: creds.origin,
    generated_at: body?.generated_at ?? null,
    synced_at: now,
    day: utcDay(now),
    entries,
  };
  writeAtomic(inCache("manifest.json"), JSON.stringify(manifest, null, 2));
  await flushOutbox(creds);
  prune(manifest, now);
  return manifest;
}

/** Files no current entry names and nothing touched for a day, and old scratch. */
function prune(manifest, now) {
  const kept = new Set(
    manifest.entries.flatMap((e) => e.files.map((f) => f.sha256)),
  );
  let names = [];
  try {
    names = readdirSync(cacheRoot());
  } catch {}
  for (const name of names) {
    if (!HEX64.test(name) || kept.has(name)) continue;
    try {
      if (now - statSync(inCache(name)).mtimeMs > DAY_MS)
        rmSync(inCache(name), { recursive: true, force: true });
    } catch {}
  }
  for (const [dir, maxAge] of [
    ["payloads", DAY_MS],
    ["reports", DAY_MS],
    ["ledger", 3 * DAY_MS],
  ]) {
    let files = [];
    try {
      files = readdirSync(inCache(dir));
    } catch {}
    for (const file of files) {
      try {
        if (now - statSync(inCache(dir, file)).mtimeMs > maxAge)
          rmSync(inCache(dir, file), { force: true });
      } catch {}
    }
  }
}

// --- Reports ----------------------------------------------------------------

async function postReport(creds, report) {
  const response = await fetch(`${creds.origin}/mcp/hooks/runs`, {
    method: "POST",
    headers: {
      ...headers(creds, report.session),
      "content-type": "application/json",
    },
    body: JSON.stringify(report),
    signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS),
  });
  // 400 and 404 will never be accepted; 401, 403, 429 and 5xx may be later.
  if (response.ok || response.status === 400 || response.status === 404) {
    if (!response.ok)
      log(
        `report ${report.run_id}: refused ${response.status} ${(await response.text()).slice(0, 300)}`,
      );
    return true;
  }
  return false;
}

async function sendReport(report) {
  try {
    const creds = credentials();
    report.machine = creds.machine;
    if (await postReport(creds, report)) return;
  } catch (error) {
    log(`report ${report.run_id}: not sent: ${error.message}`);
  }
  try {
    writeAtomic(
      inCache("outbox", `${report.run_id}.json`),
      JSON.stringify(report),
    );
  } catch {}
}

/** Resend what earlier runs could not; the server keys reports on run_id. */
async function flushOutbox(creds) {
  let files = [];
  try {
    files = readdirSync(inCache("outbox"));
  } catch {
    return;
  }
  for (const file of files) {
    const full = inCache("outbox", file);
    const report = readJson(full);
    // started_at is in seconds; Valise refuses a report over a week old.
    if (
      !report ||
      Date.now() / 1000 - report.started_at > (6 * DAY_MS) / 1000
    ) {
      rmSync(full, { force: true });
      continue;
    }
    try {
      if (await postReport(creds, report)) rmSync(full, { force: true });
    } catch {
      return;
    }
  }
}

// --- run: the detached child for one entry ----------------------------------

function git(cwd, args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

function gitOrNull(cwd, args) {
  try {
    return git(cwd, args);
  } catch {
    return null;
  }
}

/** HEAD and the dirty files, for `changed_since_last_run`. */
function fingerprint(repo) {
  const head = gitOrNull(repo, ["rev-parse", "HEAD"])?.trim() ?? "";
  const status = gitOrNull(repo, ["status", "--porcelain=v1", "-z"]) ?? "";
  return sha256(`${head}\0${status}`);
}

/** Tracked files with changes, as `git status` names them. ADR-0023. */
function trackedStatus(repo) {
  return gitOrNull(repo, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=no",
  ]);
}

/** The entries of `after` that `before` does not have, by path. */
export function trackedChanges(before, after) {
  const entries = (raw) => {
    const out = [];
    const parts = raw.split("\0");
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part) continue;
      out.push(part);
      // A rename or copy carries its source as the next field.
      if (part[0] === "R" || part[0] === "C") i += 1;
    }
    return out;
  };
  const had = new Set(entries(before));
  return entries(after)
    .filter((entry) => !had.has(entry))
    .map((entry) => entry.slice(3));
}

function acquireLock(key, timeoutSeconds) {
  const dir = inCache("locks", key);
  try {
    mkdirSync(inCache("locks"), { recursive: true });
    mkdirSync(dir);
  } catch (error) {
    if (error.code !== "EEXIST") return null;
    try {
      // A holder that died leaves its lock; it is stale once the run would
      // have been killed.
      if (
        Date.now() - statSync(dir).mtimeMs <
        timeoutSeconds * 1000 + KILL_GRACE_MS * 2
      )
        return null;
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir);
    } catch {
      return null;
    }
  }
  try {
    writeFileSync(path.join(dir, "pid"), String(process.pid));
  } catch {}
  return dir;
}

function killGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {}
  }
}

function cutBytes(text, max) {
  const buffer = Buffer.from(text, "utf8");
  if (buffer.length <= max) return text;
  return buffer.subarray(0, max).toString("utf8").replace(/�$/, "");
}

/** Run argv with the payload on stdin, killed at the timeout. */
function execute({ content, files, cwd, payload, reportFile }) {
  const local = new Map(files.map((file) => [file.path, file.local]));
  const argv = content.argv.map((arg) =>
    arg.startsWith("./") && local.has(arg.slice(2))
      ? local.get(arg.slice(2))
      : arg,
  );
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    let child;
    try {
      child = spawn(argv[0], argv.slice(1), {
        cwd,
        detached: true,
        stdio: ["pipe", "ignore", "pipe"],
        env: {
          ...process.env,
          VALISE_HOOK_RUN: "1",
          VALISE_HOOK_ENTRY: content.name,
          VALISE_HOOK_REPORT: reportFile,
        },
      });
    } catch (error) {
      finish({
        outcome: "failed",
        result: `could not start ${argv[0]}: ${error.message}`,
      });
      return;
    }
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-MAX_RESULT_BYTES);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(payload ?? {}));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child.pid, "SIGTERM");
      setTimeout(() => killGroup(child.pid, "SIGKILL"), KILL_GRACE_MS).unref();
    }, content.timeout_seconds * 1000);
    child.on("error", (error) => {
      clearTimeout(timer);
      finish({
        outcome: "failed",
        result: `could not start ${argv[0]}: ${error.code ?? error.message}`,
      });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (timedOut)
        finish({
          outcome: "timeout",
          result: `killed after ${content.timeout_seconds} s`,
        });
      else if (code === 0) finish({ outcome: "ok", result: null });
      else
        finish({
          outcome: "failed",
          result: `exited ${code ?? signal}${stderr.trim() ? `: ${stderr.trim()}` : ""}`,
        });
    });
  });
}

/** What the entry wrote to `$VALISE_HOOK_REPORT`, if anything usable. */
function readEntryReport(file) {
  const report = readJson(file);
  rmSync(file, { force: true });
  if (!report || typeof report !== "object") return {};
  const cost = report.cost_usd;
  return {
    cost_usd:
      typeof cost === "number" &&
      Number.isFinite(cost) &&
      cost >= 0 &&
      cost <= 1000
        ? cost
        : null,
    result:
      typeof report.result === "string" && report.result.trim()
        ? report.result.trim()
        : null,
  };
}

/**
 * One run of one entry, from a detached child. Exits without a report when a
 * git gate or the lock says not now; every run that starts is reported.
 */
export async function runEntry(name, versionHash, payloadFile) {
  process.on("SIGHUP", () => {});
  const payload = (payloadFile && readJson(payloadFile)) || {};
  const entry = readCachedManifest()?.entries.find(
    (e) => e.name === name && e.version_hash === versionHash,
  );
  if (!entry) return null;
  const parsed = parseRunnableContent(entry);
  if ("error" in parsed) {
    log(`run ${name}: ${parsed.error}`);
    return null;
  }
  const { content } = parsed;
  const cwd =
    typeof payload.cwd === "string" && payload.cwd && existsSync(payload.cwd)
      ? payload.cwd
      : process.cwd();
  const repo = gitOrNull(cwd, ["rev-parse", "--show-toplevel"])?.trim() || null;
  if (content.gates.git_repo_only && !repo) return null;
  const root = repo ?? cwd;
  // The same key dispatch used for the cooldown.
  const key = entryKey(content.name, repoRootOf(cwd) ?? cwd);
  const state = readState(key);
  const print =
    repo && content.gates.changed_since_last_run ? fingerprint(repo) : null;
  if (print && print === state.fingerprint) return null;

  const lock = acquireLock(key, content.timeout_seconds);
  if (!lock) return null;
  try {
    const startedAt = Date.now();
    writeState(key, {
      ...state,
      last_started_at: startedAt,
      ...(print ? { fingerprint: print } : {}),
    });
    appendLedger({ kind: "run", name: content.name, at: startedAt });
    const id = runId();
    let outcome;
    let result;
    let cost = null;
    const refused = outputsRefused(root, content.outputs);
    if (refused.length) {
      outcome = "failed";
      result = `not run: outputs neither under .git/ nor ignored by git: ${refused.join(", ")}`;
    } else {
      const before = repo ? trackedStatus(repo) : null;
      const reportFile = inCache("reports", `${id}.json`);
      mkdirSync(path.dirname(reportFile), { recursive: true });
      ({ outcome, result } = await execute({
        content,
        files: entry.files ?? [],
        cwd: root,
        payload,
        reportFile,
      }));
      const reported = readEntryReport(reportFile);
      cost = reported.cost_usd ?? null;
      if (reported.result && outcome === "ok") result = reported.result;
      if (repo && before !== null) {
        const after = trackedStatus(repo);
        const changed = after === null ? [] : trackedChanges(before, after);
        if (changed.length) {
          outcome = "violation";
          result = `changed tracked files: ${changed.slice(0, 20).join(", ")}`;
        }
      }
    }
    if (cost !== null)
      appendLedger({
        kind: "cost",
        name: content.name,
        at: Date.now(),
        cost_usd: cost,
      });
    const report = {
      run_id: id,
      name: content.name,
      version_hash: versionHash,
      machine: hostname(),
      session:
        typeof payload.session_id === "string"
          ? payload.session_id.slice(0, 200)
          : null,
      repo: (repo ? projectOf(repo) : null) ?? path.basename(root),
      started_at: Math.floor(startedAt / 1000),
      duration_ms: Math.min(Date.now() - startedAt, 4 * 60 * 60 * 1000),
      outcome,
      cost_usd: cost,
      result: result ? cutBytes(result, MAX_RESULT_BYTES) : null,
    };
    if (outcome !== "ok")
      log(
        `run ${content.name} ${outcome} in ${report.repo}: ${report.result ?? ""}`,
      );
    else
      log(
        `run ${content.name} ok in ${report.repo} (${report.duration_ms} ms)`,
      );
    await sendReport(report);
    return report;
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

// --- Entry point for the detached children -----------------------------------

const invoked = (() => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(RUNNER);
  } catch {
    return false;
  }
})();
// No top-level await, for the same reason as in valise-hook.mjs.
if (invoked) {
  const [command, ...args] = process.argv.slice(2);
  const work =
    command === "sync"
      ? sync()
      : command === "run"
        ? runEntry(args[0], args[1], args[2])
        : Promise.resolve();
  work
    .catch((error) => log(`${command} failed: ${error.message}`))
    .finally(() => process.exit(0));
}
