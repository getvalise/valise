import { type RiskFlag, riskFlags } from "~/concepts/hook-risk";
import {
  approvedVersions,
  type HookFile,
  lastApprovedVersion,
  listRunnables,
  type RunnableEntry,
  type RunnableVersion,
  readHookFileText,
  runnableHistory,
} from "~/concepts/hook-runnables";
import { type DiffLine, diffLines } from "~/concepts/line-diff";
import { nowSeconds } from "~/r2/objects";

/**
 * What the approval page shows for one runnable entry (ADR-0023, the
 * interaction contract of 2026-11-29): the version under review, every file
 * in full, a diff against the last approved version, and the risk flags.
 * Everything here is read from what is stored, never from what the
 * proposing agent said about it.
 */

export type ReviewFile = {
  path: string;
  sha256: string;
  size: number;
  /** Null when the stored bytes could not be read or no longer match. */
  text: string | null;
  status: "added" | "changed" | "same" | "removed";
  /** Against the compared version's file; null when there is none. */
  diff: DiffLine[] | null;
};

export type FieldRow = {
  label: string;
  value: string;
  /** The compared version's value, when it differs. */
  before: string | null;
};

export type RunnableReview = {
  entry: RunnableEntry;
  /** The version under review: newest pending, else suspended, else running. */
  subject: RunnableVersion | null;
  /** The version the subject is compared with. */
  baseline: RunnableVersion | null;
  fields: FieldRow[];
  files: ReviewFile[];
  flags: RiskFlag[];
  /** Whether every file of the subject was read and matched its hash. */
  readable: boolean;
  history: RunnableVersion[];
  /** What runs after the running version is revoked, if anything. */
  afterRevoke: RunnableVersion | null;
};

export function shortHash(hash: string): string {
  return hash.slice(0, 7);
}

function fieldValues(version: RunnableVersion): [string, string][] {
  const { content } = version;
  const gates = Object.entries(content.gates)
    .filter(([, value]) => value !== undefined && value !== false)
    .map(([key, value]) => (value === true ? key : `${key} ${value}`));
  return [
    ["Event", content.event],
    ["Command", JSON.stringify(content.argv)],
    ["Gates", gates.length ? gates.join(", ") : "none"],
    ["Outputs", content.outputs.length ? content.outputs.join(", ") : "none"],
    ["Timeout", `${content.timeout_seconds} s`],
    ["Daily cost cap", `$${content.daily_cap_usd.toFixed(2)}`],
    ["Runs a day, at most", String(content.max_runs_per_day)],
  ];
}

export function fieldRows(
  version: RunnableVersion,
  baseline: RunnableVersion | null,
): FieldRow[] {
  const before = new Map(baseline ? fieldValues(baseline) : []);
  return fieldValues(version).map(([label, value]) => {
    const old = before.get(label);
    return {
      label,
      value,
      before: old !== undefined && old !== value ? old : null,
    };
  });
}

/** The version under review, by the contract's order. */
function subjectOf(
  entry: RunnableEntry,
  history: RunnableVersion[],
): RunnableVersion | null {
  if (entry.pending) return entry.pending;
  const lastDecided = history
    .filter((version) => version.decisionId !== null)
    .sort((a, b) => (b.decisionId ?? 0) - (a.decisionId ?? 0))[0];
  if (lastDecided?.state === "suspended") return lastDecided;
  return entry.running;
}

async function readTexts(
  env: { DB: D1Database; BUNDLES: R2Bucket },
  userId: string,
  files: HookFile[],
): Promise<Map<string, string | null>> {
  const texts = await Promise.all(
    files.map((file) => readHookFileText(env, userId, file)),
  );
  return new Map(files.map((file, index) => [file.path, texts[index]]));
}

