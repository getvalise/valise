import type { TodoCoordinator } from "~/do/todo-coordinator";
import { nowSeconds } from "~/r2/objects";
import { memoryProjectionStatements } from "~/search/memory";
import { UPKEEP_AGENT, unofferedMemorySql } from "~/search/memory-source";
import type { VectorAdmissionEnv } from "~/search/vector-outbox";
import type { Provenance } from "./memories";
import { completeTodo, createTodo } from "./todos";

/**
 * Promotion into documents (ADR-0025). A memory agents keep needing, or one
 * saved again and again by different sessions, becomes one to-do proposing a
 * line for a document an agent obeys: AGENTS.md or CLAUDE.md, or a Valise
 * skill. It never becomes another memory, and no model writes it: the draft
 * line is the memory's own title, the claim in one sentence. An agent that
 * edits the document completes the to-do with a summary starting "Promoted";
 * the memory then leaves search and the brief, and `fetch` names the to-do.
 */
export const PROMOTION_TAG = "memory-promotion";
/** Who the job writes as, on its to-dos and their completion. */
export const PROMOTION_AGENT = "valise:memory-promotion";
/** Days between passes that look for new proposals. */
export const PROMOTION_DAYS = 7;
/** New proposals one weekly pass may file. */
export const PROPOSALS_PER_WEEK = 3;
/** No new proposal while this many are open. */
export const MAX_OPEN_PROPOSALS = 3;
/** Open this long, the default applies: the to-do is completed and nothing changes. */
export const PROPOSAL_TTL_SECONDS = 14 * 86_400;
/** Distinct sessions, other than the one that saved it, that fetched a memory. */
export const RECALL_MIN_SESSIONS = 3;
/** Share of content words two titles hold in common to count as one claim. */
export const REPEAT_MIN_OVERLAP = 0.3;
/** Titles with fewer content words than this are too short to compare. */
export const REPEAT_MIN_WORDS = 3;
/** A word in more titles than this says nothing about which claim it is. */
const COMMON_WORD_TITLES = 40;
/** Memories compared, newest first; an older claim nobody repeats is not one. */
const COMPARE_LIMIT = 5000;
/** The call log keeps thirty days (ADR-0006); recall reads all of it. */
const RECALL_WINDOW_MS = 30 * 86_400_000;
/** A completion summary starting with this word accepts the proposal. */
const ACCEPT = /^\s*promoted\b/i;
const OPEN_STATES = ["pending", "claimed", "blocked"];

type PromotionEnv = {
  DB: D1Database;
  TODO_COORDINATOR: DurableObjectNamespace<TodoCoordinator>;
} & VectorAdmissionEnv;

export type PromotionMemory = {
  id: string;
  title: string;
  project: string | null;
  /** The saving session, or the memory itself when none was recorded. */
  session: string;
  updatedAt: number;
};

export type Recall = { sessions: number; fetches: number };

export type PromotionCandidate = {
  memories: PromotionMemory[];
  signal: ("recall" | "repeat")[];
  /** Distinct sessions that fetched any of them, other than their savers. */
  recallSessions: number;
  fetches: number;
  /** Distinct sessions that saved them. */
  savedSessions: number;
  /** The line proposed: the most fetched member's title, newest on a tie. */
  line: string;
};

const STOP = new Set(
  "the and for with are was not from into than then when but its this that can does use uses used via per over under all any each one two has have had been were will would should could only also more most less same other".split(
    " ",
  ),
);

/** A title's content words: lowercased, accents and punctuation gone, plurals folded. */
export function titleWords(title: string): Set<string> {
  return new Set(
    title
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, " ")
      .split(" ")
      .filter((word) => word.length > 2 && !STOP.has(word))
      .map((word) =>
        word.endsWith("ies")
          ? `${word.slice(0, -3)}y`
          : word.endsWith("ss")
            ? word
            : word.replace(/s$/, ""),
      ),
  );
}

/** Jaccard overlap of two word sets. */
export function overlap(a: ReadonlySet<string>, b: ReadonlySet<string>) {
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  const union = a.size + b.size - shared;
  return union === 0 ? 0 : shared / union;
}

/**
 * Groups of memories saved by different sessions whose titles say the same
 * thing. Pairs are found through shared words, never every pair, so ten
 * thousand memories cost what their words cost. A word in many titles is
 * skipped as a key; it still counts in the overlap.
 */
