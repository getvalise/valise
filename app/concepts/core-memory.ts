import { byline } from "./agent-names";

/**
 * A core memory is an ordinary memory of this type: one live per project and
 * one with no project, the global core, which `get_brief` hands every
 * session whole. Its body is capped, and agents change it only with span
 * patches, never a wholesale rewrite. ADR-0025.
 */
export const CORE_TYPE = "core";

/** Characters of body: a project's core, and the global one. */
export const CORE_CAP = { project: 3000, global: 2000 } as const;

/** Lines named in an over-cap refusal, per list. */
const NAMED_LINES = 3;

/** A core memory write that would break the cap, the one-per-project rule or a patch. */
export class CoreMemoryError extends Error {}

/** `core` written in any case is the core type. */
export function isCoreType(type: string | undefined): boolean {
  return type !== undefined && type.trim().toLowerCase() === CORE_TYPE;
}

export function coreCap(project: string | null): number {
  return project === null ? CORE_CAP.global : CORE_CAP.project;
}

function coreName(project: string | null): string {
  return project === null
    ? "The global core memory"
    : `The core memory for project "${project}"`;
}

/** One span edit: replace `old_text`'s one occurrence, or append without it. */
export type CorePatch = { old_text?: string; new_text: string };

function occurrences(text: string, part: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1))
    found.push(at);
  return found;
}

/**
 * Applies span edits in order. `old_text` must occur exactly once in the body
 * as the earlier edits left it; `new_text: ""` removes it, and a whole line
 * removed takes its line break with it. Without `old_text`, `new_text` is
 * appended as a new line. Any edit that cannot apply refuses the whole list.
 */
export function applyCorePatch(
  body: string,
  patch: readonly CorePatch[],
): string {
  let text = body;
  patch.forEach((edit, index) => {
    const label = `patch[${index}]`;
    if (edit.old_text === undefined || edit.old_text === "") {
      if (edit.new_text.trim() === "")
        throw new CoreMemoryError(
          `${label} has neither old_text nor new_text; send the line to add as new_text.`,
        );
      const trimmed = text.replace(/\s+$/, "");
      text = trimmed ? `${trimmed}\n${edit.new_text}` : edit.new_text;
      return;
    }
    const found = occurrences(text, edit.old_text);
    if (found.length === 0)
      throw new CoreMemoryError(
        `${label}.old_text does not occur in the core memory${index > 0 ? " as the earlier edits left it" : ""}. Read it again with get_brief or fetch and copy the text exactly.`,
      );
    if (found.length > 1)
      throw new CoreMemoryError(
        `${label}.old_text occurs ${found.length} times in the core memory; include more of the surrounding text so it occurs once.`,
      );
    const start = found[0];
    let end = start + edit.old_text.length;
    let from = start;
    if (edit.new_text === "") {
      const lineStart = start === 0 || text[start - 1] === "\n";
      const lineEnd = end === text.length || text[end] === "\n";
      if (lineStart && lineEnd) {
        if (end < text.length) end += 1;
        else if (from > 0) from -= 1;
      }
    }
    text = text.slice(0, from) + edit.new_text + text.slice(end);
  });
  text = text.trim();
  if (text === "")
    throw new CoreMemoryError(
      "The patch would leave the core memory empty. A person can archive it in the console.",
    );
  return text;
}

/** A body version and when it began, newest first, for line ages. */
export type CoreVersion = { body: string; since: number };

function snippet(line: string): string {
  const flat = line.replace(/\s+/g, " ").trim();
  return flat.length <= 60 ? flat : `${flat.slice(0, 59).trimEnd()}…`;
}

function day(seconds: number): string {
  return new Date(seconds * 1000).toISOString().slice(0, 10);
}

/**
 * The refusal for a body over the cap: the lengths, the longest lines and
 * the lines unchanged longest, so the writer knows what to move out.
 * `versions` is the stored body and its earlier revisions, newest first.
 */
export function overCapMessage(
  body: string,
  project: string | null,
  versions: readonly CoreVersion[],
): string {
  const cap = coreCap(project);
  const lines = [...new Set(body.split("\n").filter((line) => line.trim()))];
  const longest = [...lines]
    .sort((a, b) => b.length - a.length)
    .slice(0, NAMED_LINES)
    .map((line) => `"${snippet(line)}" (${line.length})`);
  // A line's age is the start of the oldest version in the unbroken run of
  // versions, back from the stored one, that contains it.
  const aged = lines.flatMap((line) => {
    let since: number | null = null;
    for (const version of versions) {
      if (!version.body.split("\n").includes(line)) break;
      since = version.since;
    }
    return since === null ? [] : [{ line, since }];
  });
  const oldest = aged
    .sort((a, b) => a.since - b.since)
    .slice(0, NAMED_LINES)
    .map(({ line, since }) => `"${snippet(line)}" (since ${day(since)})`);
  return [
    `${coreName(project)} would be ${body.length.toLocaleString("en-US")} characters; the cap is ${cap.toLocaleString("en-US")}. Nothing was saved.`,
    "Move lines out into their own memories, or shorten them, then try again.",
    `Longest lines: ${longest.join("; ")}.`,
    ...(oldest.length
      ? [`Lines unchanged longest: ${oldest.join("; ")}.`]
      : []),
  ].join(" ");
}

