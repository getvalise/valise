import { decodeEntities } from "~/concepts/html-entities";

/**
 * A page's text as Markdown and as plain text, built from the events an
 * HTMLRewriter gives in document order. A Worker has no DOM, so nothing here
 * assumes the page closes its elements: a block ends where the next begins,
 * and an inline mark still open when its block ends is closed there.
 * ADR-0015, amendment of 2026-12-27 (images).
 */

export type PageEvent =
  | { at: "text"; text: string }
  | { at: "block" }
  | { at: "break" }
  | { at: "rule" }
  | { at: "heading"; level: number }
  | { at: "cell" }
  | { at: "item" }
  | { at: "list"; ordered: boolean }
  | { at: "list-end" }
  | { at: "quote" }
  | { at: "quote-end" }
  | { at: "pre" }
  | { at: "pre-end" }
  | { at: "open"; mark: Mark; href?: string }
  | { at: "close"; mark: Mark }
  | { at: "image"; url: string; alt: string };

export type Mark = "strong" | "em" | "code" | "link";

type Frame = { mark: Mark | null; href?: string; md: string; image: boolean };

/** A character that would start markup in the middle of a line. */
const escapeInline = (text: string): string =>
  text
    .replace(/[\\`*[\]]/g, "\\$&")
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "\\_")
    .replace(/~~/g, "\\~~")
    .replace(/<(?=[a-z/!?])/gi, "\\<")
    .replace(/&(?=(?:amp|lt|gt|quot|apos|nbsp|#\w+);)/gi, "\\&");

/** A line start that would turn a sentence into a heading, list or quote. */
export const escapeLineStarts = (text: string): string =>
  text
    .replace(/^([#>+-]|\*(?!\*))/gm, "\\$1")
    .replace(/^(\d+)([.)])(?=\s|$)/gm, "$1\\$2");

/** A URL inside `(…)`: no space or bracket that would end it early. */
export const markdownUrl = (url: string): string =>
  url.replace(
    /[\s()<>]/g,
    (character) =>
      `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
  );

export function renderPage(
  events: readonly PageEvent[],
  { title }: { title?: string | null } = {},
): { markdown: string; text: string } {
  const markdown: string[] = [];
  const text: string[] = [];
  const lists: { ordered: boolean; count: number }[] = [];
  let quotes = 0;
  let pre = 0;
  let heading = 0;
  let marker = "";
  /** Whether the last block was a list item, so the next one sits under it. */
  let inItems = false;
  let plain = "";
  let frames: Frame[] = [{ mark: null, md: "", image: false }];

  const top = () => frames[frames.length - 1];
  const close = () => {
    const frame = frames.pop() as Frame;
    const inner = frame.md.trim();
    const lead = /^\s/.test(frame.md) ? " " : "";
    const trail = inner && /\s$/.test(frame.md) ? " " : "";
    const fence =
      frame.mark === "strong" ? "**" : frame.mark === "em" ? "*" : "`";
    const marked = !inner
      ? ""
      : frame.mark === "link"
        ? // An image that links somewhere is shown as the image.
          frame.image || !frame.href
          ? inner
          : `[${inner}](${markdownUrl(frame.href)})`
        : frame.image
          ? inner
          : `${fence}${inner}${fence}`;
    top().md += `${lead}${marked}${trail}`;
    top().image ||= frame.image;
  };
  const flush = () => {
    // Marks still open carry on into the next block.
    const open = frames.slice(1);
    while (frames.length > 1) close();
    const body = pre
      ? frames[0].md.replace(/^\n+|\s+$/g, "")
      : frames[0].md.trim().replace(/ *\n */g, "\n");
    const words = pre
      ? plain.replace(/^\n+|\s+$/g, "")
      : plain.trim().replace(/ *\n */g, "\n");
    frames = [
      { mark: null, md: "", image: false },
      ...open.map(({ mark, href }) => ({ mark, href, md: "", image: false })),
    ];
    plain = "";
    if (!body) return;
    const level = heading;
    heading = 0;
    // The reader shows the title above the text.
    if (level === 1 && title && squash(words) === squash(title)) return;
    if (words) text.push(words);
    const block = pre
      ? fenced(body)
      : level
        ? `${"#".repeat(level)} ${body.replace(/\\?\n/g, " ")}`
        : escapeLineStarts(body);
    const depth = Math.max(0, lists.length - 1);
    const indent = lists.length ? "    ".repeat(depth) : "";
    const lines = block.split("\n");
    const placed = marker
      ? [
          `${indent}${marker}${lines[0]}`,
          ...lines.slice(1).map((line) => `${indent}    ${line}`),
        ]
      : lines.map((line) => (lists.length ? `${indent}    ${line}` : line));
    const item = marker !== "";
    marker = "";
    const written = placed
      .map((line) => `${"> ".repeat(quotes)}${line}`)
      .join("\n");
    if (item && inItems) markdown.push(`${markdown.pop()}\n${written}`);
    else markdown.push(written);
    inItems = item;
  };

  for (const event of events) {
    switch (event.at) {
      case "text": {
        if (pre) {
          top().md += event.text;
          plain += event.text;
          break;
        }
        const run = event.text.replace(/\s+/g, " ");
        const joined = /(^|\s)$/.test(plain) ? run.replace(/^ /, "") : run;
        const inCode = frames.some((frame) => frame.mark === "code");
        plain += joined;
        top().md += inCode ? joined.replaceAll("`", "'") : escapeInline(joined);
        break;
      }
      case "break":
        if (pre) top().md += "\n";
        else if (frames.some((frame) => frame.md.trim())) top().md += "\\\n";
        plain += "\n";
        break;
      case "block":
        if (!pre) flush();
        break;
      case "heading":
        if (pre) break;
        flush();
        heading = event.level;
        break;
      case "cell":
        if (!pre && plain.trim()) {
          top().md += " | ";
          plain += " | ";
        }
        break;
      case "rule":
        if (pre) break;
        flush();
        markdown.push("---");
        inItems = false;
        break;
      case "list":
        if (pre) break;
        flush();
        lists.push({ ordered: event.ordered, count: 0 });
        break;
      case "list-end":
        if (pre) break;
        flush();
        marker = "";
        lists.pop();
        break;
      case "item": {
        if (pre) break;
        flush();
        const list = lists.at(-1);
        if (!list) break;
        list.count += 1;
        marker = list.ordered ? `${`${list.count}.`.padEnd(3)} ` : "-   ";
        break;
      }
      case "quote":
      case "quote-end":
        if (pre) break;
        flush();
        quotes = Math.max(0, quotes + (event.at === "quote" ? 1 : -1));
        break;
      case "pre":
        if (!pre) flush();
        pre += 1;
        break;
      case "pre-end":
        if (pre === 1) flush();
        pre = Math.max(0, pre - 1);
        break;
      case "open":
        if (!pre)
          frames.push({
            mark: event.mark,
            href: event.href,
            md: "",
            image: false,
          });
        break;
      case "close":
        if (!pre && frames.length > 1 && top().mark === event.mark) close();
        break;
      case "image":
        if (pre) break;
        top().md += `![${escapeInline(event.alt)}](${markdownUrl(event.url)})`;
        top().image = true;
        break;
    }
  }
  flush();
  return { markdown: markdown.join("\n\n"), text: text.join("\n\n") };
}

function fenced(body: string): string {
  const longest = Math.max(
    2,
    ...[...body.matchAll(/`+/g)].map((run) => run[0].length),
  );
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${body}\n${fence}`;
}

const squash = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

/** An image element's address and words, or null for one not worth showing. */
export function imageOf(
  element: { getAttribute(name: string): string | null },
  base: string | null,
): { url: string; alt: string } | { alt: string } | null {
  const read = (name: string) =>
    decodeEntities(element.getAttribute(name) ?? "").trim();
  const alt = read("alt").replace(/\s+/g, " ").slice(0, 1000);
  const size = [read("width"), read("height")].map((value) =>
    /^\d+(px)?$/.test(value) ? Number.parseInt(value, 10) : null,
  );
  // Trackers, spacers and inline icons: their words at most.
  if (size.some((pixels) => pixels !== null && pixels <= 2)) return null;
  if (size.every((pixels) => pixels !== null && pixels <= 32)) return { alt };
  // A lazy image's `src` is a placeholder; the picture is beside it.
  const candidates = [
    read("data-src"),
    read("data-original"),
    read("data-lazy-src"),
    read("src"),
    largestOf(read("srcset") || read("data-srcset")),
  ];
  for (const candidate of candidates) {
    const url = pageUrl(candidate, base);
    if (url) return { url, alt };
  }
  return { alt };
}

/** The widest or densest entry of a `srcset`. */
function largestOf(srcset: string): string {
  let best = "";
  let most = -1;
  for (const entry of srcset.split(/,\s+/)) {
    const [url, size = "1x"] = entry.trim().split(/\s+/);
    const value = Number.parseFloat(size);
    if (url && value > most) {
      best = url;
      most = value;
    }
  }
  return best;
}

/** An absolute http(s) URL, or null: no data, script or in-page address. */
export function pageUrl(value: string, base: string | null): string | null {
  if (!value || value.startsWith("#")) return null;
  try {
    const url = new URL(value, base ?? undefined);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password)
      return null;
    return url.href.length <= 2048 ? url.href : null;
  } catch {
    return null;
  }
}

/** Every image in Markdown: its words and its address. */
export const IMAGE_MARKDOWN =
  /!\[((?:\\.|[^\]\\])*)\]\(<?([^)\s>]+)>?(?:\s[^)]*)?\)/g;

/** What Valise holds for one of an article's images, or why it does not. */
export type ArticleImage =
  | { url: string; objectId: string; size: number }
  | { url: string; refused: string };
