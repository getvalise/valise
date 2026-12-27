import { MAX_SOURCE_IMAGES } from "~/concepts/attachment-limits";
import { decodeEntities } from "~/concepts/html-entities";
import {
  type ArticleInput,
  MAX_ARTICLE_CHARS,
} from "~/concepts/source-articles";
import {
  type Fetcher,
  fetchFollowing,
  readBytesCapped,
} from "~/concepts/source-fetch";

/**
 * An X post, read for a bookmark of its status URL from the two endpoints
 * X serves embedded posts from: the syndication JSON behind embeds, then
 * oEmbed. x.com itself answers ValiseBot with a script shell. Both embed
 * hosts disallow bots in robots.txt, which Valise does not ask for a page a
 * person saved (owner decision of 2026-11-30): one post per save, never a
 * crawl. Both endpoints give a long post's first 280
 * characters only, and the article says so. ADR-0015, amendment of
 * 2026-11-30 (X posts).
 */

export const X_EXTRACTOR = "valise-x-embed-1";
const MAX_EMBED_BYTES = 1024 * 1024;

export type XStatus = { id: string; handle: string | null };

export type XPost = {
  id: string;
  handle: string;
  name: string | null;
  text: string;
  quoted: { handle: string; text: string } | null;
  /** ISO 8601, or null when the endpoint gave no date. */
  published: string | null;
  /** The endpoint gave only the start of a longer post. */
  truncated: boolean;
  /** Photos at their large size, else the link card's image; at most four. */
  images: string[];
  via: "syndication" | "oembed";
};

const STATUS =
  /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/(?:([A-Za-z0-9_]{1,15})\/status(?:es)?|i\/web\/status|i\/status)\/(\d{1,20})(?:[/?#]|$)/i;

/** The post a URL names, for x.com and twitter.com status links. */
export function xStatusOf(raw: string | null | undefined): XStatus | null {
  const match = raw?.match(STATUS);
  if (!match) return null;
  const handle = match[1] && match[1].toLowerCase() !== "i" ? match[1] : null;
  return { id: match[2], handle };
}

/** The token the embed script sends with a syndication request. */
export function syndicationToken(id: string): string {
  return ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, "");
}

/** The post, or null when neither endpoint has it (deleted, protected, down). */
export async function fetchXPost(
  status: XStatus,
  fetcher: Fetcher = fetch,
): Promise<XPost | null> {
  return (
    (await fromSyndication(status, fetcher)) ??
    (await fromOembed(status, fetcher))
  );
}

async function fromSyndication(
  status: XStatus,
  fetcher: Fetcher,
): Promise<XPost | null> {
  const url = new URL("https://cdn.syndication.twimg.com/tweet-result");
  url.searchParams.set("id", status.id);
  url.searchParams.set("token", syndicationToken(status.id));
  url.searchParams.set("lang", "en");
  const json = await readJson(url, fetcher);
  if (!json || json.__typename !== "Tweet") return null;
  const user = json.user as Record<string, unknown> | undefined;
  const handle =
    typeof user?.screen_name === "string" ? user.screen_name : status.handle;
  const text = tweetText(json);
  if (!handle || !text) return null;
  const quotedJson = json.quoted_tweet as Record<string, unknown> | undefined;
  const quotedUser = quotedJson?.user as Record<string, unknown> | undefined;
  const quotedText = quotedJson ? tweetText(quotedJson) : "";
  const created = Date.parse(String(json.created_at ?? ""));
  return {
    id: status.id,
    handle,
    name: typeof user?.name === "string" ? user.name : null,
    text,
    quoted:
      quotedText && typeof quotedUser?.screen_name === "string"
        ? { handle: quotedUser.screen_name, text: quotedText }
        : null,
    published: Number.isNaN(created) ? null : new Date(created).toISOString(),
    // A post over 280 characters carries a note_tweet the embed leaves out.
    truncated: Boolean(json.note_tweet),
    images: images(json),
    via: "syndication",
  };
}

/** The displayed text, t.co links expanded and the trailing media link cut. */
function tweetText(json: Record<string, unknown>): string {
  const entities = (json.entities ?? {}) as {
    urls?: { url?: string; expanded_url?: string }[];
    media?: { url?: string }[];
  };
  let text = typeof json.text === "string" ? json.text : "";
  const range = json.display_text_range;
  if (Array.isArray(range) && typeof range[1] === "number")
    text = [...text].slice(0, range[1]).join("");
  for (const link of entities.urls ?? [])
    if (link.url && link.expanded_url)
      text = text.split(link.url).join(link.expanded_url);
  for (const media of entities.media ?? [])
    if (media.url) text = text.split(media.url).join("");
  return decodeEntities(text).trim();
}

function images(json: Record<string, unknown>): string[] {
  const media = Array.isArray(json.mediaDetails)
    ? (json.mediaDetails as { type?: string; media_url_https?: string }[])
    : [];
  const photos = media
    .filter((item) => item.type === "photo" && item.media_url_https)
    .map((item) => {
      const url = new URL(String(item.media_url_https));
      url.searchParams.set("name", "large");
      return url.toString();
    });
  if (photos.length) return [...new Set(photos)].slice(0, MAX_SOURCE_IMAGES);
  const card = (json.card as Record<string, unknown> | undefined)
    ?.binding_values as
    | Record<string, { image_value?: { url?: string } }>
    | undefined;
  const cardImage =
    card?.photo_image_full_size_large?.image_value?.url ??
    card?.summary_photo_image_large?.image_value?.url ??
    card?.thumbnail_image_large?.image_value?.url;
  return cardImage?.startsWith("https://") ? [cardImage] : [];
}

async function fromOembed(
  status: XStatus,
  fetcher: Fetcher,
): Promise<XPost | null> {
  const url = new URL("https://publish.x.com/oembed");
  url.searchParams.set(
    "url",
    `https://x.com/${status.handle ?? "i/web"}/status/${status.id}`,
  );
  url.searchParams.set("omit_script", "1");
  url.searchParams.set("dnt", "true");
  const json = await readJson(url, fetcher);
  const html = typeof json?.html === "string" ? json.html : "";
  const paragraph = html.match(/<p[^>]*>([\s\S]*?)<\/p>/i)?.[1];
  if (!json || !paragraph) return null;
  const text = decodeEntities(
    paragraph
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/ /g, " "),
  ).trim();
  const handle =
    String(json.author_url ?? "").match(/\/([A-Za-z0-9_]{1,15})\/?$/)?.[1] ??
    status.handle;
  if (!text || !handle) return null;
  // The date is the blockquote's last link: "November 27, 2026".
  const dateText = [...html.matchAll(/<a[^>]*>([^<]*)<\/a>/gi)].at(-1)?.[1];
  const day = dateText ? Date.parse(`${dateText} UTC`) : Number.NaN;
  return {
    id: status.id,
    handle,
    name: typeof json.author_name === "string" ? json.author_name : null,
    text: text.replace(/…$/, "").trimEnd(),
    quoted: null,
    published: Number.isNaN(day) ? null : new Date(day).toISOString(),
    // oEmbed ends a cut post with an ellipsis and has no other marker.
    truncated: text.endsWith("…"),
    images: [],
    via: "oembed",
  };
}

