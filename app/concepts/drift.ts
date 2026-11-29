/**
 * Drift hygiene: one project or tag spelled several ways, and the same
 * subject saved twice. A nightly pass folds the safe variants (case,
 * whitespace and separators only) into the most-used spelling and logs every
 * rewritten row so the merge can be undone; fuzzier pairs (plurals, a project
 * and its prefix) are only ever asked about, rarely. Write paths fold a new
 * spelling into an existing one so drift stops being created.
 * docs/design/drift-hygiene.md.
 */
import { memoryProjectionStatements } from "~/search/memory";
import type { VectorAdmissionEnv } from "~/search/vector-outbox";
import { facetProjectionStatement } from "~/search/write";
import { reportJob } from "./job-health";
import type { Provenance } from "./memories";
import { completeTodo, createTodo } from "./todos";

/** The coordinator is needed only to open and close question to-dos (ADR-0002). */
export type DriftEnv = Parameters<typeof completeTodo>[0] & VectorAdmissionEnv;
export type DriftFacet = "project" | "tag";
type ItemConcept = "memory" | "todo" | "source";
type Item = { concept: ItemConcept; id: string };

/** Rows a nightly pass rewrites at most; the rest wait for the next night. */
export const MAX_ITEMS_PER_RUN = 500;
/** A fuzzy pair is worth a question only when its smaller side has this many items. */
export const QUESTION_MIN_ITEMS = 5;
/** Open questions across every job, the owner's cap of 2026-11-29. */
export const MAX_OPEN_QUESTIONS = 3;
/** A question unanswered this long takes its default. */
export const QUESTION_TTL_SECONDS = 14 * 24 * 60 * 60;
/** Item rewrites per `db.batch`, so a large merge stays under D1's limits. */
const ITEMS_PER_BATCH = 40;
/** `removed_by` on a subject membership an undo took back. */
const TIDY_ACTOR = "valise:tidy";

/** Archived memories and sources count; a deleted memory does not. */
const TABLES: Record<ItemConcept, { table: string; id: string; live: string }> =
  {
    memory: { table: "memories", id: "memory_id", live: "deleted_at IS NULL" },
    todo: { table: "todos", id: "todo_id", live: "1 = 1" },
    source: { table: "sources", id: "source_id", live: "1 = 1" },
  };

const nowSeconds = () => Math.floor(Date.now() / 1000);

/**
 * Two spellings with the same key are the same word: case, Unicode width,
 * surrounding space, and runs of space, `_` and `-` fold away. A `:` stays,
 * so `area:memory` keeps its key and value apart.
 */
