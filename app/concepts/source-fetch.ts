import { decodeEntities } from "~/concepts/html-entities";
import {
  imageOf,
  type Mark,
  type PageEvent,
  pageUrl,
  renderPage,
} from "~/concepts/page-markdown";
import {
  type ArticleInput,
  MAX_ARTICLE_CHARS,
  MIN_ARTICLE_WORDS,
} from "~/concepts/source-articles";

/**
 * Valise's own fetch of a bookmarked page, for sources that arrived without
 * an article: imports, and saves from clients that do not extract. Every
 * such page is one a person saved, so it is read once on their behalf, the
 * way a link preview is, and robots.txt is not asked (owner decision of
 * 2026-11-30; it was asked until then). It reads at most 3 MiB, follows at
 * most three redirects, and keeps nothing from a page that declares itself
 * paywalled. What the Chrome
 * extension captured while the owner was logged in stays the snapshot for
 * paywalled pages; Valise never sends cookies or credentials. ADR-0015,
 * amendment of 2026-10-29 (bookmarks).
 */

/**
 * The fetcher's version: bumped when what it fetches or keeps changes, so the
 * user agent and the extractor name stored on each article move together. The
 * agent names the product and version only, not an install or a repository.
 */
const FETCH_VERSION = 2;
export const FETCH_USER_AGENT = `ValiseBot/${FETCH_VERSION}`;
const MAX_PAGE_BYTES = 3 * 1024 * 1024;
const PAGE_TIMEOUT_MS = 8000;
export const FETCH_EXTRACTOR = `valise-fetch-${FETCH_VERSION}`;
/** Whether Valise's own fetch made an article, whichever version did. */
export const fetchedByValise = (extractor: string): boolean =>
  extractor.startsWith("valise-fetch-");

export type FetchStatus =
  | "fetched"
  | "not_article"
  | "paywalled"
  /** Recorded before 2026-11-30 only, when robots.txt was asked first. */
  | "robots_disallowed"
  | "fetch_failed";

export type FetchedArticle = {
  status: FetchStatus;
  markdown: string;
  text: string;
  wordCount: number;
  pageWordCount: number;
  title: string | null;
  authors: string[];
  published: string | null;
  siteName: string | null;
  canonicalUrl: string | null;
  description: string | null;
  language: string | null;
};

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

/** Only public http(s) pages by host name; never an IP literal or a local name. */
export function fetchableUrl(raw: string | null): URL | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  if (url.port && url.port !== "80" && url.port !== "443") return null;
  const host = url.hostname.toLowerCase();
  if (
    !host.includes(".") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "localhost" ||
    /^[\d.]+$/.test(host) ||
    host.startsWith("[")
  )
    return null;
  return url;
}

export async function fetchArticle(
  raw: string,
  fetcher: Fetcher = fetch,
): Promise<FetchedArticle> {
  const empty = (status: FetchStatus): FetchedArticle => ({
    status,
    markdown: "",
    text: "",
    wordCount: 0,
    pageWordCount: 0,
    title: null,
    authors: [],
    published: null,
    siteName: null,
    canonicalUrl: null,
    description: null,
    language: null,
  });
  const url = fetchableUrl(raw);
  if (!url) return empty("fetch_failed");
  const response = await fetchFollowing(
    url,
    "text/html,application/xhtml+xml",
    fetcher,
  );
  if (!response) return empty("fetch_failed");
  if ([401, 402, 403].includes(response.status)) return empty("paywalled");
  if (!response.ok || !/html/i.test(response.headers.get("content-type") ?? ""))
    return empty("fetch_failed");
  const html = await readCapped(response, MAX_PAGE_BYTES);
  // The last redirect's address, which relative images are relative to.
  const page = await extractPage(html, response.url || url.toString());
  const none = { markdown: "", text: "" };
  if (page.paywalled) return { ...page.article, ...none, status: "paywalled" };
  return page.article.wordCount >= MIN_ARTICLE_WORDS
    ? { ...page.article, status: "fetched" }
    : { ...page.article, ...none, status: "not_article" };
}

/** The article row for text Valise extracted itself, from a fetch or a paste. */
export function articleInput(
  page: Omit<FetchedArticle, "status">,
  extractor: string,
): ArticleInput {
  return {
    detected: true,
    markdown: page.markdown,
    text: page.text,
    truncated: page.text.length >= MAX_ARTICLE_CHARS,
    wordCount: page.wordCount,
    pageWordCount: page.pageWordCount,
    extractor,
    published: page.published,
    siteName: page.siteName,
    canonicalUrl: page.canonicalUrl,
    leadImage: null,
    description: page.description,
    language: page.language,
  };
}

