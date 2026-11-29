import { nowSeconds } from "~/r2/objects";

/**
 * What the runner reported (ADR-0023, amendment of 2026-11-30): an entry's
 * runs, cost per day and today's use against its caps for the console, and
 * the results, failures and suspensions the next session's brief names.
 * Reports land in `hook_runs` through `recordHookRun`; this only reads.
 */

export const RECENT_RUNS = 20;
export const RUN_DAYS = 7;
/** A result in the brief other than the newest is cut here; the console holds all of it. */
export const BRIEF_RESULT_CHARS = 400;
export const BRIEF_FAILURES = 3;
const BRIEF_RESULTS = 5;

export type RunOutcome = "ok" | "failed" | "timeout" | "violation";

export type HookRun = {
  runId: string;
  versionHash: string;
  machine: string;
  session: string | null;
  repo: string | null;
  startedAt: number;
  durationMs: number;
  outcome: RunOutcome;
  costUsd: number | null;
  result: string | null;
};

export type RunDay = {
  /** `YYYY-MM-DD`, UTC. */
  day: string;
  runs: number;
  failures: number;
  costUsd: number;
};

export type EntryRuns = {
  recent: HookRun[];
  days: RunDay[];
  today: { runs: number; costUsd: number };
};

const RUN_COLUMNS = `run_id AS runId, version_hash AS versionHash, machine, session,
  repo, started_at AS startedAt, duration_ms AS durationMs, outcome,
  cost_microusd AS costMicrousd, result`;

type RunRow = Omit<HookRun, "costUsd"> & { costMicrousd: number | null };

function fromRow({ costMicrousd, ...row }: RunRow): HookRun {
  return {
    ...row,
    costUsd: costMicrousd === null ? null : costMicrousd / 1_000_000,
  };
}

export function utcDay(seconds: number): string {
  return new Date(seconds * 1000).toISOString().slice(0, 10);
}

/** Seconds at 00:00 UTC of the day holding `seconds`. */
function dayStart(seconds: number): number {
  return seconds - (seconds % 86_400);
}

/** One entry's last runs, its last week by day, and today against its caps. */
export async function readEntryRuns(
  db: D1Database,
  userId: string,
  runnableId: string,
  now = nowSeconds(),
): Promise<EntryRuns> {
  const since = dayStart(now) - (RUN_DAYS - 1) * 86_400;
  const [recent, days] = await db.batch([
    db
      .prepare(
        `SELECT ${RUN_COLUMNS} FROM hook_runs
          WHERE user_id = ? AND runnable_id = ?
          ORDER BY started_at DESC, run_id LIMIT ?`,
      )
      .bind(userId, runnableId, RECENT_RUNS),
    db
      .prepare(
        `SELECT date(started_at, 'unixepoch') AS day, count(*) AS runs,
                sum(outcome <> 'ok') AS failures,
                coalesce(sum(cost_microusd), 0) AS costMicrousd
           FROM hook_runs
          WHERE user_id = ? AND runnable_id = ? AND started_at >= ?
          GROUP BY day ORDER BY day DESC`,
      )
      .bind(userId, runnableId, since),
  ]);
  const byDay = (
    days.results as {
      day: string;
      runs: number;
      failures: number;
      costMicrousd: number;
    }[]
  ).map((row) => ({
    day: row.day,
    runs: row.runs,
    failures: row.failures,
    costUsd: row.costMicrousd / 1_000_000,
  }));
  const today = byDay.find((row) => row.day === utcDay(now));
  return {
    recent: (recent.results as RunRow[]).map(fromRow),
    days: byDay,
    today: { runs: today?.runs ?? 0, costUsd: today?.costUsd ?? 0 },
  };
}

function cut(text: string, length: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= length ? flat : `${flat.slice(0, length - 1)}…`;
}

function clock(seconds: number): string {
  return `${new Date(seconds * 1000).toISOString().slice(11, 16)} UTC`;
}

/**
 * The brief's lines for what hooks did since `since`: each entry's latest
 * result in this project, the last few failures, and every suspension.
 * Results and failures follow the project when there is one; a suspension
 * stops an entry on every machine, so it is named whatever the project.
 */