export function spellingKey(value: string): string {
  return value
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** A looser key the SQL prefilter can compute; `spellingKey` decides. */
function squashKey(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}
const squashSql = (column: string) =>
  `replace(replace(replace(lower(${column}), ' ', ''), '_', ''), '-', '')`;

/** The singular of a key's last word, for plural candidates only. */
export function pluralKey(key: string): string {
  return key
    .replace(/([a-z]{2,})ies$/, "$1y")
    .replace(/([a-z]{2,}[^s])s$/, "$1");
}

/**
 * The spelling a group folds into: the most used, then the one already in
 * key form (`data-quality` over `Data_Quality`), then the first in code-point
 * order, so two runs over the same rows always choose the same one.
 */
export function canonicalSpelling(counts: ReadonlyMap<string, number>): string {
  const keyed = (value: string) => (value === spellingKey(value) ? 1 : 0);
  const [first] = [...counts].sort(
    (a, b) =>
      b[1] - a[1] ||
      keyed(b[0]) - keyed(a[0]) ||
      (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
  );
  if (!first) throw new Error("canonicalSpelling needs at least one spelling");
  return first[0];
}

const pairKey = (facet: string, a: string, b: string) =>
  `${facet}\u0000${[a, b].sort().join("\u0000")}`;

/**
 * Pairs the owner keeps apart: a merge they undid, or a question they
 * declined or let expire. Neither the nightly pass nor write-time folding
 * joins these again.
 */
async function keptApart(db: D1Database, userId: string) {
  const [merges, questions] = await db.batch<{
    facet: string;
    a: string;
    b: string;
  }>([
    db
      .prepare(
        `SELECT facet, from_value AS a, to_value AS b FROM drift_merges
          WHERE user_id = ? AND undone_at IS NOT NULL AND facet <> 'subject'`,
      )
      .bind(userId),
    db
      .prepare(
        `SELECT json_extract(payload_json, '$.facet') AS facet,
                json_extract(payload_json, '$.from') AS a,
                json_extract(payload_json, '$.to') AS b
           FROM drift_questions
          WHERE user_id = ? AND answer IN ('decline', 'expired')`,
      )
      .bind(userId),
  ]);
  return new Set(
    [...merges.results, ...questions.results].map((row) =>
      pairKey(row.facet, row.a, row.b),
    ),
  );
}

/* ------------------------------------------------------ write-time fold --- */

export type Spellings = { project?: string | null; tags?: readonly string[] };

/**
 * The project and tags with each value replaced by the spelling this account
 * already uses most for the same key, unless the owner keeps the two apart.
 * A value with no existing variant is kept exactly as given. Costs one batch
 * of two reads, a third only when a value would change, and none when there
 * is no project or tag.
 */
export async function foldSpellings<T extends Spellings>(
  db: D1Database,
  userId: string,
  input: T,
): Promise<T> {
  const project =
    typeof input.project === "string" && input.project.trim() !== ""
      ? input.project
      : null;
  const tags = (input.tags ?? []).filter((tag) => tag.trim() !== "");
  if (project === null && tags.length === 0) return input;
  const from = (records: string) => `(
      SELECT ${records} FROM memories WHERE user_id = ?1 AND deleted_at IS NULL
      UNION ALL SELECT ${records} FROM todos WHERE user_id = ?1
      UNION ALL SELECT ${records} FROM sources WHERE user_id = ?1)`;
  const [projects, tagRows] = await db.batch<{ value: string; n: number }>([
    db
      .prepare(
        `SELECT project AS value, COUNT(*) AS n FROM ${from("project")}
          WHERE project IS NOT NULL
            AND ${squashSql("project")} IN (SELECT value FROM json_each(?2))
          GROUP BY project`,
      )
      .bind(
        userId,
        JSON.stringify(project === null ? [] : [squashKey(project)]),
      ),
    db
      .prepare(
        `SELECT tag.value AS value, COUNT(*) AS n FROM ${from("tags_json")} AS record,
                json_each(record.tags_json) AS tag
          WHERE tag.type = 'text'
            AND ${squashSql("tag.value")} IN (SELECT value FROM json_each(?2))
          GROUP BY tag.value`,
      )
      .bind(userId, JSON.stringify([...new Set(tags.map(squashKey))])),
  ]);
  const canonicalOf = (value: string, rows: { value: string; n: number }[]) => {
    const key = spellingKey(value);
    const counts = new Map(
      rows
        .filter((row) => spellingKey(row.value) === key)
        .map((row) => [row.value, row.n]),
    );
    return counts.size === 0 ? value : canonicalSpelling(counts);
  };
  const changes =
    (project !== null && canonicalOf(project, projects.results) !== project) ||
    tags.some((tag) => canonicalOf(tag, tagRows.results) !== tag);
  if (!changes) return input;
  // Only a value that would change needs the owner's kept-apart pairs.
  const kept = await keptApart(db, userId);
  const fold = (
    facet: DriftFacet,
    value: string,
    rows: { value: string; n: number }[],
  ) => {
    const canonical = canonicalOf(value, rows);
    return canonical === value || kept.has(pairKey(facet, value, canonical))
      ? value
      : canonical;
  };
  const out = { ...input };
  if (project !== null)
    out.project = fold("project", project, projects.results);
  if (input.tags !== undefined)
    out.tags = [
      ...new Set(input.tags.map((tag) => fold("tag", tag, tagRows.results))),
    ];
  return out;
}

/* --------------------------------------------------------- the rewrites --- */

/** The forward rewrite of one row: `from` becomes `to`, tags deduplicated in place. */
function rewriteStatement(
  db: D1Database,
  facet: DriftFacet,
  item: Item,
  userId: string,
  from: string,
  to: string,
) {
  const { table, id, live } = TABLES[item.concept];
  if (facet === "project")
    return db
      .prepare(
        `UPDATE ${table} SET project = ?1
          WHERE ${id} = ?2 AND user_id = ?3 AND ${live} AND project = ?4`,
      )
      .bind(to, item.id, userId, from);
  return db
    .prepare(
      `UPDATE ${table} SET tags_json = (
         SELECT json_group_array(value) FROM (
           SELECT value, MIN(position) AS position FROM (
             SELECT CASE WHEN value = ?1 THEN ?2 ELSE value END AS value,
                    CAST(key AS INTEGER) AS position
               FROM json_each(${table}.tags_json)
           ) GROUP BY value ORDER BY position
         ))
        WHERE ${id} = ?3 AND user_id = ?4 AND ${live}
          AND EXISTS (SELECT 1 FROM json_each(${table}.tags_json) WHERE value = ?1)`,
    )
    .bind(from, to, item.id, userId);
}

/**
 * Logs the row before rewriting it, and only if it still holds `from`, so a
 * row edited since it was read is neither logged nor touched. `had_target`
 * remembers a row that already carried the canonical tag, so undo adds the
 * variant back beside it rather than renaming it.
 */
function logItemStatement(
  db: D1Database,
  mergeId: string,
  facet: DriftFacet,
  item: Item,
  userId: string,
  from: string,
  to: string,
) {
  const { table, id, live } = TABLES[item.concept];
  const holds =
    facet === "project"
      ? "t.project = ?6"
      : "EXISTS (SELECT 1 FROM json_each(t.tags_json) WHERE value = ?6)";
  const hadTarget =
    facet === "project"
      ? "0"
      : "EXISTS (SELECT 1 FROM json_each(t.tags_json) WHERE value = ?7)";
  return db
    .prepare(
      `INSERT OR IGNORE INTO drift_merge_items (merge_id, concept, item_id, had_target)
       SELECT ?1, ?2, ?3, ${hadTarget} FROM ${table} t
        WHERE t.${id} = ?4 AND t.user_id = ?5 AND ${live.replace("deleted_at", "t.deleted_at")} AND ${holds}`,
    )
    .bind(
      ...[mergeId, item.concept, item.id, item.id, userId, from],
      ...(facet === "tag" ? [to] : []),
    );
}

function projectionStatements(env: DriftEnv, item: Item, userId: string) {
  return item.concept === "memory"
    ? memoryProjectionStatements(env.DB, item.id, env)
    : [facetProjectionStatement(env.DB, item.concept, item.id, userId)];
}

function chunks<T>(values: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += size)
    out.push(values.slice(i, i + size));
  return out;
}

export type PlannedMerge = {
  facet: DriftFacet;
  reason: string;
  from: string;
  to: string;
  items: Item[];
};

/**
 * Writes the merge row, then rewrites its rows in chunks: each row's log
 * line, its rewrite and its projection commit together (ADR-0001). Returns
 * how many rows changed.
 */
export async function applyMerge(
  env: DriftEnv,
  userId: string,
  runId: string | null,
  merge: PlannedMerge,
  now = nowSeconds(),
): Promise<{ mergeId: string; items: number }> {
  const db = env.DB;
  const mergeId = `dmg_${crypto.randomUUID()}`;
  await db
    .prepare(
      `INSERT INTO drift_merges
         (merge_id, user_id, run_id, facet, reason, from_value, to_value, items, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    )
    .bind(
      mergeId,
      userId,
      runId,
      merge.facet,
      merge.reason,
      merge.from,
      merge.to,
      now,
    )
    .run();
  for (const part of chunks(merge.items, ITEMS_PER_BATCH))
    await db.batch(
      part.flatMap((item) => [
        logItemStatement(
          db,
          mergeId,
          merge.facet,
          item,
          userId,
          merge.from,
          merge.to,
        ),
        rewriteStatement(db, merge.facet, item, userId, merge.from, merge.to),
        ...projectionStatements(env, item, userId),
      ]),
    );
  const row = await db
    .prepare(
      `UPDATE drift_merges SET items =
         (SELECT COUNT(*) FROM drift_merge_items WHERE merge_id = ?1)
       WHERE merge_id = ?1 RETURNING items`,
    )
    .bind(mergeId)
    .first<{ items: number }>();
  return { mergeId, items: row?.items ?? 0 };
}

type MergeRow = {
  merge_id: string;
  facet: "project" | "tag" | "subject";
  from_value: string;
  to_value: string;
  undone_at: number | null;
};

async function readMerge(db: D1Database, userId: string, mergeId: string) {
  const merge = await db
    .prepare(
      `SELECT merge_id, facet, from_value, to_value, undone_at
         FROM drift_merges WHERE merge_id = ? AND user_id = ?`,
    )
    .bind(mergeId, userId)
    .first<MergeRow>();
  if (!merge) return null;
  const { results } = await db
    .prepare(
      `SELECT concept, item_id, had_target FROM drift_merge_items WHERE merge_id = ?`,
    )
    .bind(mergeId)
    .all<{ concept: string; item_id: string; had_target: number }>();
  return { merge, items: results };
}

/**
 * Puts a merge's rows back as they were, as far as they still hold the
 * canonical spelling, and records that the owner keeps the pair apart. A row
 * changed since is left as it now is. Idempotent: an undone merge is a no-op.
 */
export async function undoMerge(
  env: DriftEnv,
  userId: string,
  mergeId: string,
  now = nowSeconds(),
): Promise<boolean> {
  const db = env.DB;
  const read = await readMerge(db, userId, mergeId);
  if (!read) return false;
  const { merge, items } = read;
  if (merge.undone_at !== null) return true;
  if (merge.facet === "subject") {
    await db.batch([
      db
        .prepare(
          `UPDATE memory_subjects SET deleted_at = NULL, updated_at = ?
            WHERE subject_id = ? AND user_id = ? AND deleted_at IS NOT NULL`,
        )
        .bind(now, merge.from_value, userId),
      db
        .prepare(
          `UPDATE memory_subject_members SET removed_at = ?, removed_by = ?
            WHERE subject_id = ? AND removed_at IS NULL AND memory_id IN (
              SELECT item_id FROM drift_merge_items
               WHERE merge_id = ? AND concept = 'subject_member')`,
        )
        .bind(now, TIDY_ACTOR, merge.to_value, mergeId),
      markStatement(db, mergeId, userId, now),
    ]);
    return true;
  }
  const facet = merge.facet;
  const rows = items.filter(
    (row): row is typeof row & { concept: ItemConcept } =>
      row.concept in TABLES,
  );
  for (const part of chunks(rows, ITEMS_PER_BATCH))
    await db.batch(
      part.flatMap((row) => {
        const item = { concept: row.concept, id: row.item_id };
        const { table, id, live } = TABLES[item.concept];
        const back =
          facet === "tag" && row.had_target
            ? db
                .prepare(
                  `UPDATE ${table} SET tags_json = json_insert(tags_json, '$[#]', ?1)
                    WHERE ${id} = ?2 AND user_id = ?3 AND ${live}
                      AND json_array_length(tags_json) < 20
                      AND EXISTS (SELECT 1 FROM json_each(${table}.tags_json) WHERE value = ?4)
                      AND NOT EXISTS (SELECT 1 FROM json_each(${table}.tags_json) WHERE value = ?1)`,
                )
                .bind(merge.from_value, item.id, userId, merge.to_value)
            : rewriteStatement(
                db,
                facet,
                item,
                userId,
                merge.to_value,
                merge.from_value,
              );
        return [back, ...projectionStatements(env, item, userId)];
      }),
    );
  await markStatement(db, mergeId, userId, now).run();
  return true;
}

/** Applies an undone merge again to the rows it first changed. */
export async function redoMerge(
  env: DriftEnv,
  userId: string,
  mergeId: string,
): Promise<boolean> {
  const db = env.DB;
  const read = await readMerge(db, userId, mergeId);
  if (!read) return false;
  const { merge, items } = read;
  if (merge.undone_at === null) return true;
  const now = nowSeconds();
  if (merge.facet === "subject") {
    await db.batch([
      db
        .prepare(
          `UPDATE memory_subjects SET deleted_at = ?, updated_at = ?
            WHERE subject_id = ? AND user_id = ? AND deleted_at IS NULL`,
        )
        .bind(now, now, merge.from_value, userId),
      db
        .prepare(
          `UPDATE memory_subject_members SET removed_at = NULL, removed_by = NULL
            WHERE subject_id = ? AND removed_by = ? AND memory_id IN (
              SELECT item_id FROM drift_merge_items
               WHERE merge_id = ? AND concept = 'subject_member')`,
        )
        .bind(merge.to_value, TIDY_ACTOR, mergeId),
      redoMarkStatement(db, mergeId, userId),
    ]);
    return true;
  }
  const facet = merge.facet;
  for (const part of chunks(
    items.filter((row) => row.concept in TABLES),
    ITEMS_PER_BATCH,
  ))
    await db.batch(
      part.flatMap((row) => {
        const item = { concept: row.concept as ItemConcept, id: row.item_id };
        return [
          rewriteStatement(
            db,
            facet,
            item,
            userId,
            merge.from_value,
            merge.to_value,
          ),
          ...projectionStatements(env, item, userId),
        ];
      }),
    );
  await redoMarkStatement(db, mergeId, userId).run();
  return true;
}

const markStatement = (
  db: D1Database,
  mergeId: string,
  userId: string,
  now: number,
) =>
  db
    .prepare(
      `UPDATE drift_merges SET undone_at = ? WHERE merge_id = ? AND user_id = ? AND undone_at IS NULL`,
    )
    .bind(now, mergeId, userId);

const redoMarkStatement = (db: D1Database, mergeId: string, userId: string) =>
  db
    .prepare(
      `UPDATE drift_merges SET undone_at = NULL WHERE merge_id = ? AND user_id = ?`,
    )
    .bind(mergeId, userId);

/* ------------------------------------------------------------ planning --- */

type Uses = Map<string, Item[]>;
type Facets = Record<DriftFacet, Uses>;

async function readFacets(db: D1Database, userId: string): Promise<Facets> {
  const reads = (Object.keys(TABLES) as ItemConcept[]).map((concept) => {
    const { table, id, live } = TABLES[concept];
    return db
      .prepare(
        `SELECT ${id} AS id, project, tags_json FROM ${table} WHERE user_id = ? AND ${live}`,
      )
      .bind(userId);
  });
  const results = await db.batch<{
    id: string;
    project: string | null;
    tags_json: string;
  }>(reads);
  const facets: Facets = { project: new Map(), tag: new Map() };
  const add = (uses: Uses, value: string, item: Item) => {
    const list = uses.get(value);
    if (list) list.push(item);
    else uses.set(value, [item]);
  };
  (Object.keys(TABLES) as ItemConcept[]).forEach((concept, index) => {
    for (const row of results[index]?.results ?? []) {
      const item = { concept, id: row.id };
      if (row.project !== null && row.project.trim() !== "")
        add(facets.project, row.project, item);
      let tags: unknown;
      try {
        tags = JSON.parse(row.tags_json);
      } catch {
        tags = [];
      }
      if (!Array.isArray(tags)) continue;
      for (const tag of new Set(tags))
        if (typeof tag === "string" && tag.trim() !== "")
          add(facets.tag, tag, item);
    }
  });
  return facets;
}

type Group = { key: string; canonical: string; spellings: Map<string, number> };

function groupsOf(uses: Uses): Group[] {
  const byKey = new Map<string, Map<string, number>>();
  for (const [value, items] of uses) {
    const key = spellingKey(value);
    if (!key) continue;
    const spellings = byKey.get(key) ?? new Map<string, number>();
    spellings.set(value, items.length);
    byKey.set(key, spellings);
  }
  return [...byKey].map(([key, spellings]) => ({
    key,
    canonical: canonicalSpelling(spellings),
    spellings,
  }));
}

/** Case-only, or separators and space too. */
function safeReason(from: string, to: string) {
  return from.toLowerCase() === to.toLowerCase() ? "case" : "separator";
}

export function planSafeMerges(
  facets: Facets,
  kept: ReadonlySet<string>,
): PlannedMerge[] {
  const merges: PlannedMerge[] = [];
  for (const facet of ["project", "tag"] as const)
    for (const group of groupsOf(facets[facet]))
      for (const spelling of group.spellings.keys()) {
        if (spelling === group.canonical) continue;
        if (kept.has(pairKey(facet, spelling, group.canonical))) continue;
        merges.push({
          facet,
          reason: safeReason(spelling, group.canonical),
          from: spelling,
          to: group.canonical,
          items: facets[facet].get(spelling) ?? [],
        });
      }
  return merges;
}

export type Candidate = {
  facet: DriftFacet;
  reason: "plural" | "prefix";
  from: string;
  to: string;
  fromItems: number;
  toItems: number;
};

/**
 * Pairs that may be one word but may not: `eval`/`evals`, and for projects
 * one name extending another (`valise`/`valise-website`). The smaller side is
 * `from`. Never applied without the owner.
 */
export function findCandidates(
  facets: Facets,
  kept: ReadonlySet<string>,
): Candidate[] {
  const out: Candidate[] = [];
  for (const facet of ["project", "tag"] as const) {
    const groups = groupsOf(facets[facet]).map((group) => ({
      ...group,
      total: [...group.spellings.values()].reduce((a, b) => a + b, 0),
    }));
    const pair = (
      a: (typeof groups)[number],
      b: (typeof groups)[number],
      reason: Candidate["reason"],
    ) => {
      const [small, large] =
        a.total < b.total || (a.total === b.total && a.key > b.key)
          ? [a, b]
          : [b, a];
      if (kept.has(pairKey(facet, small.canonical, large.canonical))) return;
      out.push({
        facet,
        reason,
        from: small.canonical,
        to: large.canonical,
        fromItems: small.total,
        toItems: large.total,
      });
    };
    const byStem = new Map<string, typeof groups>();
    for (const group of groups) {
      const stem = pluralKey(group.key);
      byStem.set(stem, [...(byStem.get(stem) ?? []), group]);
    }
    for (const members of byStem.values())
      for (let i = 0; i < members.length; i++)
        for (let j = i + 1; j < members.length; j++) {
          const a = members[i];
          const b = members[j];
          if (a && b) pair(a, b, "plural");
        }
    if (facet === "project")
      for (const a of groups)
        for (const b of groups)
          if (a !== b && b.key.startsWith(`${a.key}-`)) pair(a, b, "prefix");
  }
  return out.sort(
    (a, b) =>
      Math.min(b.fromItems, b.toItems) - Math.min(a.fromItems, a.toItems) ||
      (a.from < b.from ? -1 : 1),
  );
}

/* ------------------------------------------------------------- subjects --- */

type SubjectRow = {
  subject_id: string;
  name: string;
  kind: string;
  summary_memory_id: string | null;
  created_at: number;
  members: number;
};

/**
 * A live subject with the same name key and kind as another is the same
 * subject saved twice. The one with more members stays, then the older; the
 * other's members join it and it is deleted, which keeps every membership
 * and is undone by Restore. Two different summaries are not safe to fold.
 */
async function mergeDuplicateSubjects(
  db: D1Database,
  userId: string,
  runId: string,
  now: number,
): Promise<{ merged: number; skipped: string[] }> {
  const { results } = await db
    .prepare(
      `SELECT s.subject_id, s.name, s.kind, s.summary_memory_id, s.created_at,
              (SELECT COUNT(*) FROM memory_subject_members m
                WHERE m.subject_id = s.subject_id AND m.removed_at IS NULL) AS members
         FROM memory_subjects s
        WHERE s.user_id = ? AND s.deleted_at IS NULL`,
    )
    .bind(userId)
    .all<SubjectRow>();
  const groups = new Map<string, SubjectRow[]>();
  for (const row of results) {
    const key = `${row.kind}\u0000${spellingKey(row.name)}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  let merged = 0;
  const skipped: string[] = [];
  for (const rows of groups.values()) {
    if (rows.length < 2) continue;
    const [keeper, ...duplicates] = [...rows].sort(
      (a, b) =>
        b.members - a.members ||
        a.created_at - b.created_at ||
        (a.subject_id < b.subject_id ? -1 : 1),
    );
    if (!keeper) continue;
    for (const duplicate of duplicates) {
      if (
        duplicate.summary_memory_id !== null &&
        duplicate.summary_memory_id !== keeper.summary_memory_id
      ) {
        skipped.push(duplicate.name);
        continue;
      }
      const mergeId = `dmg_${crypto.randomUUID()}`;
      await db.batch([
        db
          .prepare(
            `INSERT INTO drift_merges
               (merge_id, user_id, run_id, facet, reason, from_value, to_value, items, created_at)
             VALUES (?, ?, ?, 'subject', 'duplicate', ?, ?, 0, ?)`,
          )
          .bind(
            mergeId,
            userId,
            runId,
            duplicate.subject_id,
            keeper.subject_id,
            now,
          ),
        db
          .prepare(
            `INSERT OR IGNORE INTO drift_merge_items (merge_id, concept, item_id, had_target)
             SELECT ?1, 'subject_member', d.memory_id, 0 FROM memory_subject_members d
              WHERE d.subject_id = ?2 AND d.removed_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM memory_subject_members k
                                 WHERE k.subject_id = ?3 AND k.memory_id = d.memory_id)`,
          )
          .bind(mergeId, duplicate.subject_id, keeper.subject_id),
        db
          .prepare(
            `INSERT OR IGNORE INTO memory_subject_members
               (subject_id, memory_id, asserted_by, confirmed_at, confirmed_by, created_at)
             SELECT ?1, memory_id, asserted_by, confirmed_at, confirmed_by, ?2
               FROM memory_subject_members WHERE subject_id = ?3 AND removed_at IS NULL`,
          )
          .bind(keeper.subject_id, now, duplicate.subject_id),
        db
          .prepare(
            `UPDATE memory_subjects SET deleted_at = ?, updated_at = ?
              WHERE subject_id = ? AND user_id = ? AND deleted_at IS NULL`,
          )
          .bind(now, now, duplicate.subject_id, userId),
        db
          .prepare(
            `UPDATE drift_merges SET items =
               (SELECT COUNT(*) FROM drift_merge_items WHERE merge_id = ?1)
             WHERE merge_id = ?1`,
          )
          .bind(mergeId),
      ]);
      merged++;
    }
  }
  return { merged, skipped };
}

/* ------------------------------------------------------------ questions --- */

/**
 * The tag every unattended job's question to the owner carries. A question
 * is a to-do (ADR-0010, ADR-0025); the cap counts these across every job.
 */
export const QUESTION_TAG = "memory-question";
/** Who the nightly pass writes as, on its to-dos and their completion. */
export const DRIFT_AGENT = "valise:drift-hygiene";
/** A completion summary starting with this word accepts the merge. */
const ACCEPT = /^\s*merge\b/i;

const facetWord = (facet: DriftFacet) =>
  facet === "project" ? "project" : "tag";
const itemsWord = (n: number) => `${n} item${n === 1 ? "" : "s"}`;
const questionKey = (candidate: Candidate) =>
  `${candidate.facet}:${[spellingKey(candidate.from), spellingKey(candidate.to)].sort().join("|")}`;
const OPEN_STATES = "('pending', 'claimed', 'blocked')";

function jobProvenance(userId: string): Provenance {
  return { userId, agent: DRIFT_AGENT, client: "valise", session: null };
}

/** Open questions to the owner from every job: to-dos tagged `memory-question`. */
export async function openQuestionCount(
  db: D1Database,
  userId: string,
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM todos
        WHERE user_id = ? AND state IN ${OPEN_STATES}
          AND EXISTS (SELECT 1 FROM json_each(todos.tags_json) WHERE value = ?)`,
    )
    .bind(userId, QUESTION_TAG)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** The project a question belongs in: the one most of its rows are filed under. */
function questionProject(facets: Facets, candidate: Candidate): string | null {
  if (candidate.facet === "project") return candidate.to;
  const ids = new Set(
    [
      ...(facets.tag.get(candidate.from) ?? []),
      ...(facets.tag.get(candidate.to) ?? []),
    ].map((item) => `${item.concept}:${item.id}`),
  );
  const counts = new Map<string, number>();
  for (const [project, items] of facets.project)
    for (const item of items)
      if (ids.has(`${item.concept}:${item.id}`))
        counts.set(project, (counts.get(project) ?? 0) + 1);
  return counts.size ? canonicalSpelling(counts) : null;
}

/**
 * Asks about the weightiest candidates, while fewer than three questions
 * are open across every job. A pair is asked once, ever.
 */
async function askAbout(
  env: DriftEnv,
  userId: string,
  facets: Facets,
  candidates: readonly Candidate[],
  now: number,
): Promise<number> {
  const db = env.DB;
  const worth = candidates.filter(
    (c) => Math.min(c.fromItems, c.toItems) >= QUESTION_MIN_ITEMS,
  );
  if (!worth.length) return 0;
  const { results } = await db
    .prepare(`SELECT question_key FROM drift_questions WHERE user_id = ?`)
    .bind(userId)
    .all<{ question_key: string }>();
  const asked = new Set(results.map((row) => row.question_key));
  let open = await openQuestionCount(db, userId);
  let count = 0;
  const expires = now + QUESTION_TTL_SECONDS;
  const day = new Date(expires * 1000).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
  for (const candidate of worth) {
    if (open >= MAX_OPEN_QUESTIONS) break;
    const key = questionKey(candidate);
    if (asked.has(key)) continue;
    const word = facetWord(candidate.facet);
    const todo = await createTodo(
      env,
      {
        title: `Merge ${word} “${candidate.from}” (${itemsWord(candidate.fromItems)}) into “${candidate.to}” (${itemsWord(candidate.toItems)})?`,
        project: questionProject(facets, candidate),
        tags: [QUESTION_TAG],
        body: [
          `A question for the owner from the nightly drift hygiene; an agent does not answer it. If you do not answer by ${day}, both stay as they are.`,
          "",
          `${candidate.reason === "plural" ? "One looks like the plural of the other" : "One name extends the other"}, so they may be one ${word} or two. Merging rewrites every row holding “${candidate.from}” to “${candidate.to}”, and Memories › Tidy can undo it.`,
          "",
          "Answer on Memories › Tidy, or complete this to-do with a summary that starts with “Merge” to merge. Completing it any other way keeps both.",
        ].join("\n"),
        refs: [{ kind: "doc", value: "docs/design/drift-hygiene.md" }],
      },
      jobProvenance(userId),
    );
    await db
      .prepare(
        `INSERT INTO drift_questions
           (question_id, user_id, question_key, todo_id, payload_json, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        `dq_${crypto.randomUUID()}`,
        userId,
        key,
        todo.id.replace(/^todo:/, ""),
        JSON.stringify(candidate),
        now,
        expires,
      )
      .run();
    open++;
    count++;
  }
  return count;
}

export type OwnerQuestion = {
  id: string;
  /** The question's to-do, as `todo:<id>`. */
  todoId: string;
  text: string;
  expiresAt: number;
};

/** Drift hygiene's questions whose to-do is still open. */
export async function listOpenQuestions(
  db: D1Database,
  userId: string,
): Promise<OwnerQuestion[]> {
  const { results } = await db
    .prepare(
      `SELECT q.question_id, q.todo_id, t.title, q.expires_at
         FROM drift_questions q JOIN todos t ON t.todo_id = q.todo_id AND t.user_id = q.user_id
        WHERE q.user_id = ? AND q.answered_at IS NULL AND t.state IN ${OPEN_STATES}
        ORDER BY q.created_at, q.question_id`,
    )
    .bind(userId)
    .all<{
      question_id: string;
      todo_id: string;
      title: string;
      expires_at: number;
    }>();
  return results.map((row) => ({
    id: row.question_id,
    todoId: `todo:${row.todo_id}`,
    text: row.title,
    expiresAt: row.expires_at,
  }));
}

type QuestionRow = {
  question_id: string;
  todo_id: string;
  payload_json: string;
  expires_at: number;
};

/** Accept applies the merge to every row holding the smaller spelling. */
async function settle(
  env: DriftEnv,
  userId: string,
  question: QuestionRow,
  answer: "accept" | "decline" | "expired",
  now: number,
): Promise<string | null> {
  const claimed = await env.DB.prepare(
    `UPDATE drift_questions SET answer = ?, answered_at = ?
      WHERE question_id = ? AND user_id = ? AND answered_at IS NULL`,
  )
    .bind(answer, now, question.question_id, userId)
    .run();
  if (claimed.meta.changes === 0 || answer !== "accept") return null;
  const candidate = JSON.parse(question.payload_json) as Candidate;
  const facets = await readFacets(env.DB, userId);
  const { mergeId } = await applyMerge(
    env,
    userId,
    null,
    {
      facet: candidate.facet,
      reason: candidate.reason,
      from: candidate.from,
      to: candidate.to,
      items: facets[candidate.facet].get(candidate.from) ?? [],
    },
    now,
  );
  return mergeId;
}

/**
 * The owner's answer from Memories › Tidy: records it, applies an accepted
 * merge (logged with Undo like any other), and completes the question's
 * to-do saying what happened. An answered question is not answered again.
 */
export async function answerQuestion(
  env: DriftEnv,
  provenance: Provenance,
  questionId: string,
  answer: "accept" | "decline",
  now = nowSeconds(),
): Promise<{ ok: boolean }> {
  const question = await env.DB.prepare(
    `SELECT question_id, todo_id, payload_json, expires_at FROM drift_questions
      WHERE question_id = ? AND user_id = ? AND answered_at IS NULL`,
  )
    .bind(questionId, provenance.userId)
    .first<QuestionRow>();
  if (!question) return { ok: false };
  const candidate = JSON.parse(question.payload_json) as Candidate;
  await settle(env, provenance.userId, question, answer, now);
  await completeTodo(
    env,
    `todo:${question.todo_id}`,
    undefined,
    answer === "accept"
      ? `Merged “${candidate.from}” into “${candidate.to}” from Memories › Tidy.`
      : `Kept “${candidate.from}” and “${candidate.to}” apart from Memories › Tidy.`,
    provenance,
  );
  return { ok: true };
}

/**
 * Reads answers given on the to-do itself and applies the default to the
 * expired ones. A question to-do closed another way, by the owner or
 * an agent, is answered by its completion summary: “Merge…” accepts,
 * anything else keeps both. One still open past its date takes the default
 * and its to-do is completed saying so.
 */
async function settleQuestions(
  env: DriftEnv,
  userId: string,
  now: number,
): Promise<{ answered: number; expired: number }> {
  const { results } = await env.DB.prepare(
    `SELECT q.question_id, q.todo_id, q.payload_json, q.expires_at, t.state,
            (SELECT u.body FROM todo_updates u
              WHERE u.todo_id = q.todo_id AND u.kind = 'complete'
              ORDER BY u.created_at DESC, u.rowid DESC LIMIT 1) AS summary
       FROM drift_questions q JOIN todos t ON t.todo_id = q.todo_id AND t.user_id = q.user_id
      WHERE q.user_id = ? AND q.answered_at IS NULL`,
  )
    .bind(userId)
    .all<QuestionRow & { state: string; summary: string | null }>();
  let answered = 0;
  let expired = 0;
  for (const question of results) {
    const open = ["pending", "claimed", "blocked"].includes(question.state);
    if (!open) {
      await settle(
        env,
        userId,
        question,
        ACCEPT.test(question.summary ?? "") ? "accept" : "decline",
        now,
      );
      answered++;
    } else if (question.expires_at <= now) {
      await settle(env, userId, question, "expired", now);
      await completeTodo(
        env,
        `todo:${question.todo_id}`,
        undefined,
        "No answer in 14 days, so the default applies: both stay as they are.",
        jobProvenance(userId),
      );
      expired++;
    }
  }
  return { answered, expired };
}

/* ------------------------------------------------------- nightly pass --- */

export type DriftRunReport = {
  merges: number;
  items: number;
  subjects: number;
  questions: number;
  /** Questions answered on their to-do since the last pass. */
  answered: number;
  expired: number;
  /** Safe merges left for the next night by the per-run cap. */
  deferred: number;
  /** Fuzzy pairs seen and left alone, the weightiest first, at most 20. */
  candidates: Candidate[];
  /** Duplicate subjects not folded because their summaries differ. */
  subjectsSkipped: string[];
};

export async function runDriftHygiene(
  env: DriftEnv,
  userId: string,
  now = nowSeconds(),
): Promise<DriftRunReport> {
  const db = env.DB;
  const runId = `drn_${crypto.randomUUID()}`;
  await db
    .prepare(
      `INSERT INTO drift_runs (run_id, user_id, state, started_at) VALUES (?, ?, 'running', ?)`,
    )
    .bind(runId, userId, now)
    .run();
  try {
    const settled = await settleQuestions(env, userId, now);
    const kept = await keptApart(db, userId);
    const facets = await readFacets(db, userId);
    const report: DriftRunReport = {
      merges: 0,
      items: 0,
      subjects: 0,
      questions: 0,
      answered: settled.answered,
      expired: settled.expired,
      deferred: 0,
      candidates: [],
      subjectsSkipped: [],
    };
    for (const merge of planSafeMerges(facets, kept)) {
      if (report.items + merge.items.length > MAX_ITEMS_PER_RUN) {
        report.deferred++;
        continue;
      }
      const applied = await applyMerge(env, userId, runId, merge, now);
      if (applied.items > 0) {
        report.merges++;
        report.items += applied.items;
      }
    }
    const subjects = await mergeDuplicateSubjects(db, userId, runId, now);
    report.subjects = subjects.merged;
    report.subjectsSkipped = subjects.skipped;
    // Candidates over the folded state, so the counts are what the owner
    // would see.
    const folded = await readFacets(db, userId);
    const candidates = findCandidates(folded, kept);
    report.questions = await askAbout(env, userId, folded, candidates, now);
    report.candidates = candidates.slice(0, 20);
    await db
      .prepare(
        `UPDATE drift_runs SET state = 'done', finished_at = ?, report_json = ? WHERE run_id = ?`,
      )
      .bind(nowSeconds(), JSON.stringify(report), runId)
      .run();
    return report;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await db
      .prepare(
        `UPDATE drift_runs SET state = 'failed', finished_at = ?, error = ? WHERE run_id = ?`,
      )
      .bind(nowSeconds(), message.slice(0, 2000), runId)
      .run();
    throw error;
  }
}

export type NightlyDriftReport = {
  users: number;
  failed: number;
  merges: number;
  items: number;
  subjects: number;
  questions: number;
};

/** Every account, one after another; one account's failure stops only its own run. */
export async function nightlyDriftHygiene(
  env: DriftEnv,
): Promise<NightlyDriftReport> {
  const { results } = await env.DB.prepare(
    "SELECT user_id FROM users ORDER BY user_id",
  ).all<{ user_id: string }>();
  const total: NightlyDriftReport = {
    users: 0,
    failed: 0,
    merges: 0,
    items: 0,
    subjects: 0,
    questions: 0,
  };
  for (const { user_id } of results) {
    total.users++;
    // Each account's outcome goes to job_health, so a stopped run shows in
    // that account's brief and console header. ADR-0019, 2026-11-29.
    const health = { userId: user_id, expectEverySeconds: 86_400 };
    try {
      const report = await runDriftHygiene(env, user_id);
      total.merges += report.merges;
      total.items += report.items;
      total.subjects += report.subjects;
      total.questions += report.questions;
      await reportJob(env.DB, "drift_hygiene", { ok: true }, health);
    } catch (error) {
      total.failed++;
      console.error("drift hygiene failed", user_id, error);
      await reportJob(
        env.DB,
        "drift_hygiene",
        {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        },
        health,
      );
    }
  }
  return total;
}

/* ---------------------------------------------------------- the console --- */

export type DriftMergeView = {
  id: string;
  facet: "project" | "tag" | "subject";
  reason: string;
  from: string;
  to: string;
  items: number;
  createdAt: number;
  undone: boolean;
  /** Answered by the owner rather than made by the nightly pass. */
  byOwner: boolean;
};

export type DriftRunView = {
  state: "running" | "done" | "failed";
  startedAt: number;
  finishedAt: number | null;
  error: string | null;
  report: Partial<DriftRunReport>;
};

export async function readTidy(
  db: D1Database,
  userId: string,
  limit = 100,
): Promise<{
  merges: DriftMergeView[];
  questions: OwnerQuestion[];
  lastRun: DriftRunView | null;
}> {
  const [merges, runs] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        `SELECT m.merge_id, m.facet, m.reason, m.items, m.created_at, m.undone_at, m.run_id,
                CASE WHEN m.facet = 'subject'
                  THEN (SELECT name FROM memory_subjects WHERE subject_id = m.from_value)
                  ELSE m.from_value END AS from_label,
                CASE WHEN m.facet = 'subject'
                  THEN (SELECT name FROM memory_subjects WHERE subject_id = m.to_value)
                  ELSE m.to_value END AS to_label
           FROM drift_merges m
          WHERE m.user_id = ? AND m.items > 0
          ORDER BY m.created_at DESC, m.merge_id
          LIMIT ?`,
      )
      .bind(userId, limit),
    db
      .prepare(
        `SELECT state, started_at, finished_at, error, report_json FROM drift_runs
          WHERE user_id = ? ORDER BY started_at DESC, run_id LIMIT 1`,
      )
      .bind(userId),
  ]);
  const run = runs.results[0] as
    | {
        state: DriftRunView["state"];
        started_at: number;
        finished_at: number | null;
        error: string | null;
        report_json: string;
      }
    | undefined;
  let report: Partial<DriftRunReport> = {};
  try {
    report = run ? JSON.parse(run.report_json) : {};
  } catch {
    report = {};
  }
  return {
    merges: (merges.results as Record<string, string | number | null>[]).map(
      (row) => ({
        id: String(row.merge_id),
        facet: row.facet as DriftMergeView["facet"],
        reason: String(row.reason),
        from: String(row.from_label ?? ""),
        to: String(row.to_label ?? ""),
        items: Number(row.items),
        createdAt: Number(row.created_at),
        undone: row.undone_at !== null,
        byOwner: row.run_id === null,
      }),
    ),
    questions: await listOpenQuestions(db, userId),
    lastRun: run
      ? {
          state: run.state,
          startedAt: run.started_at,
          finishedAt: run.finished_at,
          error: run.error,
          report,
        }
      : null,
  };
}
