import {
  type Fetcher,
  fetchableUrl,
  fetchFollowing,
  readBytesCapped,
} from "~/concepts/source-fetch";
import { sha256Hex } from "~/r2/objects";

const IMAGE_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};
/**
 * The reader's browser shows AVIF too, which some sites send whatever is
 * asked for. The summary model does not read it, so a bookmark's own images
 * stay with the types above.
 */
export const READER_IMAGE_TYPES: Record<string, string> = {
  ...IMAGE_TYPES,
  "image/avif": "avif",
};

export type FetchedImage =
  | { file: File; sha256: string; host: string }
  /** `again`: the site did not answer, which a later try may change. */
  | { refused: string; again?: boolean };

/** One image from a public URL, at most `cap` bytes of one of `types`. */
export async function fetchImage(
  raw: string,
  cap: number,
  fetcher: Fetcher = fetch,
  types: Record<string, string> = IMAGE_TYPES,
): Promise<FetchedImage> {
  const url = fetchableUrl(raw);
  if (!url) return { refused: "not a public http(s) URL" };
  if (cap <= 0) return { refused: "too_large" };
  const response = await fetchFollowing(
    url,
    Object.keys(types).join(", "),
    fetcher,
  );
  if (!response?.ok) {
    await response?.body?.cancel();
    return {
      refused: "the image could not be fetched",
      again: !response || response.status === 429 || response.status >= 500,
    };
  }
  const type = (response.headers.get("content-type") ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  const extension = types[type];
  if (!extension) {
    await response.body?.cancel();
    return {
      refused: `not a PNG, JPEG, GIF or WebP image (${type || "no type"})`,
    };
  }
  if (Number(response.headers.get("content-length")) > cap) {
    await response.body?.cancel();
    return { refused: "too_large" };
  }
  let read: { bytes: Uint8Array; over: boolean };
  try {
    read = await readBytesCapped(response, cap);
  } catch {
    return { refused: "the image could not be fetched", again: true };
  }
  if (read.over) return { refused: "too_large" };
  if (!read.bytes.byteLength) return { refused: "the image was empty" };
  const name = `${url.pathname.split("/").filter(Boolean).at(-1) ?? "image"}`
    .replace(/\.[a-z0-9]{2,5}$/i, "")
    .slice(0, 120);
  return {
    file: new File(
      [read.bytes as Uint8Array<ArrayBuffer>],
      `${name || "image"}.${extension}`,
      { type },
    ),
    sha256: await sha256Hex(read.bytes.buffer as ArrayBuffer),
    host: url.hostname,
  };
}
