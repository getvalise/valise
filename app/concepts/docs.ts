/**
 * Docs: markdown documents work resumes from. A body with append-only
 * revisions that agents and the owner edit under a revision check, and
 * comment threads anchored to quotes of the text as it reads. ADR-0029.
 */
import { byline } from "~/concepts/agent-names";
import { anchorQuote, docText, newAnchor } from "~/concepts/doc-text";
import { everyTagSql } from "~/concepts/list-filters";
import type { Provenance } from "~/concepts/memories";
import {
  applySpanPatch,
  type SpanPatch,
  SpanPatchRefused,
} from "~/concepts/span-patch";
import type { TodoRef } from "~/concepts/todo-contracts";
import { uuid7 } from "~/lib/uuid7";
import { nowSeconds } from "~/r2/objects";
import { docKey, MAX_BODY_BYTES } from "~/search/project";
import { type ProjectionSelect, projectionStatement } from "~/search/write";

export const DOC_BODY_MAX = 100_000;
export const DOC_COMMENT_MAX = 16_384;
export const DOC_QUOTE_MAX = 2_000;
export const DOC_OPEN_THREAD_MAX = 200;
/** A create matching a live doc made this recently returns that doc. */
export const DOC_DUPLICATE_SECONDS = 600;
/** Comments shown per open thread unless `full` asks for all of them. */
export const DOC_COMMENTS_SHOWN = 10;
/** Resolved threads per page of `fetch` with `full`. */
export const DOC_RESOLVED_PAGE = 50;
/** Bytes of open threads' comments packed into the search projection. */
const PROJECTED_COMMENT_BYTES = 4_096;

export type DocAuthor = "owner" | "agent";

export type Doc = {
  docId: string;
  title: string;
  body: string;
  revision: number;
  project: string | null;
  tags: string[];
  refs: TodoRef[];
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
};

export type DocComment = {
  commentId: string;
  author: DocAuthor;
  /** The console's byline: "You" for the owner, the agent's name otherwise. */
  by: string;
  at: number;
  body: string;
};

export type DocThread = {
  threadId: string;
  quote: string;
  prefix: string;
  suffix: string;
  revision: number;
  state: "open" | "resolved";
  waitingOn: DocAuthor | null;
  resolvedBy: DocAuthor | null;
  createdAt: number;
  updatedAt: number;
  /** Null for a thread on the whole doc. */
  anchored: boolean | null;
  /** Where the quote sits in the text read against, when anchored. */
  start: number | null;
  end: number | null;
  comments: DocComment[];
  olderComments: number;
};

/** A refusal whose message says what to send instead. */
export class DocRefused extends Error {
  constructor(
    message: string,
    /** What the console words for itself; MCP sends the message. */
    readonly reason?:
      | "conflict"
      | "stale"
      | "ambiguous"
      | "missing"
      | "archived",
    /** The doc's current revision, for a conflict or a stale quote. */
    readonly revision?: number,
  ) {
    super(message);
  }
}

const DOC_ID = /^(?:doc:)?(doc_[0-9a-f-]{36})$/;

/** The bare `doc_…` id from `doc:doc_…` or `doc_…`, or null. */
export function docIdOf(id: string): string | null {
  return DOC_ID.exec(id)?.[1] ?? null;
}

export function docRef(docId: string): string {
  return docKey("doc", docId);
}

const other = (author: DocAuthor): DocAuthor =>
  author === "owner" ? "agent" : "owner";

const archivedRefusal = (docId: string) =>
  new DocRefused(
    `${docRef(docId)} is archived. Restore it with save_doc archived: false first.`,
    "archived",
  );

const conflict = (docId: string, revision: number) =>
  new DocRefused(
    `${docRef(docId)} is at revision ${revision}, not the expected one. Fetch it, merge your change into the current body, and save with expected_revision ${revision}.`,
    "conflict",
    revision,
  );

type DocRow = {
  doc_id: string;
  title: string;
  body: string;
  revision: number;
  project: string | null;
  tags_json: string;
  refs_json: string;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
};

function docOf(row: DocRow): Doc {
  return {
    docId: row.doc_id,
    title: row.title,
    body: row.body,
    revision: row.revision,
    project: row.project,
    tags: JSON.parse(row.tags_json) as string[],
    refs: JSON.parse(row.refs_json) as TodoRef[],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at,
  };
}

export async function readDoc(
  db: D1Database,
  userId: string,
  docId: string,
): Promise<Doc | null> {
  const row = await db
    .prepare(
      `SELECT doc_id, title, body, revision, project, tags_json, refs_json,
              created_at, updated_at, archived_at
         FROM docs WHERE user_id = ? AND doc_id = ?`,
    )
    .bind(userId, docId)
    .first<DocRow>();
  return row ? docOf(row) : null;
}

/**
 * A doc's search row as SQL: the title, then open threads' comments up to
 * 4 KB, then the body, cut at the 16 KB byte budget without splitting a code
 * point (as `capBody`). Only live docs match `where`, so nothing is
 * published for an archived one. The nine columns are `projectionStatement`'s
 * select form. ADR-0001, ADR-0029.
 */