export function repeatedGroups(
  memories: readonly PromotionMemory[],
): PromotionMemory[][] {
  const words = memories.map((memory) => titleWords(memory.title));
  const byWord = new Map<string, number[]>();
  words.forEach((set, i) => {
    if (set.size < REPEAT_MIN_WORDS) return;
    for (const word of set) {
      const list = byWord.get(word);
      if (list) list.push(i);
      else byWord.set(word, [i]);
    }
  });
  const parent = memories.map((_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const tried = new Set<string>();
  for (const list of byWord.values()) {
    if (list.length < 2 || list.length > COMMON_WORD_TITLES) continue;
    for (let x = 0; x < list.length; x++)
      for (let y = x + 1; y < list.length; y++) {
        const i = list[x];
        const j = list[y];
        const key = `${i}:${j}`;
        if (tried.has(key)) continue;
        tried.add(key);
        if (memories[i].session === memories[j].session) continue;
        if (overlap(words[i], words[j]) >= REPEAT_MIN_OVERLAP)
          parent[root(i)] = root(j);
      }
  }
  const groups = new Map<number, PromotionMemory[]>();
  memories.forEach((memory, i) => {
    const r = root(i);
    const group = groups.get(r);
    if (group) group.push(memory);
    else groups.set(r, [memory]);
  });
  return [...groups.values()].filter(
    (group) => new Set(group.map((memory) => memory.session)).size >= 2,
  );
}

/**
 * Candidates, the weightiest first: a repeated group, or a single memory
 * fetched in enough sessions. Weight is the distinct sessions that needed
 * the claim, by saving it or fetching it.
 */
export function rankCandidates(
  memories: readonly PromotionMemory[],
  recall: ReadonlyMap<string, Recall>,
): PromotionCandidate[] {
  const groups = repeatedGroups(memories);
  const grouped = new Set(groups.flat().map((memory) => memory.id));
  const singles = memories
    .filter(
      (memory) =>
        !grouped.has(memory.id) &&
        (recall.get(memory.id)?.sessions ?? 0) >= RECALL_MIN_SESSIONS,
    )
    .map((memory) => [memory]);
  const candidates = [...groups, ...singles].map((members) => {
    const recallSessions = members.reduce(
      (sum, memory) => sum + (recall.get(memory.id)?.sessions ?? 0),
      0,
    );
    const fetches = members.reduce(
      (sum, memory) => sum + (recall.get(memory.id)?.fetches ?? 0),
      0,
    );
    const lead = [...members].sort(
      (a, b) =>
        (recall.get(b.id)?.fetches ?? 0) - (recall.get(a.id)?.fetches ?? 0) ||
        b.updatedAt - a.updatedAt ||
        a.id.localeCompare(b.id),
    )[0];
    const signal: PromotionCandidate["signal"] = [];
    if (recallSessions >= RECALL_MIN_SESSIONS) signal.push("recall");
    if (members.length > 1) signal.push("repeat");
    return {
      memories: members,
      signal,
      recallSessions,
      fetches,
      savedSessions: new Set(members.map((memory) => memory.session)).size,
      line: lead.title,
    };
  });
  return candidates.sort(
    (a, b) =>
      b.recallSessions +
        b.savedSessions -
        (a.recallSessions + a.savedSessions) ||
      b.fetches - a.fetches ||
      a.line.localeCompare(b.line),
  );
}

/** Live memories that may be proposed: never proposed before, not core, not upkeep's, in search and used in the last ninety days. */
async function readEligible(
  db: D1Database,
  userId: string,
): Promise<PromotionMemory[]> {
  const { results } = await db
    .prepare(
      `SELECT m.memory_id, m.title, m.project, m.source_session, m.updated_at
         FROM memories m
        WHERE m.user_id = ? AND m.deleted_at IS NULL
          AND m.title IS NOT NULL AND trim(m.title) <> ''
          AND lower(m.memory_type) <> 'core'
          AND m.source_agent <> ?
          AND NOT ${unofferedMemorySql("m")}
          AND NOT EXISTS (SELECT 1 FROM memory_promotions p WHERE p.memory_id = m.memory_id)
        ORDER BY m.updated_at DESC, m.memory_id
        LIMIT ?`,
    )
    .bind(userId, UPKEEP_AGENT, COMPARE_LIMIT)
    .all<{
      memory_id: string;
      title: string;
      project: string | null;
      source_session: string | null;
      updated_at: number;
    }>();
  return results.map((row) => ({
    id: row.memory_id,
    title: row.title.trim(),
    project: row.project,
    session: row.source_session ?? `memory:${row.memory_id}`,
    updatedAt: row.updated_at,
  }));
}

/**
 * Fetches per memory from the call log: a fetch is an agent asking for that
 * memory by id and getting it. The saving session's own fetches do not count.
 */
export async function readRecall(
  db: D1Database,
  userId: string,
  nowMs: number,
): Promise<Map<string, Recall>> {
  const { results } = await db
    .prepare(
      `WITH fetched AS (
         SELECT COALESCE(target_id, CASE WHEN json_valid(args_json)
                  THEN json_extract(args_json, '$.id') END) AS id, session
           FROM mcp_calls
          WHERE user_id = ?1 AND tool = 'fetch' AND outcome = 'ok'
            AND session IS NOT NULL AND at >= ?2
       )
       SELECT m.memory_id, COUNT(DISTINCT f.session) AS sessions, COUNT(*) AS fetches
         FROM fetched f JOIN memories m ON f.id = 'memory:' || m.memory_id
        WHERE m.user_id = ?1
          AND (m.source_session IS NULL OR f.session <> m.source_session)
        GROUP BY m.memory_id`,
    )
    .bind(userId, nowMs - RECALL_WINDOW_MS)
    .all<{ memory_id: string; sessions: number; fetches: number }>();
  return new Map(
    results.map((row) => [
      row.memory_id,
      { sessions: row.sessions, fetches: row.fetches },
    ]),
  );
}

function jobProvenance(userId: string): Provenance {
  return { userId, agent: PROMOTION_AGENT, client: "valise", session: null };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const cut = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;

/** Memory ids for the body: five at most, so a large group stays one line. */
function listIds(memories: readonly PromotionMemory[]): string {
  const ids = memories.slice(0, 5).map((memory) => `memory:${memory.id}`);
  const more = memories.length - ids.length;
  return more > 0 ? `${ids.join(", ")} and ${more} more` : ids.join(", ");
}

/** Where the line would go: the project's repository, or the global instructions. */
function target(projects: ReadonlySet<string | null>): string {
  const [only] = projects;
  return projects.size === 1 && only
    ? `the AGENTS.md or CLAUDE.md of the repository project “${only}” works in`
    : "the global CLAUDE.md or AGENTS.md every session reads";
}

export function proposalDraft(
  candidate: PromotionCandidate,
  expiresAt: number,
): { title: string; project: string | null; body: string } {
  const projects = new Set(candidate.memories.map((memory) => memory.project));
  const [only] = projects;
  const day = new Date(expiresAt * 1000).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
  const evidence: string[] = [];
  if (candidate.recallSessions)
    evidence.push(
      `fetched ${plural(candidate.fetches, "time")} in ${plural(candidate.recallSessions, "other session")} in the last 30 days`,
    );
  if (candidate.memories.length > 1)
    evidence.push(
      `saved as ${candidate.memories.length} memories by ${plural(candidate.savedSessions, "session")}${projects.size > 1 ? ` across ${plural(projects.size, "project")}` : ""}`,
    );
  return {
    title: `Promote into agent instructions: ${cut(candidate.line, 120)}`,
    project: projects.size === 1 ? (only ?? null) : null,
    body: [
      `A proposal from the weekly memory promotion. Agents keep needing this, so it may belong in ${target(projects)}, or in a Valise skill if it is a procedure, rather than in search.`,
      "",
      "Proposed line, reworded as the document needs:",
      `> ${cut(candidate.line, 300)}`,
      "",
      `Evidence: ${evidence.join("; ")}. ${listIds(candidate.memories)}.`,
      "",
      `To accept, add the line, then complete this to-do with a summary that starts with “Promoted” and names the document and PR, such as “Promoted into AGENTS.md of getvalise/valise in PR #40.” The ${candidate.memories.length > 1 ? "memories then leave" : "memory then leaves"} search and the brief, and fetch names this to-do. If it is stale, wrong or already covered, complete it saying so and nothing changes. Open past ${day}, it is closed and nothing changes.`,
    ].join("\n"),
  };
}

async function openProposals(db: D1Database, userId: string) {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM todos
        WHERE user_id = ? AND state IN ('pending', 'claimed', 'blocked')
          AND EXISTS (SELECT 1 FROM json_each(todos.tags_json) WHERE value = ?)`,
    )
    .bind(userId, PROMOTION_TAG)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function propose(
  env: PromotionEnv,
  userId: string,
  now: number,
): Promise<number> {
  const room = Math.min(
    PROPOSALS_PER_WEEK,
    MAX_OPEN_PROPOSALS - (await openProposals(env.DB, userId)),
  );
  if (room <= 0) return 0;
  const [memories, recall] = await Promise.all([
    readEligible(env.DB, userId),
    readRecall(env.DB, userId, now * 1000),
  ]);
  const candidates = rankCandidates(memories, recall).slice(0, room);
  const expiresAt = now + PROPOSAL_TTL_SECONDS;
  for (const candidate of candidates) {
    const draft = proposalDraft(candidate, expiresAt);
    const todo = await createTodo(
      env,
      {
        ...draft,
        tags: [PROMOTION_TAG],
        refs: [
          {
            kind: "doc",
            value: "docs/adr/0025-memory-core-and-write-time-discipline.md",
          },
          ...candidate.memories.slice(0, 19).map((memory) => ({
            kind: "memory",
            value: `memory:${memory.id}`,
          })),
        ],
      },
      jobProvenance(userId),
    );
    const proposalId = `mpr_${crypto.randomUUID()}`;
    await env.DB.batch(
      candidate.memories.map((memory) =>
        env.DB.prepare(
          `INSERT INTO memory_promotions
             (proposal_id, memory_id, user_id, todo_id, signal, state, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`,
        ).bind(
          proposalId,
          memory.id,
          userId,
          todo.id.replace(/^todo:/, ""),
          candidate.signal.join(","),
          now,
          expiresAt,
        ),
      ),
    );
  }
  return candidates.length;
}

type ProposalState = "open" | "accepted" | "declined" | "expired";

/**
 * Reads every proposal's to-do and brings the memories in line with it: done
 * with "Promoted…" takes them out of search, done any other way keeps them,
 * reopened puts them back. One open past its date is completed with the
 * default. Each state change pairs with the memories' projection (ADR-0001).
 */
async function settle(
  env: PromotionEnv,
  userId: string,
  now: number,
): Promise<{
  accepted: number;
  declined: number;
  expired: number;
  reopened: number;
}> {
  const { results } = await env.DB.prepare(
    `SELECT p.proposal_id, p.todo_id, p.state, p.expires_at,
            group_concat(p.memory_id) AS memory_ids, t.state AS todo_state,
            (SELECT u.body FROM todo_updates u
              WHERE u.todo_id = p.todo_id AND u.kind = 'complete'
              ORDER BY u.created_at DESC, u.rowid DESC LIMIT 1) AS summary
       FROM memory_promotions p
       LEFT JOIN todos t ON t.todo_id = p.todo_id AND t.user_id = p.user_id
      WHERE p.user_id = ?
      GROUP BY p.proposal_id`,
  )
    .bind(userId)
    .all<{
      proposal_id: string;
      todo_id: string;
      state: ProposalState;
      expires_at: number;
      memory_ids: string;
      todo_state: string | null;
      summary: string | null;
    }>();
  const report = { accepted: 0, declined: 0, expired: 0, reopened: 0 };
  for (const row of results) {
    const open =
      row.todo_state !== null && OPEN_STATES.includes(row.todo_state);
    let next: ProposalState = row.state;
    let document: string | null = null;
    let expiresAt = row.expires_at;
    if (open && row.state !== "open") {
      // Reopened: undo. It gets a fresh fortnight before the default applies.
      next = "open";
      expiresAt = now + PROPOSAL_TTL_SECONDS;
      report.reopened++;
    } else if (open && row.expires_at <= now && row.todo_state !== "claimed") {
      const closed = await completeTodo(
        env,
        `todo:${row.todo_id}`,
        undefined,
        "Not taken in 14 days, so the default applies: the memory stays as it is and is not proposed again.",
        jobProvenance(userId),
      );
      if (!closed.ok) continue;
      next = "expired";
      report.expired++;
    } else if (!open) {
      const accepted =
        row.todo_state === "done" && ACCEPT.test(row.summary ?? "");
      next = accepted
        ? "accepted"
        : row.state === "expired"
          ? "expired"
          : "declined";
      document = accepted ? cut((row.summary ?? "").trim(), 500) : null;
      if (next !== row.state) report[accepted ? "accepted" : "declined"]++;
    }
    if (next === row.state && expiresAt === row.expires_at) continue;
    const ids = row.memory_ids.split(",");
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE memory_promotions SET state = ?, document = ?, settled_at = ?, expires_at = ?
          WHERE proposal_id = ? AND user_id = ?`,
      ).bind(
        next,
        document,
        next === "open" ? null : now,
        expiresAt,
        row.proposal_id,
        userId,
      ),
      ...ids.flatMap((id) => memoryProjectionStatements(env.DB, id, env)),
    ]);
  }
  return report;
}