export async function briefHookRunLines(
  db: D1Database,
  userId: string,
  project: string | null,
  since: number,
): Promise<string[]> {
  const inProject = project === null ? "" : "AND r.repo = ?3";
  const bound = (statement: D1PreparedStatement) =>
    project === null
      ? statement.bind(userId, since)
      : statement.bind(userId, since, project);
  const [results, failures, suspensions] = await db.batch([
    bound(
      db.prepare(
        `SELECT e.name, r.result, r.started_at AS startedAt, r.session, r.machine
           FROM hook_runs r JOIN hook_runnables e
             ON e.runnable_id = r.runnable_id AND e.user_id = r.user_id
          WHERE r.user_id = ?1 AND r.started_at >= ?2 AND r.outcome = 'ok'
            AND r.result IS NOT NULL AND r.result <> '' ${inProject}
            AND r.started_at = (
              SELECT max(x.started_at) FROM hook_runs x
               WHERE x.user_id = r.user_id AND x.runnable_id = r.runnable_id
                 AND x.outcome = 'ok' AND x.result IS NOT NULL AND x.result <> ''
                 ${project === null ? "" : "AND x.repo = r.repo"})
          GROUP BY e.name ORDER BY r.started_at DESC LIMIT ${BRIEF_RESULTS}`,
      ),
    ),
    bound(
      db.prepare(
        `SELECT e.name, r.outcome, r.result, r.started_at AS startedAt,
                r.machine, r.repo
           FROM hook_runs r JOIN hook_runnables e
             ON e.runnable_id = r.runnable_id AND e.user_id = r.user_id
          WHERE r.user_id = ?1 AND r.started_at >= ?2 AND r.outcome <> 'ok'
            ${inProject}
          ORDER BY r.started_at DESC LIMIT ${BRIEF_FAILURES}`,
      ),
    ),
    db
      .prepare(
        `SELECT e.name, d.at FROM hook_runnable_decisions d
           JOIN hook_runnable_versions v
             ON v.user_id = d.user_id AND v.version_hash = d.version_hash
           JOIN hook_runnables e
             ON e.runnable_id = v.runnable_id AND e.user_id = v.user_id
          WHERE d.user_id = ?1 AND d.decision = 'suspended' AND d.at >= ?2
          ORDER BY d.at DESC LIMIT 5`,
      )
      .bind(userId, since),
  ]);
  const lines: string[] = [];
  const resultRows = results.results as {
    name: string;
    result: string;
    startedAt: number;
    session: string | null;
    machine: string;
  }[];
  if (resultRows.length) {
    lines.push(
      "Hook results in the last day (the newest whole; the console's Hooks page holds the others in full):",
    );
    for (const [index, row] of resultRows.entries()) {
      const where = [
        clock(row.startedAt),
        row.session ? `session ${row.session.slice(0, 8)}` : null,
        `on ${cut(row.machine, 60)}`,
      ]
        .filter(Boolean)
        .join(", ");
      // The newest is whole, line breaks kept: a cloud VM's handoff reaches
      // the next session only this way (amendment of 2026-11-30). The
      // server keeps at most 2 KiB of it.
      const text = row.result.trim();
      if (index === 0 && text.includes("\n")) {
        lines.push(
          `- ${row.name} (${where}):`,
          ...text.split("\n").map((line) => `  ${line}`.trimEnd()),
        );
      } else {
        lines.push(
          `- ${row.name}: ${index === 0 ? text : cut(text, BRIEF_RESULT_CHARS)} (${where})`,
        );
      }
    }
  }
  for (const row of failures.results as {
    name: string;
    outcome: RunOutcome;
    result: string | null;
    startedAt: number;
    machine: string;
    repo: string | null;
  }[]) {
    const verb =
      row.outcome === "timeout"
        ? "timed out"
        : row.outcome === "violation"
          ? "changed a tracked file"
          : "failed";
    lines.push(
      `Hook ${row.name} ${verb} at ${clock(row.startedAt)} on ${cut(row.machine, 60)}${row.repo ? ` in ${cut(row.repo, 60)}` : ""}${row.result ? `: ${cut(row.result, 200)}` : ""}.`,
    );
  }
  for (const row of suspensions.results as { name: string; at: number }[]) {
    lines.push(
      `Hook ${row.name} was suspended at ${clock(row.at)} because a run changed a tracked file; it runs nowhere until the owner approves it again on the console's Hooks page.`,
    );
  }
  return lines;
}