/**
 * GET as ValiseBot, following at most three redirects, each to another
 * public http(s) host name. Null when a hop leaves that or the fetch fails.
 */
export async function fetchFollowing(
  start: URL,
  accept: string,
  fetcher: Fetcher = fetch,
  timeoutMs = PAGE_TIMEOUT_MS,
): Promise<Response | null> {
  let url = start;
  try {
    for (let hop = 0; hop < 4; hop++) {
      const response = await fetcher(url.toString(), {
        redirect: "manual",
        headers: { "user-agent": FETCH_USER_AGENT, accept },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const location = response.headers.get("location");
      if (response.status < 300 || response.status >= 400 || !location)
        return response;
      const next = fetchableUrl(new URL(location, url).toString());
      if (!next) return null;
      url = next;
    }
  } catch {
    return null;
  }
  return null;
}

/** At most `cap` bytes of the body, and whether more followed. */
export async function readBytesCapped(
  response: Response,
  cap: number,
): Promise<{ bytes: Uint8Array; over: boolean }> {
  const reader = response.body?.getReader();
  if (!reader) return { bytes: new Uint8Array(), over: false };
  const chunks: Uint8Array[] = [];
  let size = 0;
  let over = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) {
      over = true;
      break;
    }
    chunks.push(value);
  }
  await reader.cancel().catch(() => {});
  const bytes = new Uint8Array(over ? 0 : size);
  let at = 0;
  if (!over)
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.byteLength;
    }
  return { bytes, over };
}

async function readCapped(response: Response, cap: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < cap) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  await reader.cancel().catch(() => {});
  const bytes = new Uint8Array(Math.min(size, cap));
  let at = 0;
  for (const chunk of chunks) {
    const part = chunk.subarray(0, Math.min(chunk.byteLength, cap - at));
    bytes.set(part, at);
    at += part.byteLength;
    if (at >= cap) break;
  }
  return new TextDecoder().decode(bytes);
}

const SKIP =
  "script, style, noscript, template, svg, nav, header, footer, aside, form, button, iframe, select";
const BLOCK =
  "p, h1, h2, h3, h4, h5, h6, li, ul, ol, blockquote, pre, tr, td, th, div, section, figure, figcaption, table, dl, dt, dd, hr, br";
const MARKS: Record<string, Mark> = {
  strong: "strong",
  b: "strong",
  em: "em",
  i: "em",
  code: "code",
};

/** Which part of the page an event came from; one event may be in all. */
const ARTICLE = 1;
const MAIN = 2;
const BODY = 4;

/**
 * A Readability-style cut in HTMLRewriter, which a Worker has without a DOM:
 * what is inside <article>, else <main>, else <body>, minus navigation,
 * chrome and scripts, as Markdown and as text, with the page's own metadata.
 * `base` is the page's URL, which relative links and images need.
 */