export function docProjectionSql(where: string): string {
  // Open threads' comments, oldest first, cut to about 4 KB: the character
  // count is scaled by the text's bytes per character, so comments in a
  // multibyte script cannot crowd the body out of the 16 KB row.
  const packed = `COALESCE((SELECT substr(g, 1, MIN(${PROJECTED_COMMENT_BYTES},
        ${PROJECTED_COMMENT_BYTES} * length(g) / MAX(1, length(CAST(g AS BLOB))))) || char(10)
      FROM (SELECT group_concat(body, char(10)) AS g
        FROM (SELECT c.body FROM doc_comments c
                JOIN doc_threads t ON t.thread_id = c.thread_id
               WHERE c.doc_id = d.doc_id AND t.state = 'open'
               ORDER BY c.created_at, c.comment_id))
      WHERE g IS NOT NULL), '')
    || d.body`;
  const byte = (back: number) =>
    `hex(substr(CAST(p.packed AS BLOB), ${MAX_BODY_BYTES - back}, 1))`;
  const continuation = (back: number) => `${byte(back)} BETWEEN '80' AND 'BF'`;
  const trim = `CASE WHEN ${byte(0)} >= 'C0' THEN 1
    WHEN ${continuation(0)} AND ${byte(1)} >= 'E0' THEN 2
    WHEN ${continuation(0)} AND ${continuation(1)} AND ${byte(2)} >= 'F0' THEN 3 ELSE 0 END`;
  const body = `CASE WHEN length(CAST(p.packed AS BLOB)) <= ${MAX_BODY_BYTES} THEN p.packed
    ELSE CAST(substr(CAST(p.packed AS BLOB), 1, ${MAX_BODY_BYTES} - (${trim})) AS TEXT) END`;
  return `SELECT 'doc:' || p.doc_id AS doc_key, p.user_id AS user_id, 'doc' AS concept,
      p.doc_id AS concept_id, p.project AS project, p.title AS title, ${body} AS body,
      COALESCE((SELECT group_concat(value, ' ') FROM json_each(p.tags_json)
        WHERE type = 'text'), '') AS tags, p.updated_at AS updated_at
      FROM (SELECT d.doc_id, d.user_id, d.project, d.title, d.tags_json, d.updated_at,
                   ${packed} AS packed
              FROM docs d
             WHERE d.archived_at IS NULL AND ${where}) p
      -- An upsert's SELECT needs its own WHERE, or SQLite reads ON CONFLICT
      -- as this FROM's join constraint.
      WHERE 1`;
}

/**
 * The doc's search row, read after the batch's earlier writes, so a
 * comment and a revision committed together cannot project a stale row.
 * Clearing first removes the row of a doc just archived.
 */
function docProjection(
  db: D1Database,
  userId: string,
  docId: string,
): D1PreparedStatement[] {
  const projection: ProjectionSelect = {
    selectSql: docProjectionSql("d.user_id = ? AND d.doc_id = ?"),
    bindings: [userId, docId],
  };
  const key = docRef(docId);
  return [
    projectionStatement(db, null, key),
    projectionStatement(db, projection, key),
  ];
}

export type DocDraft = {
  title: string;
  body: string;
  project?: string | null;
  tags?: string[];
  refs?: TodoRef[];
  note?: string;
};

export type DocSaved = {
  doc: Doc;
  created: boolean;
  /** Open threads anchored before this save and not after it. */
  detached: { threadId: string; quote: string }[];
};

function checkBody(body: string): void {
  if (body.length > DOC_BODY_MAX)
    throw new DocRefused(
      `A doc's body holds at most ${DOC_BODY_MAX.toLocaleString("en-US")} characters; this one has ${body.length.toLocaleString("en-US")}.`,
    );
}

/**
 * A new doc at revision 1. A create whose title and body match a live doc
 * of the caller's made in the last ten minutes returns that doc and writes
 * nothing, so a retried create is safe.
 */
export async function createDoc(
  db: D1Database,
  draft: DocDraft,
  author: DocAuthor,
  provenance: Provenance,
): Promise<DocSaved> {
  const title = draft.title.trim();
  if (!title) throw new DocRefused("A new doc needs a title.");
  checkBody(draft.body);
  const now = nowSeconds();
  const twin = await db
    .prepare(
      `SELECT doc_id FROM docs
        WHERE user_id = ? AND archived_at IS NULL AND title = ? AND body = ?
          AND created_at >= ?
        ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(provenance.userId, title, draft.body, now - DOC_DUPLICATE_SECONDS)
    .first<{ doc_id: string }>();
  if (twin) {
    const doc = await readDoc(db, provenance.userId, twin.doc_id);
    if (doc) return { doc, created: false, detached: [] };
  }
  const docId = `doc_${uuid7()}`;
  await db.batch([
    db
      .prepare(
        `INSERT INTO docs (doc_id, user_id, title, body, revision, project, tags_json,
           refs_json, source_agent, source_client, source_session, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        docId,
        provenance.userId,
        title,
        draft.body,
        draft.project ?? null,
        JSON.stringify(draft.tags ?? []),
        JSON.stringify(draft.refs ?? []),
        provenance.agent,
        provenance.client,
        provenance.session,
        now,
        now,
      ),
    revisionInsert(
      db,
      docId,
      1,
      draft.body,
      draft.note ?? "",
      author,
      provenance,
      now,
    ),
    ...docProjection(db, provenance.userId, docId),
  ]);
  const doc = await readDoc(db, provenance.userId, docId);
  if (doc === null) throw new Error("the saved doc did not persist");
  return { doc, created: true, detached: [] };
}

