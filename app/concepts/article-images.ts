import {
  type AllowanceSettings,
  ATTACHMENT_LIMITS,
  allowanceOf,
} from "~/concepts/attachment-limits";
import { fetchImage, READER_IMAGE_TYPES } from "~/concepts/image-fetch";
import { type ArticleImage, IMAGE_MARKDOWN } from "~/concepts/page-markdown";
import { readSourceArticle } from "~/concepts/source-articles";
import type { Fetcher } from "~/concepts/source-fetch";
import { insertObject, nowSeconds, putObject } from "~/r2/objects";

/**
 * Copies of the images in a saved article, so the reader shows them without
 * telling the original site when the owner reads, and after the page is
 * gone. The article's Markdown carries each image's URL where the picture
 * was; this fetches only those URLs, never the page. An image that is too
 * big, not a raster image or not reachable stays a link. ADR-0015, amendment
 * of 2026-12-27.
 */

/** Images past this many in one article stay links. */
export const MAX_ARTICLE_IMAGES = 100;
/** One tick settles one article, or this many of its images. */
const IMAGES_PER_TICK = 16;
/** Held in memory at once, at up to 10 MiB each. */
const AT_ONCE = 4;
/** A site that does not answer is tried again, then the image stays a link. */
const MAX_ATTEMPTS = 3;
const RETRY_SECONDS = 3600;
/** How long a tick holds its article; past it another tick may take over. */
const CLAIM_SECONDS = 600;

type ImageEnv = {
  DB: D1Database;
  BUNDLES: R2Bucket;
} & AllowanceSettings;