export async function readRunnableReview(
  env: { DB: D1Database; BUNDLES: R2Bucket },
  userId: string,
  name: string,
  now = nowSeconds(),
): Promise<RunnableReview | null> {
  const entry = (await listRunnables(env.DB, userId, now)).find(
    (item) => item.name === name,
  );
  if (!entry) return null;
  const [history, approved] = await Promise.all([
    runnableHistory(env.DB, userId, entry.runnableId, now),
    approvedVersions(env.DB, userId, entry.runnableId, now),
  ]);
  const subject = subjectOf(entry, history);
  const running = entry.running;
  let baseline: RunnableVersion | null = null;
  if (subject && running && running.versionHash !== subject.versionHash) {
    baseline = running;
  } else if (subject && subject.versionHash !== running?.versionHash) {
    const last = await lastApprovedVersion(
      env.DB,
      userId,
      entry.runnableId,
      now,
    );
    baseline = last && last.versionHash !== subject.versionHash ? last : null;
  }
  const afterRevoke =
    approved.find((version) => version.versionHash !== running?.versionHash) ??
    null;
  if (!subject) {
    return {
      entry,
      subject,
      baseline,
      fields: [],
      files: [],
      flags: [],
      readable: true,
      history,
      afterRevoke,
    };
  }
  const [texts, baseTexts] = await Promise.all([
    readTexts(env, userId, subject.files),
    baseline ? readTexts(env, userId, baseline.files) : new Map(),
  ]);
  const baseFiles = new Map(baseline?.files.map((file) => [file.path, file]));
  const files: ReviewFile[] = subject.files.map((file) => {
    const text = texts.get(file.path) ?? null;
    const base = baseFiles.get(file.path);
    const baseText = base ? baseTexts.get(file.path) : undefined;
    const status = !base
      ? "added"
      : base.sha256 === file.sha256
        ? "same"
        : "changed";
    return {
      path: file.path,
      sha256: file.sha256,
      size: file.size,
      text,
      status,
      diff:
        status === "changed" && text !== null && typeof baseText === "string"
          ? diffLines(baseText, text)
          : null,
    };
  });
  for (const base of baseline?.files ?? []) {
    if (subject.files.some((file) => file.path === base.path)) continue;
    const baseText = baseTexts.get(base.path) ?? null;
    files.push({
      path: base.path,
      sha256: base.sha256,
      size: base.size,
      text: null,
      status: "removed",
      diff: typeof baseText === "string" ? diffLines(baseText, "") : null,
    });
  }
  const current = files.filter((file) => file.status !== "removed");
  return {
    entry,
    subject,
    baseline,
    fields: fieldRows(subject, baseline),
    files,
    flags: riskFlags(subject.content.argv, subject.content.outputs, current),
    readable: current.every((file) => file.text !== null),
    history,
    afterRevoke,
  };
}

/** "40 seconds", "2 hours", "6 days": a span for a state line. */
export function span(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const [count, unit] =
    s < 90
      ? [s, "second"]
      : s < 90 * 60
        ? [Math.round(s / 60), "minute"]
        : s < 36 * 3600
          ? [Math.round(s / 3600), "hour"]
          : [Math.round(s / 86_400), "day"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/** One line for an entry's row on /hooks, as the contract words it. */
export function entryStateLine(
  entry: RunnableEntry,
  agentName: (agent: string) => string,
  suspended: boolean,
  now = nowSeconds(),
): string {
  const running = entry.running
    ? `Runs ${shortHash(entry.running.versionHash)}, approved ${span(now - (entry.running.decidedAt ?? now))} ago`
    : null;
  if (entry.pending) {
    const waiting = `Waiting for approval: proposed by ${agentName(entry.pending.sourceAgent)} ${span(now - entry.pending.proposedAt)} ago, expires in ${span(entry.pending.expiresAt - now)}`;
    return running ? `${waiting}. ${running} meanwhile` : waiting;
  }
  if (running) return running;
  return suspended
    ? "Suspended: a run changed a tracked file. Nothing runs until you approve it again"
    : "Nothing runs";
}