function revisionInsert(
  db: D1Database,
  docId: string,
  revision: number,
  body: string,
  note: string,
  author: DocAuthor,
  provenance: Provenance,
  now: number,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO doc_revisions (revision_id, doc_id, user_id, revision, body, note,
         author, source_agent, source_client, source_session, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM docs WHERE doc_id = ? AND user_id = ? AND revision = ?)`,
    )
    .bind(
      `drv_${uuid7()}`,
      docId,
      provenance.userId,
      revision,
      body,
      note,
      author,
      provenance.agent,
      provenance.client,
      provenance.session,
      now,
      docId,
      provenance.userId,
      revision,
    );
}

export type DocChange = {
  /** The revision the caller last read; needed for a body change only. */
  expectedRevision?: number;
  body?: string;
  patch?: SpanPatch[];
  note?: string;
  title?: string;
  project?: string | null;
  tags?: string[];
  refs?: TodoRef[];
  archived?: boolean;
};

/**
 * Changes an existing doc. A new body, whole or by patch, is a revision and
 * needs the head revision the caller read. Title, project, tags and refs are
 * details: they need no revision and the last write wins, each only when
 * sent. `archived` archives or restores, and unpublishes or republishes the
 * search row in the same batch.
 */
export async function updateDoc(
  db: D1Database,
  docId: string,
  change: DocChange,
  author: DocAuthor,
  provenance: Provenance,
): Promise<DocSaved> {
  const userId = provenance.userId;
  const head = await readDoc(db, userId, docId);
  if (head === null)
    throw new DocRefused(`No doc exists for ${docRef(docId)}.`);
  if (change.body !== undefined && change.patch !== undefined)
    throw new DocRefused("Send body or patch, not both.");
  let body: string | null = null;
  if (change.body !== undefined || change.patch !== undefined) {
    // Restoring is its own call, even when this one also sends archived: false.
    if (head.archivedAt !== null) throw archivedRefusal(docId);
    if (change.expectedRevision === undefined)
      throw new DocRefused(
        `Pass expected_revision ${head.revision} to change the body of ${docRef(docId)}.`,
      );
    if (change.expectedRevision !== head.revision)
      throw conflict(docId, head.revision);
    try {
      body =
        change.body ??
        applySpanPatch(head.body, change.patch ?? [], {
          name: docRef(docId),
          reread: "fetch",
          whenEmpty: `The patch would leave ${docRef(docId)} empty.`,
          trimEdges: false,
        });
    } catch (error) {
      if (error instanceof SpanPatchRefused)
        throw new DocRefused(error.message);
      throw error;
    }
    checkBody(body);
    if (body === head.body) body = null;
  }

  const now = nowSeconds();
  const sets: string[] = [];
  const values: (string | number | null)[] = [];
  const set = (column: string, value: string | number | null) => {
    sets.push(`${column} = ?`);
    values.push(value);
  };
  if (change.title !== undefined && change.title.trim() !== head.title) {
    if (!change.title.trim())
      throw new DocRefused("A doc's title cannot be empty.");
    set("title", change.title.trim());
  }
  if (change.project !== undefined && change.project !== head.project)
    set("project", change.project);
  if (change.tags !== undefined) set("tags_json", JSON.stringify(change.tags));
  if (change.refs !== undefined) set("refs_json", JSON.stringify(change.refs));
  if (
    change.archived !== undefined &&
    change.archived !== (head.archivedAt !== null)
  )
    set("archived_at", change.archived ? now : null);

  if (body === null && sets.length === 0)
    return { doc: head, created: false, detached: [] };

  const statements: D1PreparedStatement[] = [];
  const revision = head.revision + 1;
  if (body !== null) {
    statements.push(
      db
        .prepare(
          `UPDATE docs SET body = ?, revision = ?, updated_at = ?
            WHERE doc_id = ? AND user_id = ? AND revision = ? AND archived_at IS NULL`,
        )
        .bind(body, revision, now, docId, userId, head.revision),
      // Written only when the head moved to this revision above, so a save
      // that lost to an archive writes nothing. Unique (doc_id, revision):
      // one that lost to another save fails here and the batch rolls back.
      revisionInsert(
        db,
        docId,
        revision,
        body,
        change.note ?? "",
        author,
        provenance,
        now,
      ),
    );
  }
  if (sets.length) {
    set("updated_at", now);
    // With a body, the details ride on it: applied only if it was.
    statements.push(
      db
        .prepare(
          `UPDATE docs SET ${sets.join(", ")} WHERE doc_id = ? AND user_id = ?${body === null ? "" : " AND revision = ?"}`,
        )
        .bind(...values, docId, userId, ...(body === null ? [] : [revision])),
    );
  }
  statements.push(...docProjection(db, userId, docId));
  try {
    await db.batch(statements);
  } catch (error) {
    if (body !== null) {
      const current = await readDoc(db, userId, docId);
      if (current !== null && current.revision !== head.revision)
        throw conflict(docId, current.revision);
    }
    throw error;
  }
  const doc = await readDoc(db, userId, docId);
  if (doc === null) throw new Error("the saved doc did not persist");
  if (body !== null && doc.revision !== revision) {
    // Archived or saved by someone else between the read and the batch.
    if (doc.archivedAt !== null) throw archivedRefusal(docId);
    throw conflict(docId, doc.revision);
  }
  const detached =
    body === null
      ? []
      : await newlyDetached(db, userId, docId, head.body, body);
  return { doc, created: false, detached };
}

/** Open quoted threads that anchored in `before` and do not in `after`. */
async function newlyDetached(
  db: D1Database,
  userId: string,
  docId: string,
  before: string,
  after: string,
): Promise<{ threadId: string; quote: string }[]> {
  const { results } = await db
    .prepare(
      `SELECT thread_id, quote, prefix, suffix FROM doc_threads
        WHERE doc_id = ? AND user_id = ? AND state = 'open' AND quote != ''`,
    )
    .bind(docId, userId)
    .all<{
      thread_id: string;
      quote: string;
      prefix: string;
      suffix: string;
    }>();
  if (!results.length) return [];
  const was = docText(before);
  const now = docText(after);
  return results
    .filter(
      (row) => anchorQuote(was, row) !== null && anchorQuote(now, row) === null,
    )
    .map((row) => ({ threadId: row.thread_id, quote: row.quote }));
}

export type DocCommentInput = {
  /** Opens a thread on this quote of the text as it reads. */
  quote?: string;
  prefix?: string;
  suffix?: string;
  /** The revision the quote was read from; refused unless it is the head. */
  revision?: number;
  /** Replies to, resolves or reopens this thread. */
  thread?: string;
  body?: string;
  resolve?: boolean;
};

export type DocCommented = {
  threadId: string;
  commentId: string | null;
  state: "open" | "resolved";
  waitingOn: DocAuthor | null;
  /** Null for a thread on the whole doc. */
  anchored: boolean | null;
};

type ThreadRow = {
  thread_id: string;
  quote: string;
  prefix: string;
  suffix: string;
  revision: number;
  state: "open" | "resolved";
  waiting_on: DocAuthor | null;
  resolved_by: DocAuthor | null;
  created_at: number;
  updated_at: number;
};

const THREAD_COLUMNS = `thread_id, quote, prefix, suffix, revision, state, waiting_on,
  resolved_by, created_at, updated_at`;

/**
 * Opens a thread, replies to one, or resolves or reopens it, each in one
 * batch with the doc's search row. A thread's state follows the table in
 * ADR-0029: a comment leaves it open and waiting on the other side; resolve
 * clears `waiting_on`; reopen without a comment waits on the side that did
 * not reopen it; a repeated resolve or reopen changes nothing. A comment
 * identical to the thread's last one by the same author is not added again.
 */
export async function commentDoc(
  db: D1Database,
  docId: string,
  input: DocCommentInput,
  author: DocAuthor,
  provenance: Provenance,
): Promise<DocCommented> {
  const userId = provenance.userId;
  const doc = await readDoc(db, userId, docId);
  if (doc === null) throw new DocRefused(`No doc exists for ${docRef(docId)}.`);
  if (doc.archivedAt !== null) throw archivedRefusal(docId);
  const body = input.body?.trim() ?? "";
  if (body.length > DOC_COMMENT_MAX)
    throw new DocRefused(
      `A comment holds at most ${DOC_COMMENT_MAX.toLocaleString("en-US")} characters.`,
    );
  const now = nowSeconds();

  if (input.thread !== undefined) {
    if (input.quote !== undefined)
      throw new DocRefused(
        "Send quote to open a thread, or thread to reply; not both.",
      );
    const thread = await db
      .prepare(
        `SELECT ${THREAD_COLUMNS} FROM doc_threads
          WHERE thread_id = ? AND doc_id = ? AND user_id = ?`,
      )
      .bind(input.thread, docId, userId)
      .first<ThreadRow>();
    if (thread === null)
      throw new DocRefused(`${docRef(docId)} has no thread ${input.thread}.`);
    if (input.resolve === undefined && !body)
      throw new DocRefused("A reply needs a body.");
    const last = body ? await lastComment(db, thread.thread_id) : null;
    const comment =
      body && !(last?.author === author && last.body === body) ? body : null;

    let state = thread.state;
    let waitingOn = thread.waiting_on;
    let resolvedBy = thread.resolved_by;
    if (input.resolve === true) {
      if (thread.state !== "resolved") {
        state = "resolved";
        waitingOn = null;
        resolvedBy = author;
      }
    } else if (input.resolve === false || comment !== null) {
      // A reply or a reopen: open, waiting on the other side. A retried
      // reopen of an open thread with nothing to add is a no-op.
      if (
        !(
          input.resolve === false &&
          thread.state === "open" &&
          comment === null
        )
      ) {
        state = "open";
        waitingOn = other(author);
        resolvedBy = null;
      }
    }
    const changed =
      state !== thread.state ||
      waitingOn !== thread.waiting_on ||
      resolvedBy !== thread.resolved_by ||
      comment !== null;
    if (!changed)
      return {
        threadId: thread.thread_id,
        commentId: null,
        state,
        waitingOn,
        anchored: anchoredIn(doc.body, thread),
      };
    if (state === "open" && thread.state === "resolved")
      await checkOpenThreads(db, userId, docId);
    const commentId = comment === null ? null : `dcm_${uuid7()}`;
    const reopening = state === "open" && thread.state === "resolved";
    const [updated] = await db.batch([
      // Guarded in the batch, so an archive or a full doc that landed after
      // the reads above wins: nothing is written.
      db
        .prepare(
          `UPDATE doc_threads SET state = ?, waiting_on = ?, resolved_by = ?, updated_at = ?
            WHERE thread_id = ? AND user_id = ? AND ${LIVE_DOC}${reopening ? ` AND ${ROOM_FOR_THREAD}` : ""}`,
        )
        .bind(
          state,
          waitingOn,
          resolvedBy,
          now,
          thread.thread_id,
          userId,
          docId,
          userId,
          ...(reopening ? [docId, userId] : []),
        ),
      ...(commentId === null || comment === null
        ? []
        : [
            commentInsert(
              db,
              commentId,
              thread.thread_id,
              docId,
              comment,
              author,
              provenance,
              now,
            ),
          ]),
      ...docProjection(db, userId, docId),
    ]);
    if (!updated.meta.changes) throw await refusalAfterRace(db, userId, docId);
    return {
      threadId: thread.thread_id,
      commentId,
      state,
      waitingOn,
      anchored: anchoredIn(doc.body, thread),
    };
  }

  if (input.resolve !== undefined)
    throw new DocRefused("resolve needs the thread it applies to.");
  if (!body) throw new DocRefused("A comment needs a body.");
  let anchor = { quote: "", prefix: "", suffix: "" };
  if (input.quote !== undefined && input.quote.trim() !== "") {
    if (input.revision !== undefined && input.revision !== doc.revision)
      throw new DocRefused(
        `${docRef(docId)} is at revision ${doc.revision}. Fetch it and quote the current text.`,
        "stale",
        doc.revision,
      );
    if (input.quote.length > DOC_QUOTE_MAX)
      throw new DocRefused(
        `A quote holds at most ${DOC_QUOTE_MAX.toLocaleString("en-US")} characters.`,
      );
    const made = newAnchor(docText(doc.body), {
      quote: input.quote,
      prefix: input.prefix ?? "",
      suffix: input.suffix ?? "",
    });
    if (!made.ok)
      throw new DocRefused(
        made.reason === "missing"
          ? `The quote is not in ${docRef(docId)} as it reads. Quote a phrase of plain words from one paragraph, without markdown syntax such as **, \`, [ ]( ) or #.`
          : `The quote appears ${made.occurrences} times in ${docRef(docId)}. Quote a longer phrase, or send prefix or suffix with the words just before or after it.`,
        made.reason,
      );
    anchor = { quote: made.quote, prefix: made.prefix, suffix: made.suffix };
  }

  // A retried open: the same anchor, open, ending in this same comment.
  const twin = await db
    .prepare(
      `SELECT t.thread_id FROM doc_threads t
        WHERE t.doc_id = ? AND t.user_id = ? AND t.state = 'open'
          AND t.quote = ? AND t.prefix = ? AND t.suffix = ?
          AND (SELECT c.body || char(0) || c.author FROM doc_comments c
                WHERE c.thread_id = t.thread_id
                ORDER BY c.created_at DESC, c.comment_id DESC LIMIT 1) = ?
        LIMIT 1`,
    )
    .bind(
      docId,
      userId,
      anchor.quote,
      anchor.prefix,
      anchor.suffix,
      `${body}\u0000${author}`,
    )
    .first<{ thread_id: string }>();
  if (twin)
    return {
      threadId: twin.thread_id,
      commentId: null,
      state: "open",
      waitingOn: other(author),
      anchored: anchor.quote ? true : null,
    };

  await checkOpenThreads(db, userId, docId);
  const threadId = `dth_${uuid7()}`;
  const commentId = `dcm_${uuid7()}`;
  const [inserted] = await db.batch([
    db
      .prepare(
        `INSERT INTO doc_threads (thread_id, doc_id, user_id, quote, prefix, suffix,
           revision, state, waiting_on, resolved_by, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, 'open', ?, NULL, ?, ?
          WHERE ${LIVE_DOC} AND ${ROOM_FOR_THREAD}`,
      )
      .bind(
        threadId,
        docId,
        userId,
        anchor.quote,
        anchor.prefix,
        anchor.suffix,
        doc.revision,
        other(author),
        now,
        now,
        docId,
        userId,
        docId,
        userId,
      ),
    commentInsert(
      db,
      commentId,
      threadId,
      docId,
      body,
      author,
      provenance,
      now,
    ),
    ...docProjection(db, userId, docId),
  ]);
  if (!inserted.meta.changes) throw await refusalAfterRace(db, userId, docId);
  return {
    threadId,
    commentId,
    state: "open",
    waitingOn: other(author),
    anchored: anchor.quote ? true : null,
  };
}

