import type { AssetEnv } from "~/concepts/assets";
import {
  type Allowance,
  ATTACHMENT_LIMITS,
  MAX_SOURCE_IMAGES,
} from "~/concepts/attachment-limits";
import { fetchImage } from "~/concepts/image-fetch";
import { uploadAssetFile } from "~/concepts/library";
import type { Provenance } from "~/concepts/memories";
import type { Fetcher } from "~/concepts/source-fetch";
import { fileSize } from "~/r2/objects";

/**
 * A bookmark's images, fetched by Valise from URLs its client saw on the
 * page, such as an X post's photos. Each is fetched once per save as
 * ValiseBot, for the person saving, without asking robots.txt (owner
 * decision of 2026-11-30), and kept as an ordinary asset linked
 * to the bookmark. An image the owner already holds, byte for byte, is
 * linked rather than stored again, so a rerun capture adds nothing.
 * ADR-0015, amendment of 2026-10-30 (images).
 */

export type ImageCapture =
  | { url: string; assetId: string; created: boolean }
  | { url: string; refused: string };

/**
 * Fetches and keeps each image within the bookmark's remaining bytes and the
 * account's per-image limit. Refusals are per image; the save goes ahead.
 */
export async function captureImages(
  env: AssetEnv,
  provenance: Provenance,
  urls: readonly string[],
  allowance: Allowance,
  linked: { assetId: string; size: number | null }[],
  fetcher: Fetcher = fetch,
): Promise<ImageCapture[]> {
  const heldBytes = linked.reduce((sum, asset) => sum + (asset.size ?? 0), 0);
  const linkedIds = new Set(linked.map((asset) => asset.assetId));
  const limits = ATTACHMENT_LIMITS[allowance];
  let left = limits.perBookmark - heldBytes;
  const captured: ImageCapture[] = [];
  for (const url of [...new Set(urls)].slice(0, MAX_SOURCE_IMAGES)) {
    const cap = Math.min(limits.perFile.image, left);
    const outcome = await captureOne(
      env,
      provenance,
      url,
      cap,
      linkedIds,
      fetcher,
    );
    if ("size" in outcome) left -= outcome.size;
    captured.push(
      "assetId" in outcome
        ? { url, assetId: outcome.assetId, created: outcome.created }
        : {
            url,
            refused:
              outcome.refused === "too_large"
                ? `larger than the ${fileSize(cap)} this bookmark has left for images`
                : outcome.refused,
          },
    );
  }
  return captured;
}

async function captureOne(
  env: AssetEnv,
  provenance: Provenance,
  raw: string,
  cap: number,
  linked: ReadonlySet<string>,
  fetcher: Fetcher,
): Promise<
  { assetId: string; size: number; created: boolean } | { refused: string }
> {
  const got = await fetchImage(raw, cap, fetcher);
  if ("refused" in got) return { refused: got.refused };
  const { file, sha256, host } = got;
  const held = await heldAsset(env.DB, provenance.userId, sha256);
  // Already this bookmark's: nothing new. Held elsewhere: linked, and counted.
  if (held && linked.has(held))
    return { assetId: held, size: 0, created: false };
  if (held) return { assetId: held, size: file.size, created: false };
  const asset = await uploadAssetFile(
    env,
    file,
    { title: `Image from ${host}` },
    provenance,
  );
  return { assetId: asset.assetId, size: file.size, created: true };
}

/** A ready, durable asset of the owner's with exactly these bytes. */
async function heldAsset(
  db: D1Database,
  userId: string,
  sha256: string,
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT a.asset_id AS assetId FROM assets a
         JOIN objects o ON o.object_id = a.object_id AND o.user_id = a.user_id
        WHERE a.user_id = ? AND o.sha256 = ? AND a.state = 'ready' AND a.purpose IS NULL
          AND a.expires_at IS NULL AND a.archived_at IS NULL
        ORDER BY a.created_at LIMIT 1`,
    )
    .bind(userId, sha256)
    .first<{ assetId: string }>();
  return row?.assetId ?? null;
}