/** Body versions of one memory, newest first, each with when it began. */
export async function coreVersions(
  db: D1Database,
  userId: string,
  memoryId: string,
): Promise<CoreVersion[]> {
  const { results } = await db
    .prepare(
      `SELECT body, created_at, 1000000000 AS revision, 'current' AS kind
         FROM memories WHERE memory_id = ?1 AND user_id = ?2
       UNION ALL
       SELECT r.body, r.created_at, r.revision, 'revision'
         FROM memory_revisions r JOIN memories m USING(memory_id)
        WHERE r.memory_id = ?1 AND m.user_id = ?2
        ORDER BY revision DESC LIMIT 51`,
    )
    .bind(memoryId, userId)
    .all<{
      body: string;
      created_at: number;
      revision: number;
      kind: string;
    }>();
  // A revision row snapshots the body as it stood before the edit made at
  // its created_at, so the body it holds began at the previous edit, or at
  // the memory's creation for revision 1; the live body began at the newest
  // edit.
  const current = results.find((row) => row.kind === "current");
  const revisions = results.filter((row) => row.kind === "revision");
  if (!current) return [];
  const created = current.created_at;
  return [
    { body: current.body, since: revisions[0]?.created_at ?? created },
    ...revisions.map((row, index) => ({
      body: row.body,
      since: revisions[index + 1]?.created_at ?? created,
    })),
  ];
}

/**
 * The checks every core write makes before its batch: the cap, and that no
 * other live core holds the project. The unique index
 * `memories_one_live_core` still decides a race; `coreUniqueError` names it.
 */
export async function checkCoreWrite(
  db: D1Database,
  userId: string,
  write: { memoryId: string | null; body: string; project: string | null },
): Promise<void> {
  const other = await db
    .prepare(
      `SELECT memory_id FROM memories
        WHERE user_id = ? AND memory_type = 'core' AND deleted_at IS NULL
          AND lower(coalesce(project, '')) = lower(coalesce(?, ''))
          AND memory_id IS NOT ?
        LIMIT 1`,
    )
    .bind(userId, write.project, write.memoryId)
    .first<{ memory_id: string }>();
  if (other) throw duplicateCore(write.project, other.memory_id);
  if (write.body.length > coreCap(write.project))
    throw new CoreMemoryError(
      overCapMessage(
        write.body,
        write.project,
        write.memoryId ? await coreVersions(db, userId, write.memoryId) : [],
      ),
    );
}

function duplicateCore(project: string | null, id: string | null) {
  const holder = id ? `, memory:${id}` : "";
  return new CoreMemoryError(
    project === null
      ? `You already have a global core memory${holder}. Change it with edit_memory and patch.`
      : `Project "${project}" already has a core memory${holder}. Change it with edit_memory and patch.`,
  );
}

/** The refusal for a write the unique index stopped, or null for another error. */
export function coreUniqueError(
  error: unknown,
  project: string | null,
): CoreMemoryError | null {
  return error instanceof Error &&
    error.message.includes("UNIQUE constraint failed") &&
    error.message.includes("memories")
    ? duplicateCore(project, null)
    : null;
}

export type CoreMemory = {
  id: string;
  title: string;
  text: string;
  project: string | null;
  chars: number;
  cap: number;
  updated_at: number;
  saved_by: string;
};

/**
 * The cores `get_brief` hands a session: the asked-for project's, compared
 * ignoring case, and the global one. One indexed read of at most two rows.
 */
export async function readCores(
  db: D1Database,
  userId: string,
  project: string | null,
): Promise<{ project: CoreMemory | null; global: CoreMemory | null }> {
  const { results } = await db
    .prepare(
      `SELECT memory_id, title, body, project, updated_at,
              COALESCE((SELECT r.created_by FROM memory_revisions r
                         WHERE r.memory_id = m.memory_id
                         ORDER BY r.revision DESC LIMIT 1), source_agent) AS editor,
              CASE WHEN EXISTS (SELECT 1 FROM memory_revisions r
                                 WHERE r.memory_id = m.memory_id)
                   THEN NULL ELSE source_session_name END AS session_name
         FROM memories m
        WHERE user_id = ?1 AND memory_type = 'core' AND deleted_at IS NULL
          AND (project IS NULL OR (?2 IS NOT NULL AND lower(project) = lower(?2)))
        LIMIT 2`,
    )
    .bind(userId, project)
    .all<{
      memory_id: string;
      title: string | null;
      body: string;
      project: string | null;
      updated_at: number;
      editor: string;
      session_name: string | null;
    }>();
  // The last writer: the newest revision's editor, else the creator. A
  // revision records no session name, so an edited core shows the client.
  const core = (row: (typeof results)[number] | undefined) =>
    row === undefined
      ? null
      : {
          id: `memory:${row.memory_id}`,
          title: row.title ?? "",
          text: row.body,
          project: row.project,
          chars: row.body.length,
          cap: coreCap(row.project),
          updated_at: row.updated_at,
          saved_by: byline(row.editor, row.session_name),
        };
  return {
    project: core(results.find((row) => row.project !== null)),
    global: core(results.find((row) => row.project === null)),
  };
}