/** The doc is the caller's and live; binds doc id, then user id. */
const LIVE_DOC = `EXISTS (SELECT 1 FROM docs
  WHERE doc_id = ? AND user_id = ? AND archived_at IS NULL)`;

/** The doc holds fewer open threads than its cap; binds doc id, user id. */
const ROOM_FOR_THREAD = `(SELECT COUNT(*) FROM doc_threads
  WHERE doc_id = ? AND user_id = ? AND state = 'open') < ${DOC_OPEN_THREAD_MAX}`;

/** Why a guarded write wrote nothing: archived meanwhile, or the doc is full. */
async function refusalAfterRace(
  db: D1Database,
  userId: string,
  docId: string,
): Promise<DocRefused> {
  const doc = await readDoc(db, userId, docId);
  if (doc === null)
    return new DocRefused(`No doc exists for ${docRef(docId)}.`);
  if (doc.archivedAt !== null) return archivedRefusal(docId);
  return fullRefusal(docId);
}

const fullRefusal = (docId: string) =>
  new DocRefused(
    `${docRef(docId)} has ${DOC_OPEN_THREAD_MAX} open threads, the most it holds. Resolve some before opening another.`,
  );

async function checkOpenThreads(
  db: D1Database,
  userId: string,
  docId: string,
): Promise<void> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM doc_threads
        WHERE doc_id = ? AND user_id = ? AND state = 'open'`,
    )
    .bind(docId, userId)
    .first<{ n: number }>();
  if ((row?.n ?? 0) >= DOC_OPEN_THREAD_MAX) throw fullRefusal(docId);
}

async function lastComment(
  db: D1Database,
  threadId: string,
): Promise<{ author: DocAuthor; body: string } | null> {
  return db
    .prepare(
      `SELECT author, body FROM doc_comments WHERE thread_id = ?
        ORDER BY created_at DESC, comment_id DESC LIMIT 1`,
    )
    .bind(threadId)
    .first<{ author: DocAuthor; body: string }>();
}

function commentInsert(
  db: D1Database,
  commentId: string,
  threadId: string,
  docId: string,
  body: string,
  author: DocAuthor,
  provenance: Provenance,
  now: number,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO doc_comments (comment_id, thread_id, doc_id, user_id, author, body,
         source_agent, source_client, source_session, source_session_name, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM doc_threads WHERE thread_id = ? AND user_id = ?)
          AND ${LIVE_DOC}`,
    )
    .bind(
      commentId,
      threadId,
      docId,
      provenance.userId,
      author,
      body,
      provenance.agent,
      provenance.client,
      provenance.session,
      provenance.sessionName ?? null,
      now,
      threadId,
      provenance.userId,
      docId,
      provenance.userId,
    );
}

