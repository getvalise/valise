import type { Provenance } from "~/concepts/memories";
import { sourceSearchStatements } from "~/concepts/source-search";

/**
 * Passages the owner marked in a source, each with an optional note. The
 * quote with the text just before and after it is the W3C TextQuoteSelector,
 * so the reader and the extension anchor the same way. Every write re-reads
 * the source's search body in the same batch (ADR-0001), which carries the
 * live quotes and notes. ADR-0015, amendment of 2026-12-03.
 */

export const HIGHLIGHT_QUOTE_MAX = 20_000;
export const HIGHLIGHT_CONTEXT_MAX = 64;
export const HIGHLIGHT_NOTE_MAX = 5_000;
/** The most a source lists; the reader reads them in one query. */
export const HIGHLIGHTS_PER_SOURCE = 500;

export type SourceHighlight = {
  highlightId: string;
  sourceId: string;
  quote: string;
  prefix: string;
  suffix: string;
  note: string;
  sourceClient: string;
  createdAt: number;
  updatedAt: number;
  removedAt: number | null;
};

export type HighlightInput = {
  quote: string;
  prefix?: string;
  suffix?: string;
  note?: string;
  /** Unix seconds, for an import that knows when it was made. */
  createdAt?: number;
};

export class HighlightRefused extends Error {}

const PREFIX = "hl_";
export const highlightIdOf = (value: string): string | null =>
  /^hl_[0-9a-f-]{36}$/.test(value) ? value : null;

const COLUMNS = `highlight_id AS highlightId, source_id AS sourceId, quote,
  prefix, suffix, note, source_client AS sourceClient,
  created_at AS createdAt, updated_at AS updatedAt, removed_at AS removedAt`;

/** Whitespace runs as one space: how a selection and the stored text compare. */
export function squash(text: string): string {
  return text.replace(/\s+/g, " ");
}

/**
 * The input as stored, or a refusal naming what is wrong. The quote keeps
 * its inner line breaks, trimmed at the ends; context is cut to the 64
 * characters nearest the quote.
 */
export function cleanHighlight(input: HighlightInput) {
  const quote = input.quote.trim();
  if (!quote) throw new HighlightRefused("A highlight needs quoted text.");
  if (quote.length > HIGHLIGHT_QUOTE_MAX)
    throw new HighlightRefused(
      `A highlight quotes at most ${HIGHLIGHT_QUOTE_MAX.toLocaleString("en-US")} characters.`,
    );
  const note = (input.note ?? "").trim();
  if (note.length > HIGHLIGHT_NOTE_MAX)
    throw new HighlightRefused(
      `A highlight's note is at most ${HIGHLIGHT_NOTE_MAX.toLocaleString("en-US")} characters.`,
    );
  return {
    quote,
    prefix: squash(input.prefix ?? "").slice(-HIGHLIGHT_CONTEXT_MAX),
    suffix: squash(input.suffix ?? "").slice(0, HIGHLIGHT_CONTEXT_MAX),
    note,
    createdAt: input.createdAt,
  };
}