export type PromotionReport = {
  proposing: boolean;
  proposed: number;
  accepted: number;
  declined: number;
  expired: number;
  reopened: number;
};

/**
 * One account's nightly pass: settle every proposal, and once
 * `PROMOTION_DAYS` have passed since the last proposing pass, file new ones.
 */
export async function runPromotion(
  env: PromotionEnv,
  userId: string,
  now = nowSeconds(),
): Promise<PromotionReport> {
  const db = env.DB;
  const last = await db
    .prepare(
      `SELECT MAX(started_at) AS at FROM promotion_runs
        WHERE user_id = ? AND proposing = 1 AND state = 'done'`,
    )
    .bind(userId)
    .first<{ at: number | null }>();
  // An hour's slack, so a pass that started a little late last week is not
  // pushed to the night after.
  const proposing =
    last?.at == null || now - last.at >= PROMOTION_DAYS * 86_400 - 3_600;
  const runId = `prn_${crypto.randomUUID()}`;
  await db
    .prepare(
      `INSERT INTO promotion_runs (run_id, user_id, proposing, state, started_at)
       VALUES (?, ?, ?, 'running', ?)`,
    )
    .bind(runId, userId, proposing ? 1 : 0, now)
    .run();
  try {
    const settled = await settle(env, userId, now);
    const proposed = proposing ? await propose(env, userId, now) : 0;
    const report: PromotionReport = { proposing, proposed, ...settled };
    await db
      .prepare(
        `UPDATE promotion_runs SET state = 'done', finished_at = ?, report_json = ? WHERE run_id = ?`,
      )
      .bind(nowSeconds(), JSON.stringify(report), runId)
      .run();
    return report;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await db
      .prepare(
        `UPDATE promotion_runs SET state = 'failed', finished_at = ?, error = ? WHERE run_id = ?`,
      )
      .bind(nowSeconds(), message.slice(0, 2000), runId)
      .run();
    throw error;
  }
}

