/**
 * Text-quote anchoring over a DOM subtree, the W3C Web Annotation
 * TextQuoteSelector: a passage is its exact text plus a little of the text
 * before and after it. The reader turns a selection into one and paints the
 * saved ones back; the extension anchors the same shape on the live page.
 * Comparison collapses whitespace, so a re-render that reflows lines, or a
 * selection that crosses paragraphs, still matches. ADR-0015, 2026-12-03.
 */

export const BLOCK =
  /^(P|LI|H[1-6]|BLOCKQUOTE|PRE|TD|TH|DT|DD|FIGCAPTION|DIV|SECTION|ARTICLE|TR|UL|OL|TABLE|HR|BR)$/;

/** How much context is kept either side; matches HIGHLIGHT_CONTEXT_MAX. */
export const CONTEXT = 64;

/*
 * The DOM this needs, by shape: the Worker's TypeScript has no lib.dom, and
 * adding it would give every server module `document`. The browser's own
 * objects satisfy these; the component casts at the boundary.
 */
export interface QuoteNode {
  nodeType: number;
  parentNode: QuoteNode | null;
  childNodes: ArrayLike<QuoteNode>;
  ownerDocument: QuoteDocument | null;
  contains(other: QuoteNode | null): boolean;
  compareDocumentPosition(other: QuoteNode): number;
}
interface QuoteElement extends QuoteNode {
  tagName: string;
  closest(selector: string): QuoteElement | null;
}
interface QuoteText extends QuoteNode {
  data: string;
  parentElement: QuoteElement | null;
}
export interface QuoteRange {
  startContainer: QuoteNode;
  startOffset: number;
  endContainer: QuoteNode;
  endOffset: number;
  setStart(node: QuoteNode, offset: number): void;
  setEnd(node: QuoteNode, offset: number): void;
  getBoundingClientRect(): { top: number; bottom: number; left: number };
}
export interface QuoteDocument {
  createTreeWalker(
    root: QuoteNode,
    whatToShow: number,
    filter: { acceptNode(node: QuoteNode): number },
  ): { nextNode(): QuoteNode | null };
  createRange(): QuoteRange;
}

type Segment = { node: QuoteText; start: number; end: number };

export type TextIndex = {
  /** The subtree's text, with a line break between blocks. */
  text: string;
  segments: Segment[];
};

export type Quote = { quote: string; prefix: string; suffix: string };

function blockOf(node: QuoteNode, root: QuoteNode): QuoteNode {
  let at = node.parentNode;
  while (at && at !== root) {
    if (at.nodeType === 1 && BLOCK.test((at as QuoteElement).tagName))
      return at;
    at = at.parentNode;
  }
  return root;
}

/** The subtree's text nodes in order, skipping `[data-quote-skip]`. */
export function indexText(root: QuoteNode): TextIndex {
  const doc = root.ownerDocument;
  if (!doc) return { text: "", segments: [] };
  const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */, {
    acceptNode: (node) =>
      ((node as QuoteText).parentElement?.closest("[data-quote-skip]") ?? null)
        ? 2 /* FILTER_REJECT */
        : 1 /* FILTER_ACCEPT */,
  });
  const segments: Segment[] = [];
  let text = "";
  let block: QuoteNode | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const data = (node as QuoteText).data;
    if (!data) continue;
    const owner = blockOf(node, root);
    if (block !== null && owner !== block && !/\s$/.test(text)) text += "\n";
    block = owner;
    segments.push({
      node: node as QuoteText,
      start: text.length,
      end: text.length + data.length,
    });
    text += data;
  }
  return { text, segments };
}

export const squash = (value: string) => value.replace(/\s+/g, " ");

/** The text with whitespace runs as one space, and where each char came from. */
export function normalise(text: string): { flat: string; from: number[] } {
  let flat = "";
  const from: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const space = /\s/.test(text[i]);
    if (space && flat.endsWith(" ")) continue;
    flat += space ? " " : text[i];
    from.push(i);
  }
  return { flat, from };
}