function anchoredIn(
  body: string,
  thread: { quote: string; prefix: string; suffix: string },
) {
  return thread.quote ? anchorQuote(docText(body), thread) !== null : null;
}

type CommentRow = {
  comment_id: string;
  thread_id: string;
  author: DocAuthor;
  body: string;
  source_agent: string;
  source_session_name: string | null;
  created_at: number;
};

function commentOf(row: CommentRow): DocComment {
  return {
    commentId: row.comment_id,
    author: row.author,
    by:
      row.author === "owner"
        ? "You"
        : byline(row.source_agent, row.source_session_name),
    at: row.created_at,
    body: row.body,
  };
}

async function withComments(
  db: D1Database,
  userId: string,
  docId: string,
  rows: ThreadRow[],
  text: string,
  all: boolean,
): Promise<DocThread[]> {
  if (!rows.length) return [];
  const { results } = await db
    .prepare(
      `SELECT comment_id, thread_id, author, body, source_agent, source_session_name, created_at
         FROM doc_comments
        WHERE doc_id = ? AND user_id = ?
          AND thread_id IN (SELECT value FROM json_each(?))
        ORDER BY created_at, comment_id`,
    )
    .bind(docId, userId, JSON.stringify(rows.map((row) => row.thread_id)))
    .all<CommentRow>();
  const byThread = new Map<string, DocComment[]>();
  for (const row of results) {
    const list = byThread.get(row.thread_id) ?? [];
    list.push(commentOf(row));
    byThread.set(row.thread_id, list);
  }
  return rows.map((row) => {
    const comments = byThread.get(row.thread_id) ?? [];
    const shown = all ? comments : comments.slice(-DOC_COMMENTS_SHOWN);
    const at = row.quote ? anchorQuote(text, row) : null;
    return {
      threadId: row.thread_id,
      quote: row.quote,
      prefix: row.prefix,
      suffix: row.suffix,
      revision: row.revision,
      state: row.state,
      waitingOn: row.waiting_on,
      resolvedBy: row.resolved_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      anchored: row.quote ? at !== null : null,
      start: at?.start ?? null,
      end: at?.end ?? null,
      comments: shown,
      olderComments: comments.length - shown.length,
    };
  });
}

