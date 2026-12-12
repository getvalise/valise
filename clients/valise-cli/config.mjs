import { randomBytes } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir, hostname } from "node:os";
import path from "node:path";

/**
 * The CLI's state on one machine: where Valise is, the OAuth client and its
 * tokens, the device name sent with every transcript, and the login agent
 * that watches for new sessions. One file, mode 0600, under the user's config
 * directory; `VALISE_HOME` moves it. The OS keychain is not used yet.
 */

export function configDir() {
  if (process.env.VALISE_HOME) return process.env.VALISE_HOME;
  const xdg = process.env.XDG_CONFIG_HOME;
  return path.join(xdg || path.join(homedir(), ".config"), "valise");
}

export function configPath() {
  return path.join(configDir(), "cli.json");
}

export const DEFAULTS = Object.freeze({
  origin: "https://app.valise.run",
  device: hostname(),
  auth: null,
});

export function readConfig() {
  try {
    const parsed = JSON.parse(readFileSync(configPath(), "utf8"));
    return { ...DEFAULTS, ...parsed };
  } catch {
    return { ...DEFAULTS };
  }
}

/**
 * Writes the whole file under another name in the same directory and renames
 * it into place, so a reader in another process sees the old file or the new
 * one and never half of one. `readConfig` reads a torn file as "not signed
 * in".
 */
export function writeConfig(config) {
  mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  const file = configPath();
  const temp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    renameSync(temp, file);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // Nothing was written, or the rename already moved it.
    }
    throw error;
  }
  return file;
}

/**
 * How long a lock may be held before another process takes it over. A token
 * refresh, the one thing done under the lock, gives up after
 * `REFRESH_TIMEOUT_MS` in auth.mjs, which has to stay below this.
 */
export const LOCK_STALE_MS = 30_000;
const LOCK_POLL_MS = 50;

export function lockPath() {
  return `${configPath()}.lock`;
}

/**
 * Runs `task` while holding `cli.json.lock`, so one process at a time reads
 * cli.json, changes it and writes it back. `valise watch`, `valise hooks
 * token` and `valise otel-headers` are separate processes that all refresh
 * the one grant kept there.
 *
 * The lock is a file created with `wx`, which fails when it exists, holding
 * the owner's pid and a nonce. A waiter polls every 50 ms. It removes a lock
 * whose process is gone, or one older than `LOCK_STALE_MS`, and tries again;
 * a holder releases only a lock that still carries its nonce. Two waiters
 * that find the same dead lock in the same 50 ms can both take it, which
 * needs a crash mid-refresh and leaves what there was before the lock.
 */
export async function withConfigLock(task) {
  mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  const file = lockPath();
  const nonce = randomBytes(8).toString("hex");
  const deadline = Date.now() + 2 * LOCK_STALE_MS;
  for (;;) {
    try {
      const fd = openSync(file, "wx", 0o600);
      try {
        writeSync(fd, JSON.stringify({ pid: process.pid, nonce }));
      } finally {
        closeSync(fd);
      }
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    if (lockIsStale(file)) {
      try {
        unlinkSync(file);
      } catch {
        // Another waiter removed it first.
      }
      continue;
    }
    if (Date.now() > deadline)
      throw new Error(
        `Another valise process has held ${file} for a minute; try again.`,
      );
    await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
  }
  try {
    return await task();
  } finally {
    if (readLock(file)?.nonce === nonce) {
      try {
        unlinkSync(file);
      } catch {
        // Taken over as stale and released by its new holder.
      }
    }
  }
}

function readLock(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function lockIsStale(file) {
  let age;
  try {
    age = Date.now() - statSync(file).mtimeMs;
  } catch {
    // Released between the failed create and this look; the retry creates it.
    return false;
  }
  if (age > LOCK_STALE_MS) return true;
  // An empty file is a lock its owner has created and not yet written.
  const pid = readLock(file)?.pid;
  if (!Number.isInteger(pid)) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    // EPERM is a live process this user may not signal.
    return error.code === "ESRCH";
  }
}
