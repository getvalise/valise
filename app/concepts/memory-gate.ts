/**
 * The no-op gate on `save_memory`, ADR-0025. Saving nothing is the default;
 * the server refuses three kinds of save that a later agent would not act
 * better for, each with what to do instead. Deterministic and modelless, so
 * a refusal costs no call and gives the same answer twice. Each check is
 * narrow on purpose: a wrongly refused save costs a retry, a wrongly kept one
 * costs only what the gate exists to save.
 */

export type GateDraft = {
  type: string;
  title: string;
  body: string;
  /** Memories this save links to as `supersedes`: a correction, not a restatement. */
  supersedes?: readonly string[];
};

/** A live memory that may already hold the claim. */
export type GateCandidate = { id: string; title: string; body?: string };

export type GateRefusal = {
  kind: "status" | "restatement" | "generic";
  message: string;
};

/** Types a status snapshot is saved under. Compared lowercased. */
const STATUS_TYPES = new Set([
  "status",
  "progress",
  "update",
  "handoff",
  "wip",
  "todo",
  "task",
  "session",
]);

/**
 * Title phrasing that says where work stands rather than what is true. Read
 * from 150 recent production titles on 2026-11-29: the snapshots among them
 * were dated states ("as of 2026-11-21 …"), uncommitted or unmerged work, and
 * where work lives or stands.
 */
const STATUS_TITLE: readonly RegExp[] = [
  /\bas of (today|tonight|now|this (session|morning|afternoon|evening|week))\b/i,
  /\bas of \d{4}-\d{2}-\d{2}\b/i,
  /\b(work[- ]in[- ]progress|wip)\b/i,
  /\bin progress\b/i,
  /\b(progress|status) (update|report|so far)\b/i,
  /\bwhere .{1,80}\b(stands|left off)\b/i,
  /\bnext steps?\b/i,
  /\b(hand-?off|session (summary|recap|digest|notes|log))\b/i,
  /\b(done|completed|finished) so far\b/i,
  /\b(uncommitted|unmerged|not yet (merged|pushed|deployed|committed))\b/i,
  /\b(pr|pull request) #?\d+ (is|was) (now )?(open|merged|ready|in review|pending|approved|closed)\b/i,
  /\bawaiting (review|merge|approval)\b/i,
];

/**
 * A title shaped as advice: an imperative or a should. Generic advice is
 * advice first; a terse claim with no names in it is not advice at all.
 */
const ADVICE_TITLE =
  /^(always|never|make sure|be sure|remember to|don'?t|do not|avoid|prefer|use|keep|try to|consider|you should|agents? should|it is (important|best|good) to|it'?s (important|best|good) to)\b/i;

/**
 * Identical bodies this short are coincidence, such as two one-word notes;
 * the title check still catches the restated claim.
 */
const MIN_BODY_MATCH = 80;

/** Kinds a person states for themselves; advice there is the point. */
const ADVICE_TYPES = new Set(["preference", "decision", "core"]);

/**
 * Something only this situation has: a number, code, a path or URL, an id,
 * a dotted or camelCase identifier, an acronym, or a name in mid-sentence.
 * Generic advice has none of them.
 */
const ANCHOR: readonly RegExp[] = [
  /\d/,
  /[`/\\@#_]/,
  /\w:\w/,
  /\w\.\w/,
  /[a-z][A-Z]/,
  /\b[A-Z]{2,}\b/,
];

export function checkMemoryDraft(
  draft: GateDraft,
  candidates: readonly GateCandidate[],
): GateRefusal | null {
  const type = draft.type.trim().toLowerCase();
  if (type === "core") return null;
  return (
    statusRefusal(type, draft.title) ??
    restatementRefusal(draft, candidates) ??
    genericRefusal(type, draft.title, draft.body)
  );
}

function statusRefusal(type: string, title: string): GateRefusal | null {
  if (!STATUS_TYPES.has(type) && !STATUS_TITLE.some((re) => re.test(title)))
    return null;
  return {
    kind: "status",
    message:
      "Not saved: this reads as a status snapshot, where work stands at one moment. Status belongs in a to-do: update_todo on the one you hold, or create_todo. If a lasting fact is inside it, save that fact alone, worded so it stays true without a date.",
  };
}

function restatementRefusal(
  draft: GateDraft,
  candidates: readonly GateCandidate[],
): GateRefusal | null {
  const title = normalize(draft.title);
  const body = normalize(draft.body);
  const words = new Set(title.split(" "));
  const same = candidates.find((candidate) => {
    if (draft.supersedes?.includes(candidate.id)) return false;
    if (
      body.length >= MIN_BODY_MATCH &&
      candidate.body !== undefined &&
      normalize(candidate.body) === body
    )
      return true;
    const other = normalize(candidate.title);
    return other === title || (words.size >= 5 && jaccard(words, other) >= 0.9);
  });
  if (!same) return null;
  return {
    kind: "restatement",
    message: `Not saved: ${same.id} already says this ("${same.title.slice(0, 120)}"). To add to it, call edit_memory on ${same.id}. If this corrects it, save again with relates: [{id: "${same.id}", kind: "supersedes"}], which takes the older one out of search.`,
  };
}

function genericRefusal(
  type: string,
  title: string,
  body: string,
): GateRefusal | null {
  if (ADVICE_TYPES.has(type) || !ADVICE_TITLE.test(title.trim())) return null;
  const text = `${title}\n${body}`;
  if (ANCHOR.some((re) => re.test(text)) || namesSomething(text)) return null;
  return {
    kind: "generic",
    message:
      "Not saved: this is general advice any agent already follows; it names no project, file, tool, command, number or case. Save it only with the specific case that taught it: what happened, where, and what to do differently there.",
  };
}

/** A capitalized word past the first of its sentence or line: a name. */
function namesSomething(text: string): boolean {
  for (const sentence of text.split(/[.!?:;]\s+|\n+/)) {
    const words = sentence
      .replace(/^[\s>*+\-#\d.)]+/, "")
      .split(/\s+/)
      .filter(Boolean);
    if (words.slice(1).some((word) => /^[("'“]?[A-Z][a-z]/.test(word)))
      return true;
  }
  return false;
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function jaccard(words: ReadonlySet<string>, other: string): number {
  const theirs = new Set(other.split(" "));
  let shared = 0;
  for (const word of words) if (theirs.has(word)) shared++;
  return shared / (words.size + theirs.size - shared);
}
