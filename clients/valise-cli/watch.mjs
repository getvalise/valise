import { existsSync, watch, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { configDir } from "./config.mjs";
import {
  antigravityCwd,
  antigravityRoots,
  CLIENTS,
  openCodeDbPath,
  runImport,
} from "./import.mjs";

/**
 * Sends sessions as their clients write them. Claude Code and Codex append
 * to one JSONL file per session, so a change to such a file sends that
 * session once the file has been quiet for `debounceMs`. OpenCode keeps one
 * SQLite file, so a change to it sends OpenCode's sessions. A full pass runs
 * at start and every `sweepMs`, which catches events the OS dropped and
 * retries what failed.
 *
 * Nothing here sits between a client and its model: when the watcher is
 * down, sessions are sent on its next pass, and the clients never notice.
 */

export function heartbeatPath() {
  return path.join(configDir(), "watch.json");
}

/** The Claude Code, Codex or Antigravity session a changed file is, or null. */
export function sessionForFile(client, root, name) {
  if (!name?.endsWith(".jsonl")) return null;
  const parts = name.split(path.sep);
  const base = parts[parts.length - 1];
  // Claude Code keeps subagent transcripts in subdirectories; import skips them too.
  if (client === "claude-code") {
    if (parts.length !== 2) return null;
    if (!/^[0-9a-f]{8}-[0-9a-f-]{27}\.jsonl$/.test(base)) return null;
  }
  if (client === "antigravity") {
    if (
      parts.length !== 4 ||
      parts[1] !== ".system_generated" ||
      parts[2] !== "logs" ||
      (base !== "transcript_full.jsonl" && base !== "transcript.jsonl")
    )
      return null;
    const logsDir = path.join(root, parts[0], ".system_generated", "logs");
    const full = path.join(logsDir, "transcript_full.jsonl");
    return {
      client,
      file:
        base === "transcript_full.jsonl" || existsSync(full)
          ? full
          : path.join(logsDir, base),
      sessionId: parts[0],
    };
  }
  return {
    client,
    file: path.join(root, name),
    sessionId: base.replace(/\.jsonl$/, ""),
  };
}

export function watchSessions({
  sender,
  roots = {},
  debounceMs = 3000,
  sweepMs = 10 * 60 * 1000,
  heartbeat = heartbeatPath(),
  log = console.error,
  signInError = null,
}) {
  const claudeRoot =
    roots.claude ?? path.join(homedir(), ".claude", "projects");
  const codexRoot = roots.codex ?? path.join(homedir(), ".codex", "sessions");
  const openCodeDb = roots.opencode ?? openCodeDbPath();
  const agyRoots =
    roots.antigravity === undefined
      ? antigravityRoots()
      : Array.isArray(roots.antigravity)
        ? roots.antigravity
        : roots.antigravity
          ? [roots.antigravity]
          : [];
  const beat = {
    pid: process.pid,
    started_at: Date.now(),
    last_pass_at: null,
    last_sent_at: null,
    sent: 0,
    last_error: null,
    // Why Valise refused this machine's sign-in, until a refresh succeeds;
    // what `valise status` and the Mac app show as "sign in again".
    sign_in_error: signInError,
  };
  const writeBeat = () => {
    try {
      writeFileSync(heartbeat, JSON.stringify(beat));
    } catch {}
  };

  // One send at a time, so two events for one session never race.
  let chain = Promise.resolve();
  const enqueue = (job) => {
    chain = chain.then(job).catch((error) => {
      beat.last_error = error.message;
      log(`valise: ${error.message}`);
    });
    return chain;
  };
  const record = (outcome) => {
    if (outcome === "sent") {
      beat.sent++;
      beat.last_sent_at = Date.now();
    }
    if (outcome === "failed") beat.last_error = "a session failed to send";
  };

  const timers = new Map();
  const later = (key, job, delay = debounceMs) => {
    clearTimeout(timers.get(key));
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        enqueue(job);
      }, delay),
    );
  };

  const passJob = (clients) => async () => {
    const report = await runImport({ sender, clients, roots });
    for (const outcome of ["sent", "failed"])
      for (let i = 0; i < report[outcome]; i++) record(outcome);
    // A full pass retries every session, so its outcome replaces an error
    // from before it, such as sends refused until a sign-in.
    if (!report.failed) beat.last_error = null;
    beat.last_pass_at = Date.now();
    writeBeat();
  };
  const pass = () => enqueue(passJob(CLIENTS));

  const watchers = [];
  const watchTree = (client, root) => {
    try {
      watchers.push(
        watch(root, { recursive: true }, (_event, name) => {
          const session = sessionForFile(client, root, name);
          if (!session) return;
          later(session.file, async () => {
            if (client === "antigravity" && !session.cwd) {
              session.cwd = await antigravityCwd(
                path.dirname(root),
                session.sessionId,
              );
            }
            record(await sender.send(session));
            sender.save();
            writeBeat();
          });
        }),
      );
    } catch {
      log(
        `valise: not watching ${root}; it does not exist yet. The ${sweepMs / 60000}-minute pass covers it.`,
      );
    }
  };
  watchTree("claude-code", claudeRoot);
  watchTree("codex", codexRoot);
  for (const agyRoot of agyRoots)
    watchTree("antigravity", path.join(agyRoot, "brain"));
  try {
    watchers.push(
      watch(path.dirname(openCodeDb), (_event, name) => {
        if (name?.startsWith(path.basename(openCodeDb)))
          later("opencode", passJob(["opencode"]), debounceMs * 5);
      }),
    );
  } catch {}

  writeBeat();
  const ready = pass();
  const sweep = setInterval(() => pass(), sweepMs);
  log(
    `valise watch: sending new sessions from ${claudeRoot}, ${codexRoot}, ${openCodeDb}${agyRoots.length ? ` and ${agyRoots.join(", ")}` : ""}`,
  );

  return {
    ready,
    flush: () => chain,
    /**
     * Record the sign-in's state: the refusal's reason, or null once it
     * works. Undefined, an attempt that said nothing either way, keeps it.
     */
    signIn(reason) {
      if (reason === undefined || beat.sign_in_error === reason) return;
      beat.sign_in_error = reason;
      writeBeat();
    },
    close() {
      clearInterval(sweep);
      for (const timer of timers.values()) clearTimeout(timer);
      for (const watcher of watchers) watcher.close();
    },
  };
}
