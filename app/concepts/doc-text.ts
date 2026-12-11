/**
 * A doc's text as it reads, and where a quoted passage sits in it. Comments
 * anchor to quotes of this text, not of the markdown: a quote copied from
 * the source misses the rendered text in 17 to 60 percent of cases, and a
 * quote selected in the reader matches it exactly. ADR-0029, "Anchoring".
 */
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { remarkTodoMentions } from "~/concepts/markdown-mentions";
import {
  BLOCK,
  CONTEXT,
  normalise,
  type Quote,
  sharedHead,
  sharedTail,
  squash,
} from "~/features/library/text-quote";

export type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

const TABLE_PARTS = new Set(["table", "thead", "tbody", "tfoot", "tr"]);

/** A text or raw node, where its text starts, and its ancestors, root first. */
export type HastSegment = { node: HastNode; start: number; path: HastNode[] };

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkTodoMentions)
  .use(remarkRehype, { allowDangerousHtml: true });

/**
 * A rendered tree's text as `indexText` reads it from the page: text nodes
 * in order, a line break between blocks. Raw HTML counts as its literal
 * text, because react-markdown prints it rather than rendering it. A `todo:`
 * mention is drawn as a card, so it is skipped, as `data-quote-skip` skips
 * it in the browser. `docText` and the reader's markers both read it, so
 * there is one rule for where text is.
 */
export function hastText(tree: HastNode): {
  text: string;
  segments: HastSegment[];
} {
  let text = "";
  const segments: HastSegment[] = [];
  let block: HastNode | null = null;
  const walk = (node: HastNode, owner: HastNode, path: HastNode[]): void => {
    if (node.type === "text" || node.type === "raw") {
      if (!node.value) return;
      // React renders no whitespace text inside a table's own elements, as
      // hast-util-to-jsx-runtime drops it, so neither does the page.
      const parent = path.at(-1);
      if (
        parent?.type === "element" &&
        TABLE_PARTS.has(parent.tagName ?? "") &&
        !node.value.trim()
      )
        return;
      if (block !== null && owner !== block && !/\s$/.test(text)) text += "\n";
      block = owner;
      segments.push({ node, start: text.length, path });
      text += node.value;
      return;
    }
    if (node.type === "element" && node.properties?.dataMention !== undefined)
      return;
    if (node.type === "element" && node.properties?.dataQuoteSkip !== undefined)
      return;
    const next =
      node.type === "element" && BLOCK.test((node.tagName ?? "").toUpperCase())
        ? node
        : owner;
    const inside = [...path, node];
    for (const child of node.children ?? []) walk(child, next, inside);
  };
  walk(tree, tree, []);
  return { text, segments };
}

/** The text the console's reader shows for `markdown`. */
export function docText(markdown: string): string {
  return hastText(processor.runSync(processor.parse(markdown)) as HastNode)
    .text;
}

/** Context a surviving occurrence must share for a thread to stay on it. */
export const MIN_SHARED_CONTEXT = 16;

type Occurrence = { at: number; before: number; after: number };

type Located =
  | { found: true; start: number; end: number }
  | { found: false; occurrences: number };

/**
 * Every occurrence of the quote in `text`, whitespace collapsed, scored by
 * how much of the prefix (from its end) and suffix (from its start) its
 * surroundings share. The space between the quote and its context is not
 * compared, so "We use" and "We use " both identify "We use the cache".
 * With `edges`, a prefix stored empty because the quote opened the text
 * scores one where the occurrence still opens it, and a suffix the same at
 * the end, so a copy of the opening words pasted later does not tie.
 */
function occurrences(
  flat: string,
  needle: string,
  prefix: string,
  suffix: string,
  edges: boolean,
): Occurrence[] {
  const found: Occurrence[] = [];
  for (
    let at = flat.indexOf(needle);
    at >= 0;
    at = flat.indexOf(needle, at + 1)
  ) {
    const end = at + needle.length;
    const head = flat[at - 1] === " " ? at - 1 : at;
    const tail = flat[end] === " " ? end + 1 : end;
    // Whitespace is collapsed: at most one space sits before or after.
    const opens = head === 0;
    const closes = tail >= flat.length;
    found.push({
      at,
      before:
        prefix === ""
          ? Number(edges && opens)
          : sharedTail(
              flat.slice(Math.max(0, head - prefix.length), head),
              prefix,
            ),
      after:
        suffix === ""
          ? Number(edges && closes)
          : sharedHead(flat.slice(tail, tail + suffix.length), suffix),
    });
  }
  return found;
}

