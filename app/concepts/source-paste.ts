import type { AllowanceSettings } from "~/concepts/attachment-limits";
import { escapeLineStarts } from "~/concepts/page-markdown";
import {
  type ArticleInput,
  linesAsParagraphs,
  MAX_ARTICLE_CHARS,
  MIN_ARTICLE_WORDS,
  PASTE_EXTRACTOR,
  PASTE_HTML_EXTRACTOR,
} from "~/concepts/source-articles";
import {
  articleInput,
  extractPage,
  type Fetcher,
} from "~/concepts/source-fetch";
import type { ImageCapture } from "~/concepts/source-images";
import {
  fetchXPost,
  type XPost,
  xPostArticle,
  xPostAuthor,
  xPostTitle,
  xStatusOf,
} from "~/concepts/x-posts";
import type { Provenance } from "./memories";
import { type Source, saveSource } from "./sources";

/** The same cap Valise's own fetch reads a page to. */
export const MAX_PASTE_BYTES = 3 * 1024 * 1024;

export type Pasted = {
  /** Null when the clipboard held too few words to be an article. */
  article: ArticleInput | null;
  wordCount: number;
  title: string | null;
  authors: string[];
};

/**
 * HTML goes through the same cut as a fetched page; anything else is the
 * article as plain text. A paywall marker is ignored: the owner's browser
 * already showed them the text, which is what a capture keeps.
 */
export async function pastedArticle(
  pasted: string,
  url: string | null = null,
): Promise<Pasted> {
  const raw = pasted.trim();
  const html = /^</.test(raw);
  const page = html ? (await extractPage(raw, url)).article : plainText(raw);
  return {
    article:
      page.wordCount >= MIN_ARTICLE_WORDS
        ? articleInput(page, html ? PASTE_HTML_EXTRACTOR : PASTE_EXTRACTOR)
        : null,
    wordCount: page.wordCount,
    title: page.title,
    authors: page.authors,
  };
}

export type Capture = {
  url: string;
  title?: string;
  notes?: string;
  tags?: readonly string[];
  /** Article text or page HTML; empty leaves the page to Valise's fetch. */
  pasted?: string;
};

/** What a capture may do beyond saving: keep images, and undo that. */
export type CaptureImages = {
  keep: (urls: readonly string[]) => Promise<ImageCapture[]>;
  discard: (assetId: string) => Promise<unknown>;
};

/**
 * Saves a phone capture as a bookmark, so the same URL again revises it. The
 * caller has checked the URL with `savableUrl`. An X status link without a
 * pasted article is read from X's embed endpoints here, with its photos, so
 * the post is in Library when the Shortcut answers (`x-posts.ts`). Throws
 * `SourceRefused`, after removing any image it fetched for the refused save.
 */
export async function captureBookmark(
  env: { DB: D1Database } & AllowanceSettings,
  capture: Capture,
  provenance: Provenance,
  options: { images?: CaptureImages; fetcher?: Fetcher } = {},
): Promise<{ source: Source; pasted: Pasted; post: XPost | null }> {
  const pasted = await pastedArticle(capture.pasted ?? "", capture.url);
  const status = pasted.article ? null : xStatusOf(capture.url);
  const post = status ? await fetchXPost(status, options.fetcher) : null;
  const images =
    post?.images.length && options.images
      ? await options.images.keep(post.images)
      : [];
  const authors = post ? [xPostAuthor(post)] : pasted.authors;
  const article = pasted.article ?? (post ? xPostArticle(post) : null);
  try {
    const source = await saveSource(
      env,
      {
        kind: "bookmark",
        title:
          capture.title?.trim() ||
          (post ? xPostTitle(post) : null) ||
          pasted.title ||
          titleOfUrl(capture.url),
        url: capture.url,
        notes: capture.notes ?? "",
        tags: capture.tags ?? [],
        ...(authors.length ? { authors } : {}),
        // No article row leaves the page to Valise's own fetch.
        ...(article ? { article } : {}),
        addAssetIds: images.flatMap((image) =>
          "assetId" in image ? [image.assetId] : [],
        ),
      },
      provenance,
    );
    return { source, pasted, post };
  } catch (error) {
    for (const image of images)
      if ("created" in image && image.created)
        await options.images?.discard(image.assetId);
    throw error;
  }
}

export function savableUrl(value: string): boolean {
  try {
    return /^https?:$/.test(new URL(value).protocol);
  } catch {
    return false;
  }
}

/** The title a link saved without one gets: host and path. */
export function titleOfUrl(url: string): string {
  const { hostname, pathname } = new URL(url);
  return `${hostname.replace(/^www\./, "")}${pathname === "/" ? "" : pathname}`;
}

function plainText(raw: string) {
  const text = raw
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n");
  const wordCount = (text.match(/\S+/g) ?? []).length;
  const kept = text.slice(0, MAX_ARTICLE_CHARS);
  return {
    markdown: linesAsParagraphs(escapeLineStarts(kept)),
    text: kept,
    wordCount,
    pageWordCount: wordCount,
    title: null,
    authors: [],
    published: null,
    siteName: null,
    canonicalUrl: null,
    description: null,
    language: null,
  };
}