export function sharedTail(a: string, b: string): number {
  let n = 0;
  while (
    n < a.length &&
    n < b.length &&
    a[a.length - 1 - n] === b[b.length - 1 - n]
  )
    n++;
  return n;
}

export function sharedHead(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

/**
 * Where the quote sits in the indexed text, as offsets into `index.text`,
 * or null when it is not there. Among several occurrences the one whose
 * surroundings share most with the stored prefix and suffix wins.
 */
export function findQuote(
  index: TextIndex,
  { quote, prefix, suffix }: Quote,
): { start: number; end: number } | null {
  const needle = squash(quote).trim();
  if (!needle) return null;
  const { flat, from } = normalise(index.text);
  const before = squash(prefix);
  const after = squash(suffix);
  let best: { at: number; score: number } | null = null;
  for (
    let at = flat.indexOf(needle), seen = 0;
    at >= 0 && seen < 1000;
    at = flat.indexOf(needle, at + 1), seen++
  ) {
    const score =
      sharedTail(flat.slice(Math.max(0, at - before.length), at), before) +
      sharedHead(flat.slice(at + needle.length), after);
    if (best === null || score > best.score) best = { at, score };
  }
  if (best === null) return null;
  return {
    start: from[best.at],
    end: from[best.at + needle.length - 1] + 1,
  };
}

/** A text offset as a DOM boundary point; a block break maps forward. */
function pointAt(index: TextIndex, offset: number, end: boolean) {
  for (const segment of index.segments) {
    if (end ? offset <= segment.end : offset < segment.end)
      return {
        node: segment.node,
        offset: Math.max(0, offset - segment.start),
      };
  }
  const last = index.segments.at(-1);
  return last ? { node: last.node, offset: last.node.data.length } : null;
}

export function rangeOf(
  index: TextIndex,
  { start, end }: { start: number; end: number },
): QuoteRange | null {
  const from = pointAt(index, start, false);
  const to = pointAt(index, end, true);
  if (!from || !to) return null;
  const range = from.node.ownerDocument?.createRange();
  if (!range) return null;
  range.setStart(from.node, from.offset);
  range.setEnd(to.node, to.offset);
  return range;
}

/** A DOM boundary point as a text offset, or null outside the index. */
function offsetOf(
  index: TextIndex,
  node: QuoteNode,
  offset: number,
): number | null {
  if (node.nodeType === 3) {
    const segment = index.segments.find((s) => s.node === node);
    if (segment) return segment.start + offset;
  }
  // An element boundary: the first indexed text at or after the point.
  const child = node.childNodes[offset] ?? null;
  for (const segment of index.segments) {
    const after = child
      ? child === segment.node ||
        child.contains(segment.node) ||
        (child.compareDocumentPosition(segment.node) & 4) !== 0
      : !node.contains(segment.node) &&
        (node.compareDocumentPosition(segment.node) & 4) !== 0;
    if (after) return segment.start;
  }
  return index.text.length;
}

/**
 * A selection inside the indexed subtree as a quote with its context, or
 * null when it is empty or reaches outside the subtree.
 */
export function quoteOf(
  index: TextIndex,
  root: QuoteNode,
  range: QuoteRange,
): Quote | null {
  if (
    !root.contains(range.startContainer) ||
    !root.contains(range.endContainer)
  )
    return null;
  const start = offsetOf(index, range.startContainer, range.startOffset);
  const end = offsetOf(index, range.endContainer, range.endOffset);
  if (start === null || end === null || end <= start) return null;
  const raw = index.text.slice(start, end);
  const lead = raw.length - raw.trimStart().length;
  const quote = raw.trim();
  if (!quote) return null;
  const from = start + lead;
  const to = from + quote.length;
  return {
    quote,
    prefix: squash(
      index.text.slice(Math.max(0, from - CONTEXT * 2), from),
    ).slice(-CONTEXT),
    suffix: squash(index.text.slice(to, to + CONTEXT * 2)).slice(0, CONTEXT),
  };
}