/** Whole-doc threads, then detached ones, then the rest in document order. */
function readingOrder(threads: DocThread[]): DocThread[] {
  const rank = (t: DocThread) => (t.anchored === null ? 0 : t.anchored ? 2 : 1);
  return [...threads].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.start ?? 0) - (b.start ?? 0) ||
      a.createdAt - b.createdAt,
  );
}

/**
 * Every open thread of a doc in reading order, anchored against `body` (the
 * head, or an earlier revision's body for a revision view), with its ten
 * newest comments, or all of them with `all`. `upTo` keeps threads taken
 * from that revision or earlier.
 */
export async function openThreads(
  db: D1Database,
  userId: string,
  docId: string,
  body: string,
  { all = false, upTo }: { all?: boolean; upTo?: number } = {},
): Promise<DocThread[]> {
  const { results } = await db
    .prepare(
      `SELECT ${THREAD_COLUMNS} FROM doc_threads
        WHERE doc_id = ? AND user_id = ? AND state = 'open' AND revision <= ?`,
    )
    .bind(docId, userId, upTo ?? Number.MAX_SAFE_INTEGER)
    .all<ThreadRow>();
  return readingOrder(
    await withComments(db, userId, docId, results, docText(body), all),
  );
}

/** Resolved threads, newest first, a page at a time; `cursor` is an offset. */
export async function resolvedThreads(
  db: D1Database,
  userId: string,
  docId: string,
  body: string,
  offset: number,
  upTo?: number,
): Promise<{ threads: DocThread[]; next: number | null }> {
  const { results } = await db
    .prepare(
      `SELECT ${THREAD_COLUMNS} FROM doc_threads
        WHERE doc_id = ? AND user_id = ? AND state = 'resolved' AND revision <= ?
        ORDER BY updated_at DESC, thread_id DESC LIMIT ? OFFSET ?`,
    )
    .bind(
      docId,
      userId,
      upTo ?? Number.MAX_SAFE_INTEGER,
      DOC_RESOLVED_PAGE + 1,
      offset,
    )
    .all<ThreadRow>();
  const page = results.slice(0, DOC_RESOLVED_PAGE);
  return {
    threads: await withComments(db, userId, docId, page, docText(body), true),
    next:
      results.length > DOC_RESOLVED_PAGE ? offset + DOC_RESOLVED_PAGE : null,
  };
}