/** The article's image URLs, each once, in reading order. */
export function articleImageUrls(markdown: string): string[] {
  const urls = [...markdown.matchAll(IMAGE_MARKDOWN)]
    .map((match) => match[2])
    .filter((url) => /^https?:\/\//i.test(url));
  return [...new Set(urls)];
}

/** What Valise holds for a source's images; empty when it has none. */
export async function readArticleImages(
  db: D1Database,
  userId: string,
  sourceId: string,
): Promise<{ images: ArticleImage[]; pending: boolean }> {
  const row = await db
    .prepare(
      `SELECT images_json AS imagesJson, due_at AS dueAt
         FROM source_article_images WHERE source_id = ? AND user_id = ?`,
    )
    .bind(sourceId, userId)
    .first<{ imagesJson: string; dueAt: number | null }>();
  return row
    ? { images: JSON.parse(row.imagesJson), pending: row.dueAt !== null }
    : { images: [], pending: false };
}

/** Deletes a source's image rows, for the batch that deletes the source. */
export function forgetArticleImagesStatements(
  db: D1Database,
  userId: string,
  sourceId: string,
): D1PreparedStatement[] {
  return [
    db
      .prepare(
        `DELETE FROM objects WHERE user_id = ?1 AND object_id IN (
           SELECT json_extract(image.value, '$.objectId')
             FROM source_article_images s, json_each(s.images_json) image
            WHERE s.source_id = ?2 AND s.user_id = ?1)`,
      )
      .bind(userId, sourceId),
    db
      .prepare(
        "DELETE FROM source_article_images WHERE source_id = ? AND user_id = ?",
      )
      .bind(sourceId, userId),
  ];
}

/** One tick: the article that has waited longest, or nothing. */
export async function maintainArticleImages(
  env: ImageEnv,
  fetcher?: Fetcher,
): Promise<{
  sourceId: string | null;
  kept: number;
  refused: number;
  waiting: number;
}> {
  const now = nowSeconds();
  const claim = now + CLAIM_SECONDS;
  // Taking the row and moving its due time is one statement, so two ticks
  // never hold one article, and a tick that dies gives it back.
  const row = await env.DB.prepare(
    `UPDATE source_article_images SET due_at = ?1 WHERE source_id = (
       SELECT source_id FROM source_article_images
        WHERE due_at IS NOT NULL AND due_at <= ?2 ORDER BY due_at LIMIT 1)
     RETURNING source_id AS sourceId, user_id AS userId,
               images_json AS imagesJson, attempts`,
  )
    .bind(claim, now)
    .first<{
      sourceId: string;
      userId: string;
      imagesJson: string;
      attempts: number;
    }>();
  if (!row) return { sourceId: null, kept: 0, refused: 0, waiting: 0 };

  const { sourceId, userId } = row;
  const article = await readSourceArticle(env.DB, userId, sourceId);
  const urls = article?.detected ? articleImageUrls(article.markdown) : [];
  const before = JSON.parse(row.imagesJson) as ArticleImage[];
  const settled = new Map(
    before
      .filter((image) => urls.includes(image.url))
      .map((image) => [image.url, image]),
  );
  for (const url of urls.slice(MAX_ARTICLE_IMAGES))
    settled.set(url, {
      url,
      refused: `past the first ${MAX_ARTICLE_IMAGES} images`,
    });

  const limits = ATTACHMENT_LIMITS[await allowanceOf(env.DB, userId, env)];
  const linked = await env.DB.prepare(
    `SELECT COALESCE(SUM(o.size), 0) AS bytes FROM sources s
       JOIN source_revision_assets r ON r.source_id = s.source_id AND r.revision = s.revision
       JOIN assets a ON a.asset_id = r.asset_id
       JOIN objects o ON o.object_id = a.object_id
      WHERE s.source_id = ? AND s.user_id = ?`,
  )
    .bind(sourceId, userId)
    .first<{ bytes: number }>();
  let left = limits.perBookmark - (linked?.bytes ?? 0);
  for (const image of settled.values()) if ("size" in image) left -= image.size;

  const statements: D1PreparedStatement[] = [];
  const next = urls
    .filter((url) => !settled.has(url))
    .slice(0, IMAGES_PER_TICK);
  const lastTry = row.attempts + 1 >= MAX_ATTEMPTS;
  let unreachable = 0;
  let kept = 0;
  let refused = 0;
  for (let at = 0; at < next.length; at += AT_ONCE) {
    const cap = Math.min(limits.perFile.image, Math.max(0, left));
    const group = await Promise.all(
      next.slice(at, at + AT_ONCE).map(async (url) => ({
        url,
        got: await fetchImage(url, cap, fetcher, READER_IMAGE_TYPES),
      })),
    );
    for (const { url, got } of group) {
      if ("refused" in got) {
        if (got.again && !lastTry) unreachable += 1;
        else {
          refused += 1;
          settled.set(url, { url, refused: got.refused });
        }
      } else if (got.file.size > left) {
        refused += 1;
        settled.set(url, { url, refused: "no room left for this bookmark" });
      } else {
        const stored = await putObject(env.BUNDLES, userId, got.file);
        statements.push(insertObject(env.DB, stored));
        settled.set(url, { url, objectId: stored.objectId, size: stored.size });
        left -= stored.size;
        kept += 1;
      }
    }
  }

  const waiting = urls.filter((url) => !settled.has(url)).length;
  // Images not reached yet are due at once; ones that did not answer, later.
  const due = !waiting
    ? null
    : waiting > unreachable
      ? now
      : now + RETRY_SECONDS;
  const tried = unreachable > 0 && waiting === unreachable;
  const held = new Set(
    [...settled.values()].flatMap((i) => ("objectId" in i ? [i.objectId] : [])),
  );
  const dropped = before.flatMap((image) =>
    "objectId" in image && !held.has(image.objectId) ? [image.objectId] : [],
  );
  await env.DB.batch([
    ...statements,
    env.DB.prepare(
      `UPDATE source_article_images
          SET images_json = ?1, updated_at = ?2, attempts = attempts + ?3,
              -- An article saved meanwhile made the row due again: leave that.
              due_at = CASE WHEN due_at = ?4 THEN ?5 ELSE due_at END
        WHERE source_id = ?6 AND user_id = ?7`,
    ).bind(
      JSON.stringify(
        urls.flatMap((url) => {
          const image = settled.get(url);
          return image ? [image] : [];
        }),
      ),
      now,
      tried ? 1 : 0,
      claim,
      due,
      sourceId,
      userId,
    ),
    env.DB.prepare(
      `DELETE FROM objects WHERE user_id = ? AND object_id IN (SELECT value FROM json_each(?))`,
    ).bind(userId, JSON.stringify(dropped)),
  ]);
  return { sourceId, kept, refused, waiting };
}
