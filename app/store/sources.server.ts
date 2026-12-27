import { readArticleImages } from "~/concepts/article-images";
import type { AssetEnv } from "~/concepts/assets";
import { allowanceOf } from "~/concepts/attachment-limits";
import { deleteAsset } from "~/concepts/library";
import type { Provenance } from "~/concepts/memories";
import { readSourceArticle } from "~/concepts/source-articles";
import {
  dismissSourceTag,
  enrichmentStatus,
  readSourceEnrichment,
} from "~/concepts/source-enrichment";
import {
  addHighlights,
  type HighlightInput,
  HighlightRefused,
  highlightCounts,
  listHighlights,
  setHighlightNote,
  setHighlightRemoved,
} from "~/concepts/source-highlights";
import { captureImages } from "~/concepts/source-images";
import { type Capture, captureBookmark } from "~/concepts/source-paste";
import { querySources, type SourceQuery } from "~/concepts/source-query";
import {
  deleteSource,
  listSourceRevisions,
  listSourcesPage,
  liveBookmarkAt,
  readSource,
  type SaveSource,
  type SourcePageOptions,
  saveSource,
  setSourceArchived,
  sourcesSavedAt,
} from "~/concepts/sources";
import { nowSeconds } from "~/r2/objects";

/**
 * Sources (bookmarks, documents, references) bound to one tenant. Ids are
 * bare (`src_…`). Images a bookmark links are fetched and kept within this
 * tenant's allowance.
 */
export function sourceStore(
  data: AssetEnv & {
    AI?: Pick<Ai, "run">;
    VALISE_SOURCE_DAILY_USD?: string;
    VALISE_VECTOR_NAMESPACE?: string;
    VALISE_MEMBER_ALLOWANCE?: string;
    VALISE_ADMIN_EMAILS?: string;
  },
  userId: string,
  provenance: Provenance,
) {
  const db = data.DB;
  return Object.freeze({
    get: (sourceId: string) => readSource(db, userId, sourceId),
    page: (archived: boolean, options?: SourcePageOptions) =>
      listSourcesPage(db, userId, archived, options),
    /** `list_sources`: compact rows a keyset page at a time. */
    query: (input: SourceQuery) => querySources(db, userId, input),
    article: (sourceId: string) => readSourceArticle(db, userId, sourceId),
    /** The copies Valise holds of the newest article's images. */
    articleImages: (sourceId: string) =>
      readArticleImages(db, userId, sourceId),
    enrichment: (sourceId: string) =>
      readSourceEnrichment(db, userId, sourceId),
    /** Today's enrichment spend against this tenant's daily allowance. */
    enrichmentStatus: () => enrichmentStatus(data, userId),
    revisions: (sourceId: string, recentLimit?: number) =>
      listSourceRevisions(db, userId, sourceId, recentLimit),
    savedAt: (url: string) => sourcesSavedAt(db, userId, url),
    liveBookmarkAt: (url: string) => liveBookmarkAt(db, userId, url),
    save: (input: SaveSource) => saveSource(data, input, provenance),
    setArchived: (sourceId: string, archived: boolean) =>
      setSourceArchived(db, userId, sourceId, archived),
    delete: (sourceId: string) => deleteSource(db, userId, sourceId),
    /** Live highlights oldest first; with `removed`, removed ones too. */
    highlights: (sourceId: string, options?: { removed?: boolean }) =>
      listHighlights(db, userId, sourceId, options),
    highlightCounts: (sourceIds: readonly string[]) =>
      highlightCounts(db, userId, sourceIds),
    /** Adds highlights to an owned source; refused when it is not one. */
    addHighlights: async (
      sourceId: string,
      inputs: readonly HighlightInput[],
    ) => {
      if (!(await readSource(db, userId, sourceId)))
        throw new HighlightRefused(`No source exists for source:${sourceId}.`);
      return addHighlights(db, sourceId, inputs, provenance, nowSeconds());
    },
    setHighlightNote: (highlightId: string, note: string) =>
      setHighlightNote(db, userId, highlightId, note, nowSeconds()),
    setHighlightRemoved: (highlightId: string, removed: boolean) =>
      setHighlightRemoved(db, userId, highlightId, removed, nowSeconds()),
    /** Turns down one suggested tag from one enrichment. */
    dismissTag: (sourceId: string, enrichmentId: string, tag: string) =>
      dismissSourceTag(db, userId, sourceId, enrichmentId, tag),
    /** A shared link and any pasted article text, saved as a bookmark. */
    captureBookmark: (capture: Capture) =>
      captureBookmark(data, capture, provenance, {
        images: {
          keep: async (urls) =>
            captureImages(
              data,
              provenance,
              urls,
              await allowanceOf(db, userId, data),
              (await liveBookmarkAt(db, userId, capture.url))?.assets ?? [],
            ),
          discard: (assetId) => deleteAsset(data, userId, assetId),
        },
      }),
    /** Fetches and keeps a bookmark's images, within the tenant's allowance. */
    captureImages: async (
      urls: readonly string[],
      linked: { assetId: string; size: number | null }[],
    ) =>
      captureImages(
        data,
        provenance,
        urls,
        await allowanceOf(db, userId, data),
        linked,
      ),
  });
}