export async function countResolvedThreads(
  db: D1Database,
  userId: string,
  docId: string,
  upTo?: number,
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM doc_threads
        WHERE doc_id = ? AND user_id = ? AND state = 'resolved' AND revision <= ?`,
    )
    .bind(docId, userId, upTo ?? Number.MAX_SAFE_INTEGER)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function revisionBody(
  db: D1Database,
  userId: string,
  docId: string,
  revision: number,
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT body FROM doc_revisions WHERE doc_id = ? AND user_id = ? AND revision = ?`,
    )
    .bind(docId, userId, revision)
    .first<{ body: string }>();
  return row?.body ?? null;
}

export type DocTranscript = {
  id: string;
  title: string | null;
  client: string;
  lastAt: number;
};

/** The ten transcripts that most recently mention the doc. ADR-0029. */
export async function docTranscripts(
  db: D1Database,
  userId: string,
  docId: string,
): Promise<DocTranscript[]> {
  const { results } = await db
    .prepare(
      `SELECT t.transcript_id AS id, t.title, t.client, t.last_at
         FROM transcript_mentions m
         JOIN transcripts t ON t.transcript_id = m.transcript_id AND t.user_id = ?
        WHERE m.ref = ?
        ORDER BY t.last_at DESC LIMIT 10`,
    )
    .bind(userId, docRef(docId))
    .all<{
      id: string;
      title: string | null;
      client: string;
      last_at: number;
    }>();
  return results.map((row) => ({
    id: `transcript:${row.id}`,
    title: row.title,
    client: row.client,
    lastAt: row.last_at,
  }));
}

export type BriefDocRow = {
  doc_id: string;
  title: string;
  waiting_on_agent: number;
  waiting_on_owner: number;
  updated_at: number;
};

/**
 * Live docs with open threads, those waiting on an agent first, then by
 * latest thread activity, at most `limit` rows. One query over the
 * `(user_id, state, updated_at)` thread index, grouped by doc.
 */
export async function briefDocRows(
  db: D1Database,
  userId: string,
  project: string | null,
  limit: number,
): Promise<BriefDocRow[]> {
  const { results } = await db
    .prepare(
      `SELECT d.doc_id, d.title,
              SUM(t.waiting_on = 'agent') AS waiting_on_agent,
              SUM(t.waiting_on = 'owner') AS waiting_on_owner,
              MAX(t.updated_at) AS updated_at
         FROM doc_threads t
         JOIN docs d ON d.doc_id = t.doc_id AND d.user_id = t.user_id
        WHERE t.user_id = ?1 AND t.state = 'open' AND d.archived_at IS NULL
          AND (?2 IS NULL OR d.project = ?2)
        GROUP BY d.doc_id
        ORDER BY SUM(t.waiting_on = 'agent') > 0 DESC, MAX(t.updated_at) DESC, d.doc_id
        LIMIT ?3`,
    )
    .bind(userId, project, limit)
    .all<BriefDocRow>();
  return results;
}

/** Revision and open-thread count for each doc a search returned. */
export async function docSearchFacts(
  db: D1Database,
  userId: string,
  docIds: string[],
): Promise<Map<string, { revision: number; open_threads: number }>> {
  if (!docIds.length) return new Map();
  const { results } = await db
    .prepare(
      `SELECT d.doc_id, d.revision,
              (SELECT COUNT(*) FROM doc_threads t
                WHERE t.doc_id = d.doc_id AND t.state = 'open') AS open_threads
         FROM docs d
        WHERE d.user_id = ? AND d.doc_id IN (SELECT value FROM json_each(?))`,
    )
    .bind(userId, JSON.stringify(docIds))
    .all<{ doc_id: string; revision: number; open_threads: number }>();
  return new Map(
    results.map((row) => [
      row.doc_id,
      { revision: row.revision, open_threads: row.open_threads },
    ]),
  );
}

/** A row of the console's list: the doc without its body, and its waits. */
export type DocListRow = Omit<Doc, "body" | "refs"> & {
  waitingOnOwner: number;
  waitingOnAgent: number;
};

export const DOC_LIST_PAGE = 30;
/** The most docs "Waiting on you" shows; past this, the list below has them. */
const DOC_WAITING_MAX = 50;

export type DocListQuery = {
  archived: boolean;
  sort: "created" | "updated";
  project?: string;
  /** Every one of these, as the other lists filter tags. */
  tags?: string[];
  /** Only these docs, in this order: a search's hits. Disables paging. */
  ids?: string[];
  /** The last row of the page before, as `docCursor` wrote it. */
  after?: string;
};