export type NightlyPromotionReport = {
  users: number;
  failed: number;
  proposed: number;
  accepted: number;
};

/**
 * Every account in turn; one account's failure stops only its own pass. Any
 * failure is thrown once all have run, so the job supervisor records the
 * job as stopped and the brief and console header say so (ADR-0025).
 */
export async function nightlyPromotion(
  env: PromotionEnv,
): Promise<NightlyPromotionReport> {
  const { results } = await env.DB.prepare(
    "SELECT user_id FROM users ORDER BY user_id",
  ).all<{ user_id: string }>();
  const total: NightlyPromotionReport = {
    users: 0,
    failed: 0,
    proposed: 0,
    accepted: 0,
  };
  let firstError: string | undefined;
  for (const { user_id } of results) {
    total.users++;
    try {
      const report = await runPromotion(env, user_id);
      total.proposed += report.proposed;
      total.accepted += report.accepted;
    } catch (error) {
      total.failed++;
      firstError ??= error instanceof Error ? error.message : String(error);
      console.error("memory promotion failed", user_id, error);
    }
  }
  if (firstError !== undefined)
    throw new Error(
      `memory promotion failed for ${total.failed} of ${total.users} accounts: ${firstError}`,
    );
  return total;
}

export type PromotedInto = {
  todo: string;
  document: string | null;
  at: number | null;
};

/** The document an accepted proposal moved this memory into, for `fetch`. */
export async function promotedInto(
  db: D1Database,
  userId: string,
  memoryId: string,
): Promise<PromotedInto | null> {
  const row = await db
    .prepare(
      `SELECT todo_id, document, settled_at FROM memory_promotions
        WHERE memory_id = ? AND user_id = ? AND state = 'accepted'
        ORDER BY settled_at DESC LIMIT 1`,
    )
    .bind(memoryId, userId)
    .first<{
      todo_id: string;
      document: string | null;
      settled_at: number | null;
    }>();
  return row
    ? {
        todo: `todo:${row.todo_id}`,
        document: row.document,
        at: row.settled_at,
      }
    : null;
}