/**
 * `normalise` of the last text asked about. A page places every thread of a
 * doc against one text, and normalising 100,000 characters for each of 200
 * threads cost 4.8 seconds.
 */
let last: { text: string; flat: string; from: number[] } | null = null;
function normalised(text: string): { flat: string; from: number[] } {
  if (last?.text !== text) last = { text, ...normalise(text) };
  return last;
}

function locate(
  text: string,
  { quote, prefix, suffix }: Quote,
  needsContext: boolean,
): Located {
  const needle = squash(quote).trim();
  if (!needle) return { found: false, occurrences: 0 };
  const { flat, from } = normalised(text);
  const before = squash(prefix).trimEnd();
  const after = squash(suffix).trimStart();
  const found = occurrences(flat, needle, before, after, needsContext);
  if (!found.length) return { found: false, occurrences: 0 };
  const score = (o: Occurrence) => o.before + o.after;
  const best = found.reduce((a, b) => (score(b) > score(a) ? b : a));
  const rivals = found.filter((o) => o !== best && score(o) >= score(best));
  if (rivals.length) return { found: false, occurrences: found.length };
  if (needsContext && !holds(best, before, after, flat, needle))
    return { found: false, occurrences: found.length };
  return {
    found: true,
    start: from[best.at],
    end: from[best.at + needle.length - 1] + 1,
  };
}

/**
 * Rule 4: the occurrence shares at least 16 characters, or the whole stored
 * context when that is shorter, with the stored prefix or suffix.
 */
function holds(
  o: Occurrence,
  prefix: string,
  suffix: string,
  flat: string,
  needle: string,
): boolean {
  // Whitespace is collapsed, so at most one space sits at either edge.
  const atStart = o.at <= (flat.startsWith(" ") ? 1 : 0);
  const atEnd =
    o.at + needle.length >= flat.length - (flat.endsWith(" ") ? 1 : 0);
  const prefixHolds = prefix.trim()
    ? o.before >= Math.min(MIN_SHARED_CONTEXT, prefix.length)
    : atStart;
  const suffixHolds = suffix.trim()
    ? o.after >= Math.min(MIN_SHARED_CONTEXT, suffix.length)
    : atEnd;
  return prefixHolds || suffixHolds;
}

/**
 * Where a stored thread's quote sits in `text`, as offsets, or null when
 * the thread is detached: the quote is gone, two occurrences tie, or the
 * best one's surroundings are not the ones it was taken from. Unlike
 * `findQuote`, a tie is not settled by order, and a surviving copy of the
 * phrase elsewhere does not inherit the thread. An empty quote is a thread
 * on the whole doc and is never passed here.
 */
export function anchorQuote(
  text: string,
  quote: Quote,
): { start: number; end: number } | null {
  const located = locate(text, quote, true);
  return located.found ? { start: located.start, end: located.end } : null;
}

export type NewAnchor =
  | { ok: true; quote: string; prefix: string; suffix: string }
  | { ok: false; reason: "missing" }
  | { ok: false; reason: "ambiguous"; occurrences: number };

/**
 * A quote a caller sent, matched against the doc's text to open a thread:
 * the quote as sent, then the quote read as inline markdown. It needs one
 * occurrence, or one that the sent prefix or suffix makes the strict best.
 * What is stored is what matched, with 64 characters of context either side
 * taken from the text, so every stored anchor has the same form.
 */
export function newAnchor(text: string, sent: Quote): NewAnchor {
  let ambiguous = 0;
  const tries = [sent.quote, docText(sent.quote)];
  for (const quote of tries) {
    const located = locate(text, { ...sent, quote }, false);
    if (located.found) {
      const from = located.start;
      const to = located.end;
      const stored = {
        quote: text.slice(from, to),
        prefix: squash(text.slice(Math.max(0, from - CONTEXT * 2), from)).slice(
          -CONTEXT,
        ),
        suffix: squash(text.slice(to, to + CONTEXT * 2)).slice(0, CONTEXT),
      };
      // Sent context longer than what is stored can single out a passage
      // the stored 64 characters cannot. Such a thread would be detached
      // from its first read, so it is refused as ambiguous instead.
      if (anchorQuote(text, stored)?.start !== from) {
        ambiguous = Math.max(ambiguous, 2);
        continue;
      }
      return { ok: true, ...stored };
    }
    ambiguous = Math.max(ambiguous, located.occurrences);
  }
  return ambiguous > 1
    ? { ok: false, reason: "ambiguous", occurrences: ambiguous }
    : { ok: false, reason: "missing" };
}
