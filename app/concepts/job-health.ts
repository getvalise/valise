/**
 * Unattended jobs say out loud when they stop. Each job reports its outcome
 * here; `get_brief` and the console header read `jobAlerts`, so a stopped
 * backup, embedding drain or nightly clean-up is seen where the person
 * already looks, not only on its own page. The nightly memory review failed
 * silently for nine nights before anyone noticed (2026-11-20 to 11-29); this
 * is the channel that would have said so. Owner decision of 2026-11-29.
 *
 * A row per job and account in `job_health`; `user_id` '' is a system-wide
 * job, shown to the owner and admins only.
 *
 * Retiring a job deletes its rows in the same PR, with a `-- valise:by-hand`
 * migration (`DELETE FROM job_health WHERE job = '<name>'`). A row nothing
 * refreshes any more reads as stale forever, and nothing here can tell a
 * retired job from one whose cron stopped, which is the case this channel
 * exists to report. `transcript_move` was the first: removed in #53, its row
 * deleted by migration 0087.
 */

export type JobOutcome = { ok: true } | { ok: false; error: string };

export type JobOptions = {
  /** The account the job ran for; null or omitted is system-wide. */
  userId?: string | null;
  /** Seconds between expected ok runs. Omitted, the job never goes stale. */
  expectEverySeconds?: number;
  now?: number;
};

/**
 * An ok run rewrites its row at most this often while nothing is wrong, so a
 * job that runs every minute costs a write an hour, not sixty.
 */
export const OK_REFRESH_SECONDS = 3600;
export const ERROR_LENGTH = 500;

/** What a person reads for each job name; an unknown name shows as itself. */
export const JOB_LABELS: Record<string, string> = {
  backup: "Daily backup",
  trim: "Nightly log trim",
  library_cleanup: "Nightly library clean-up",
  upstream: "Nightly skill update check",
  memory_search_sweep: "Nightly memory search clean-up",
  memory_use: "Nightly memory forget-by-use",
  drift_hygiene: "Nightly project and tag clean-up",
  asset_processing: "File processing",
  source_enrichment: "Bookmark enrichment",
  article_images: "Saved article images",
  builtin_sweep: "Built-in skill sync",
  vectors: "Memory embeddings",
  asset_vectors: "File embeddings",
  source_vectors: "Bookmark embeddings",
  otel_export: "Hourly telemetry export",
  otel_retention: "Nightly telemetry clean-up",
};

export function jobLabel(job: string): string {
  return JOB_LABELS[job] ?? job;
}

const now = () => Math.floor(Date.now() / 1000);

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.slice(0, ERROR_LENGTH) || "no message";
}

/**
 * Record one run's outcome. Never throws: a failed health write is logged,
 * and the job it describes carries on.
 */
export async function reportJob(
  db: D1Database,
  job: string,
  outcome: JobOutcome,
  options: JobOptions = {},
): Promise<void> {
  const at = options.now ?? now();
  const userId = options.userId ?? "";
  const every = options.expectEverySeconds ?? null;
  try {
    if (outcome.ok)
      await db
        .prepare(`INSERT INTO job_health (user_id, job, last_ok_at, failures, expect_every, updated_at)
          VALUES (?1, ?2, ?3, 0, ?4, ?3)
          ON CONFLICT (user_id, job) DO UPDATE SET last_ok_at = excluded.last_ok_at,
            failures = 0, expect_every = excluded.expect_every, updated_at = excluded.updated_at
          WHERE job_health.failures > 0 OR job_health.last_ok_at IS NULL
            OR job_health.last_ok_at <= excluded.last_ok_at - ${OK_REFRESH_SECONDS}
            OR job_health.expect_every IS NOT excluded.expect_every`)
        .bind(userId, job, at, every)
        .run();
    else
      await db
        .prepare(`INSERT INTO job_health (user_id, job, last_failed_at, last_error, failures, expect_every, updated_at)
          VALUES (?1, ?2, ?3, ?4, 1, ?5, ?3)
          ON CONFLICT (user_id, job) DO UPDATE SET last_failed_at = excluded.last_failed_at,
            last_error = excluded.last_error, failures = job_health.failures + 1,
            expect_every = COALESCE(excluded.expect_every, job_health.expect_every),
            updated_at = excluded.updated_at`)
        .bind(userId, job, at, outcome.error.slice(0, ERROR_LENGTH), every)
        .run();
  } catch (error) {
    console.error("job health: report failed", job, error);
  }
}