export async function extractPage(
  html: string,
  base: string | null = null,
): Promise<{
  article: Omit<FetchedArticle, "status">;
  paywalled: boolean;
}> {
  const events: { zones: number; event: PageEvent }[] = [];
  let skip = 0;
  let inArticle = 0;
  let inMain = 0;
  let inBody = 0;
  let inTitle = false;
  let title = "";
  let jsonLd = "";
  const meta: Record<string, string> = {};
  let canonical: string | null = null;
  let language: string | null = null;
  // A text node arrives in chunks that can split an entity.
  let pending = "";
  const push = (event: PageEvent) => {
    if (skip || !inBody) return;
    events.push({
      zones: (inArticle ? ARTICLE : 0) | (inMain ? MAIN : 0) | BODY,
      event,
    });
  };
  const flushText = () => {
    if (pending) push({ at: "text", text: decodeEntities(pending) });
    pending = "";
  };
  /** Runs `done` at the element's end, when it has one. */
  const atEnd = (element: Element, done: () => void) => {
    try {
      element.onEndTag(() => {
        flushText();
        done();
      });
    } catch {
      /* a void or self-closing element has no end tag */
    }
  };
  const rewriter = new HTMLRewriter()
    .on("html", {
      element(element) {
        language = element.getAttribute("lang");
      },
    })
    .on("title", {
      element(element) {
        inTitle = true;
        element.onEndTag(() => {
          inTitle = false;
        });
      },
      text(chunk) {
        if (inTitle) title += chunk.text;
      },
    })
    .on("meta", {
      element(element) {
        const key = (
          element.getAttribute("property") ??
          element.getAttribute("name") ??
          ""
        ).toLowerCase();
        const content = element.getAttribute("content");
        if (key && content && !(key in meta)) meta[key] = content;
      },
    })
    .on('link[rel="canonical"]', {
      element(element) {
        canonical ??= element.getAttribute("href");
      },
    })
    // No end-tag handler here: an element keeps only the last one set, and
    // SKIP below needs it to stop skipping after this script.
    .on('script[type="application/ld+json"]', {
      text(chunk) {
        if (jsonLd.length < 200_000) jsonLd += chunk.text;
      },
    })
    .on(SKIP, {
      element(element) {
        skip++;
        element.onEndTag(() => {
          skip--;
        });
      },
    })
    .on("article", {
      element(element) {
        inArticle++;
        push({ at: "block" });
        atEnd(element, () => {
          push({ at: "block" });
          inArticle--;
        });
      },
    })
    .on("main", {
      element(element) {
        inMain++;
        push({ at: "block" });
        atEnd(element, () => {
          push({ at: "block" });
          inMain--;
        });
      },
    })
    .on(BLOCK, {
      element(element) {
        const tag = element.tagName;
        if (skip) return;
        if (tag === "br") return push({ at: "break" });
        if (tag === "hr") return push({ at: "rule" });
        if (tag === "td" || tag === "th") return push({ at: "cell" });
        if (tag === "ul" || tag === "ol") {
          push({ at: "list", ordered: tag === "ol" });
          return atEnd(element, () => push({ at: "list-end" }));
        }
        if (tag === "blockquote") {
          push({ at: "quote" });
          return atEnd(element, () => push({ at: "quote-end" }));
        }
        if (tag === "pre") {
          push({ at: "pre" });
          return atEnd(element, () => push({ at: "pre-end" }));
        }
        if (tag === "li") push({ at: "item" });
        else if (/^h[1-6]$/.test(tag))
          push({ at: "heading", level: Number(tag[1]) });
        else push({ at: "block" });
        atEnd(element, () => push({ at: "block" }));
      },
    })
    .on("strong, b, em, i, code", {
      element(element) {
        const mark = MARKS[element.tagName];
        if (skip || !mark) return;
        push({ at: "open", mark });
        atEnd(element, () => push({ at: "close", mark }));
      },
    })
    .on("a", {
      element(element) {
        if (skip) return;
        const href = pageUrl(
          decodeEntities(element.getAttribute("href") ?? ""),
          base,
        );
        push({ at: "open", mark: "link", href: href ?? undefined });
        atEnd(element, () => push({ at: "close", mark: "link" }));
      },
    })
    .on("img", {
      element(element) {
        const image = imageOf(element, base);
        if (!image) return;
        if ("url" in image) push({ at: "image", ...image });
        else if (image.alt) push({ at: "text", text: ` ${image.alt} ` });
      },
    })
    .on("body", {
      element(element) {
        inBody++;
        element.onEndTag(() => {
          inBody--;
        });
      },
    })
    .onDocument({
      text(chunk) {
        if (!inBody || skip) return;
        pending += chunk.text;
        if (chunk.lastInTextNode) flushText();
      },
    });
  await rewriter.transform(new Response(html)).text();
  const heading = decodeEntities(meta["og:title"] ?? title).trim() || null;
  const render = (zone: number) =>
    renderPage(
      events.flatMap(({ zones, event }) => (zones & zone ? [event] : [])),
      { title: heading },
    );
  const words = (text: string) => (text.match(/\S+/g) ?? []).length;
  const body = render(BODY);
  const chosen =
    [render(ARTICLE), render(MAIN)].find(
      (part) => words(part.text) >= MIN_ARTICLE_WORDS,
    ) ?? body;
  const author = meta.author ?? meta["article:author"] ?? null;
  return {
    paywalled: /"isAccessibleForFree"\s*:\s*(false|"false")/i.test(jsonLd),
    article: {
      markdown: cutBlocks(chosen.markdown),
      text: chosen.text.slice(0, MAX_ARTICLE_CHARS),
      wordCount: words(chosen.text),
      pageWordCount: words(body.text),
      title: heading,
      authors:
        author && !/^https?:/.test(author)
          ? [decodeEntities(author).trim()]
          : [],
      published: meta["article:published_time"] ?? null,
      siteName: meta["og:site_name"] ?? null,
      canonicalUrl: canonical,
      description: meta.description ?? meta["og:description"] ?? null,
      language,
    },
  };
}

/** Markdown within the article limit, cut between blocks. */
function cutBlocks(markdown: string): string {
  if (markdown.length <= MAX_ARTICLE_CHARS) return markdown;
  const at = markdown.lastIndexOf("\n\n", MAX_ARTICLE_CHARS);
  return markdown.slice(0, at > 0 ? at : MAX_ARTICLE_CHARS);
}