export async function listHighlights(
  db: D1Database,
  userId: string,
  sourceId: string,
  { removed = false }: { removed?: boolean } = {},
): Promise<SourceHighlight[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} FROM source_highlights
        WHERE user_id = ? AND source_id = ?
          ${removed ? "" : "AND removed_at IS NULL"}
        ORDER BY created_at, rowid
        LIMIT ${HIGHLIGHTS_PER_SOURCE}`,
    )
    .bind(userId, sourceId)
    .all<SourceHighlight>();
  return results;
}

/** Live highlight counts for a page of sources, by id; absent means none. */
export async function highlightCounts(
  db: D1Database,
  userId: string,
  sourceIds: readonly string[],
): Promise<Map<string, number>> {
  if (!sourceIds.length) return new Map();
  const { results } = await db
    .prepare(
      `SELECT source_id AS sourceId, COUNT(*) AS n FROM source_highlights
        WHERE user_id = ? AND removed_at IS NULL
          AND source_id IN (SELECT value FROM json_each(?))
        GROUP BY source_id`,
    )
    .bind(userId, JSON.stringify(sourceIds))
    .all<{ sourceId: string; n: number }>();
  return new Map(results.map((row) => [row.sourceId, row.n]));
}

/**
 * Adds highlights to an owned source, skipping any whose quote, prefix and
 * suffix match one already live on it, and returns the ones it added. The
 * source must exist; the caller checks ownership through `readSource`.
 */
export async function addHighlights(
  db: D1Database,
  sourceId: string,
  inputs: readonly HighlightInput[],
  provenance: Provenance,
  now: number,
): Promise<SourceHighlight[]> {
  const userId = provenance.userId;
  const cleaned = inputs.map(cleanHighlight);
  const live = await listHighlights(db, userId, sourceId);
  const key = (h: { quote: string; prefix: string; suffix: string }) =>
    JSON.stringify([squash(h.quote), h.prefix, h.suffix]);
  const seen = new Set(live.map(key));
  const added: SourceHighlight[] = [];
  for (const input of cleaned) {
    if (seen.has(key(input))) continue;
    seen.add(key(input));
    added.push({
      highlightId: `${PREFIX}${crypto.randomUUID()}`,
      sourceId,
      quote: input.quote,
      prefix: input.prefix,
      suffix: input.suffix,
      note: input.note,
      sourceClient: provenance.client,
      createdAt: input.createdAt ?? now,
      updatedAt: now,
      removedAt: null,
    });
  }
  if (live.length + added.length > HIGHLIGHTS_PER_SOURCE)
    throw new HighlightRefused(
      `A source keeps at most ${HIGHLIGHTS_PER_SOURCE} highlights.`,
    );
  if (!added.length) return [];
  await db.batch([
    ...added.map((h) =>
      db
        .prepare(
          `INSERT INTO source_highlights (highlight_id, source_id, user_id,
             quote, prefix, suffix, note, source_agent, source_client,
             source_session, created_at, updated_at)
           SELECT ?, source_id, user_id, ?, ?, ?, ?, ?, ?, ?, ?, ?
             FROM sources WHERE source_id = ? AND user_id = ?`,
        )
        .bind(
          h.highlightId,
          h.quote,
          h.prefix,
          h.suffix,
          h.note,
          provenance.agent,
          provenance.client,
          provenance.session,
          h.createdAt,
          now,
          sourceId,
          userId,
        ),
    ),
    ...sourceSearchStatements(db, sourceId, userId),
  ]);
  return added;
}

async function readHighlight(
  db: D1Database,
  userId: string,
  highlightId: string,
): Promise<SourceHighlight | null> {
  return db
    .prepare(
      `SELECT ${COLUMNS} FROM source_highlights
        WHERE highlight_id = ? AND user_id = ?`,
    )
    .bind(highlightId, userId)
    .first<SourceHighlight>();
}

/** Sets a highlight's note; an empty note clears it. Null when not owned. */
export async function setHighlightNote(
  db: D1Database,
  userId: string,
  highlightId: string,
  note: string,
  now: number,
): Promise<SourceHighlight | null> {
  const head = await readHighlight(db, userId, highlightId);
  if (!head) return null;
  const { note: clean } = cleanHighlight({ quote: head.quote, note });
  await db.batch([
    db
      .prepare(
        `UPDATE source_highlights SET note = ?, updated_at = ?
          WHERE highlight_id = ? AND user_id = ?`,
      )
      .bind(clean, now, highlightId, userId),
    ...sourceSearchStatements(db, head.sourceId, userId),
  ]);
  return { ...head, note: clean, updatedAt: now };
}

/**
 * Removes a highlight or restores it: the row stays, so Restore is the same
 * control in the same place (P12). Null when not owned.
 */
export async function setHighlightRemoved(
  db: D1Database,
  userId: string,
  highlightId: string,
  removed: boolean,
  now: number,
): Promise<SourceHighlight | null> {
  const head = await readHighlight(db, userId, highlightId);
  if (!head) return null;
  const removedAt = removed ? (head.removedAt ?? now) : null;
  await db.batch([
    db
      .prepare(
        `UPDATE source_highlights SET removed_at = ?, updated_at = ?
          WHERE highlight_id = ? AND user_id = ?`,
      )
      .bind(removedAt, now, highlightId, userId),
    ...sourceSearchStatements(db, head.sourceId, userId),
  ]);
  return { ...head, removedAt, updatedAt: now };
}
