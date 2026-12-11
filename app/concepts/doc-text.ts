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

type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkTodoMentions)
  .use(remarkRehype, { allowDangerousHtml: true });

/**
 * The text the console's reader shows for `markdown`, as `indexText` reads
 * it from the page: text nodes in order, a line break between blocks. Raw
 * HTML counts as its literal text, because the reader prints it rather than
 * rendering it. A `todo:` mention is drawn as a card, so it is skipped, as
 * `data-quote-skip` skips it in the browser.
 */
export function docText(markdown: string): string {
  const tree = processor.runSync(processor.parse(markdown)) as HastNode;
  let text = "";
  let block: HastNode | null = null;
  const walk = (node: HastNode, owner: HastNode): void => {
    if (node.type === "text" || node.type === "raw") {
      if (!node.value) return;
      if (block !== null && owner !== block && !/\s$/.test(text)) text += "\n";
      block = owner;
      text += node.value;
      return;
    }
    if (node.type === "element" && node.properties?.dataMention !== undefined)
      return;
    const next =
      node.type === "element" && BLOCK.test((node.tagName ?? "").toUpperCase())
        ? node
        : owner;
    for (const child of node.children ?? []) walk(child, next);
  };
  walk(tree, tree);
  return text;
}

/** At most this many occurrences of a quote are weighed. */
const MAX_OCCURRENCES = 1000;

/** Context a surviving occurrence must share for a thread to stay on it. */
export const MIN_SHARED_CONTEXT = 16;

type Occurrence = { at: number; before: number; after: number };

type Located =
  | { found: true; start: number; end: number }
  | { found: false; occurrences: number };

/**
 * Every occurrence of the quote in `text`, whitespace collapsed, scored by
 * how much of the stored prefix (from its end) and suffix (from its start)
 * its surroundings share. A prefix stored empty because the quote opened
 * the text counts as wholly shared at the start of the text; a suffix the
 * same at the end.
 */
function occurrences(
  flat: string,
  needle: string,
  prefix: string,
  suffix: string,
): Occurrence[] {
  const found: Occurrence[] = [];
  for (
    let at = flat.indexOf(needle);
    at >= 0 && found.length < MAX_OCCURRENCES;
    at = flat.indexOf(needle, at + 1)
  ) {
    const end = at + needle.length;
    found.push({
      at,
      before: sharedTail(
        flat.slice(Math.max(0, at - prefix.length), at),
        prefix,
      ),
      after: sharedHead(flat.slice(end, end + suffix.length), suffix),
    });
  }
  return found;
}

function locate(
  text: string,
  { quote, prefix, suffix }: Quote,
  needsContext: boolean,
): Located {
  const needle = squash(quote).trim();
  if (!needle) return { found: false, occurrences: 0 };
  const { flat, from } = normalise(text);
  const before = squash(prefix);
  const after = squash(suffix);
  const found = occurrences(flat, needle, before, after);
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
  const atStart = flat.slice(0, o.at).trim() === "";
  const atEnd = flat.slice(o.at + needle.length).trim() === "";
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
      return {
        ok: true,
        quote: text.slice(from, to),
        prefix: squash(text.slice(Math.max(0, from - CONTEXT * 2), from)).slice(
          -CONTEXT,
        ),
        suffix: squash(text.slice(to, to + CONTEXT * 2)).slice(0, CONTEXT),
      };
    }
    ambiguous = Math.max(ambiguous, located.occurrences);
  }
  return ambiguous > 1
    ? { ok: false, reason: "ambiguous", occurrences: ambiguous }
    : { ok: false, reason: "missing" };
}