async function readJson(
  url: URL,
  fetcher: Fetcher,
): Promise<Record<string, unknown> | null> {
  const response = await fetchFollowing(url, "application/json", fetcher);
  if (!response?.ok) {
    await response?.body?.cancel();
    return null;
  }
  const { bytes, over } = await readBytesCapped(response, MAX_EMBED_BYTES);
  if (over) return null;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** "@handle: first line", as the browser recipe titles its saves. */
export function xPostTitle(post: XPost): string {
  const line = post.text.split("\n").find((part) => part.trim()) ?? "";
  const short = line.length > 100 ? `${line.slice(0, 99).trimEnd()}…` : line;
  return `@${post.handle}: ${short}`.trim();
}

/** "Name (@handle)", or the handle alone. */
export function xPostAuthor(post: XPost): string {
  return post.name ? `${post.name} (@${post.handle})` : `@${post.handle}`;
}

/** The post as the bookmark's article, whatever its length. */
export function xPostArticle(post: XPost): ArticleInput {
  const escape = (text: string) => text.replace(/^([#>*+-]|\d+\.)/gm, "\\$1");
  const text = [
    post.text,
    post.quoted ? `Quoting @${post.quoted.handle}:\n${post.quoted.text}` : "",
  ]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, MAX_ARTICLE_CHARS);
  const markdown = [
    escape(post.text),
    post.quoted
      ? `> Quoting @${post.quoted.handle}:\n>\n${escape(post.quoted.text)
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  const words = (text.match(/\S+/g) ?? []).length;
  return {
    detected: true,
    markdown,
    text,
    truncated: post.truncated,
    wordCount: words,
    pageWordCount: words,
    extractor: X_EXTRACTOR,
    published: post.published,
    siteName: "X",
    canonicalUrl: `https://x.com/${post.handle}/status/${post.id}`,
    leadImage: null,
    description: null,
    language: null,
  };
}

/** The line under an X post's text in the Library pane. */
export function xArticleNote(article: {
  truncated: boolean;
  createdAt: number;
  wordCount: number;
}): string {
  const day = new Date(article.createdAt * 1000).toISOString().slice(0, 10);
  const words = article.wordCount.toLocaleString("en-US");
  return [
    `Read by Valise from X's embed of the post on ${day}: ${words} words.`,
    article.truncated
      ? "X's embed gives only the start of a long post; the rest is on X."
      : "",
    "Only the post's text and images are kept, not the page.",
  ]
    .filter(Boolean)
    .join(" ");
}