/**
 * Run `run` and report how it went: ok, or failed with the thrown message,
 * which is then rethrown. `failed(result)` lets a job that returns normally
 * still report a stop, such as a report whose reason is not a normal end.
 */
export async function superviseJob<E extends { DB: D1Database }, T>(
  env: E,
  job: string,
  run: (env: E) => Promise<T>,
  options: JobOptions & { failed?: (result: T) => string | null } = {},
): Promise<T> {
  let result: T;
  try {
    result = await run(env);
  } catch (error) {
    await reportJob(env.DB, job, { ok: false, error: message(error) }, options);
    throw error;
  }
  const stop = options.failed?.(result) ?? null;
  await reportJob(
    env.DB,
    job,
    stop === null ? { ok: true } : { ok: false, error: stop },
    options,
  );
  return result;
}

export type JobAlert = {
  job: string;
  label: string;
  scope: "system" | "account";
  /** `failed`: the last run failed. `stale`: no ok run for too long. */
  state: "failed" | "stale";
  /** Unix seconds: the last failure, or the last ok run when stale. */
  since: number | null;
  /** Consecutive failed runs. */
  failures: number;
  error: string | null;
};

/** No ok run for twice the expected gap, plus the write throttle's slack. */
export function staleAfter(expectEvery: number): number {
  return 2 * expectEvery + OK_REFRESH_SECONDS;
}

/**
 * The account's stopped jobs, and the system's when `admin` is true. Omitted,
 * `admin` is whether the account is the owner, which is what a caller without
 * the environment's admin list can know.
 */
export async function jobAlerts(
  db: D1Database,
  userId: string,
  options: { admin?: boolean; now?: number } = {},
): Promise<JobAlert[]> {
  const at = options.now ?? now();
  const admin =
    options.admin === undefined
      ? "EXISTS (SELECT 1 FROM users WHERE user_id = ?1 AND role = 'owner')"
      : options.admin
        ? "1"
        : "0";
  const { results } = await db
    .prepare(`SELECT user_id, job, last_ok_at, last_failed_at, last_error, failures, expect_every
        FROM job_health
       WHERE (user_id = ?1 OR (user_id = '' AND ${admin}))
         AND (failures > 0 OR (expect_every IS NOT NULL AND last_ok_at IS NOT NULL
           AND ?2 - last_ok_at > 2 * expect_every + ${OK_REFRESH_SECONDS}))
       ORDER BY COALESCE(last_failed_at, last_ok_at) DESC, job LIMIT 10`)
    .bind(userId, at)
    .all<{
      user_id: string;
      job: string;
      last_ok_at: number | null;
      last_failed_at: number | null;
      last_error: string | null;
      failures: number;
      expect_every: number | null;
    }>();
  return results.map((row) => ({
    job: row.job,
    label: jobLabel(row.job),
    scope: row.user_id === "" ? "system" : "account",
    state: row.failures > 0 ? "failed" : "stale",
    since: row.failures > 0 ? row.last_failed_at : row.last_ok_at,
    failures: row.failures,
    error: row.failures > 0 ? row.last_error : null,
  }));
}

function utc(seconds: number): string {
  return `${new Date(seconds * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** An error cut to one line of at most `ERROR_LINE` characters. */
export const ERROR_LINE = 160;

function errorLine(error: string): string {
  const line = error.replace(/\s+/g, " ").trim();
  return line.length <= ERROR_LINE
    ? line
    : `${line.slice(0, ERROR_LINE - 1).trimEnd()}…`;
}

/** One alert as a sentence, the same in the brief and the console header. */
export function jobAlertText(alert: JobAlert): string {
  if (alert.state === "stale")
    return `${alert.label} has not succeeded since ${alert.since === null ? "it started" : utc(alert.since)}.`;
  const runs = alert.failures === 1 ? "" : ` ${alert.failures} runs in a row`;
  return `${alert.label} failed${runs}${alert.since === null ? "" : `, last at ${utc(alert.since)}`}${alert.error ? `: ${errorLine(alert.error)}` : "."}`;
}