const LIST_COLUMNS = `d.doc_id, d.title, d.revision, d.project, d.tags_json,
  d.created_at, d.updated_at, d.archived_at,
  (SELECT COUNT(*) FROM doc_threads t WHERE t.doc_id = d.doc_id
     AND t.state = 'open' AND t.waiting_on = 'owner') AS waiting_owner,
  (SELECT COUNT(*) FROM doc_threads t WHERE t.doc_id = d.doc_id
     AND t.state = 'open' AND t.waiting_on = 'agent') AS waiting_agent`;

type ListRow = Omit<DocRow, "body" | "refs_json"> & {
  waiting_owner: number;
  waiting_agent: number;
};

function listRowOf(row: ListRow): DocListRow {
  const {
    body: _body,
    refs: _refs,
    ...doc
  } = docOf({
    ...row,
    body: "",
    refs_json: "[]",
  });
  return {
    ...doc,
    waitingOnOwner: row.waiting_owner,
    waitingOnAgent: row.waiting_agent,
  };
}

/**
 * Live docs with a thread waiting on the owner, by their latest thread
 * activity: the list's first group. One query on the thread index.
 */
export async function waitingDocs(
  db: D1Database,
  userId: string,
): Promise<DocListRow[]> {
  const { results } = await db
    .prepare(
      `SELECT ${LIST_COLUMNS}
         FROM (SELECT doc_id, MAX(updated_at) AS at FROM doc_threads
                WHERE user_id = ? AND state = 'open' AND waiting_on = 'owner'
                GROUP BY doc_id) w
         JOIN docs d ON d.doc_id = w.doc_id AND d.user_id = ?
        WHERE d.archived_at IS NULL
        ORDER BY w.at DESC, d.doc_id DESC LIMIT ?`,
    )
    .bind(userId, userId, DOC_WAITING_MAX)
    .all<ListRow>();
  return results.map(listRowOf);
}

/** A page boundary as a URL value: the sort column's time and the id. */
export function docCursor(row: DocListRow, sort: DocListQuery["sort"]): string {
  return `${sort === "updated" ? row.updatedAt : row.createdAt}.${row.docId}`;
}

const CURSOR = /^(\d+)\.(doc_[0-9a-f-]{36})$/;

/**
 * Thirty docs, newest first by `created_at` (or `updated_at`), after the
 * cursor, so a row does not move while the owner pages (P4). With `ids`,
 * those docs in the order given, unpaged.
 */
export async function listDocs(
  db: D1Database,
  userId: string,
  query: DocListQuery,
): Promise<{ rows: DocListRow[]; next: string | null }> {
  const where = [
    "d.user_id = ?",
    query.archived ? "d.archived_at IS NOT NULL" : "d.archived_at IS NULL",
  ];
  const values: (string | number)[] = [userId];
  if (query.project) {
    where.push("d.project = ?");
    values.push(query.project);
  }
  if (query.tags?.length) {
    where.push(everyTagSql("d.tags_json"));
    values.push(JSON.stringify(query.tags));
  }
  if (query.ids) {
    if (!query.ids.length) return { rows: [], next: null };
    where.push(`d.doc_id IN (${query.ids.map(() => "?").join(", ")})`);
    values.push(...query.ids);
    const { results } = await db
      .prepare(
        `SELECT ${LIST_COLUMNS} FROM docs d WHERE ${where.join(" AND ")}`,
      )
      .bind(...values)
      .all<ListRow>();
    const order = new Map(query.ids.map((id, i) => [id, i]));
    return {
      rows: results
        .map(listRowOf)
        .sort((a, b) => (order.get(a.docId) ?? 0) - (order.get(b.docId) ?? 0)),
      next: null,
    };
  }
  const column = query.sort === "updated" ? "d.updated_at" : "d.created_at";
  const after = query.after?.match(CURSOR);
  if (after) {
    where.push(`(${column} < ? OR (${column} = ? AND d.doc_id < ?))`);
    values.push(Number(after[1]), Number(after[1]), after[2]);
  }
  const { results } = await db
    .prepare(
      `SELECT ${LIST_COLUMNS} FROM docs d WHERE ${where.join(" AND ")}
        ORDER BY ${column} DESC, d.doc_id DESC LIMIT ?`,
    )
    .bind(...values, DOC_LIST_PAGE + 1)
    .all<ListRow>();
  const rows = results.slice(0, DOC_LIST_PAGE).map(listRowOf);
  return {
    rows,
    next:
      results.length > DOC_LIST_PAGE
        ? docCursor(rows[rows.length - 1], query.sort)
        : null,
  };
}

/** Revisions newest first, for the history modal: no bodies. */
export async function docRevisions(
  db: D1Database,
  userId: string,
  docId: string,
): Promise<
  {
    revision: number;
    note: string;
    author: DocAuthor;
    by: string;
    createdAt: number;
  }[]
> {
  const { results } = await db
    .prepare(
      `SELECT revision, note, author, source_agent, source_client,
              source_session, created_at
         FROM doc_revisions WHERE doc_id = ? AND user_id = ?
        ORDER BY revision DESC`,
    )
    .bind(docId, userId)
    .all<{
      revision: number;
      note: string;
      author: DocAuthor;
      source_agent: string | null;
      source_client: string | null;
      source_session: string | null;
      created_at: number;
    }>();
  return results.map((row) => ({
    revision: row.revision,
    note: row.note,
    author: row.author,
    by: row.author === "owner" ? "You" : byline(row.source_agent, null),
    createdAt: row.created_at,
  }));
}
