import { data, Link } from "react-router";
import { Markdown } from "~/components/markdown";
import { ApplicationShell, Empty } from "~/components/ui";
import { articleImageUrls } from "~/concepts/article-images";
import { assetRef } from "~/concepts/assets";
import { authorSlug } from "~/concepts/authors";
import type { ArticleImage } from "~/concepts/page-markdown";
import { fetchedByValise } from "~/concepts/source-fetch";
import { HighlightRefused, highlightIdOf } from "~/concepts/source-highlights";
import { sourceIdOf, sourceRef } from "~/concepts/sources";
import { X_EXTRACTOR } from "~/concepts/x-posts";
import {
  requireConsoleActor,
  requireSameOriginAction,
} from "~/console/context.server";
import { afterSave } from "~/console/forms.server";
import { Highlighter } from "~/features/library/highlights";
import {
  pageHost,
  publishedDate,
  withoutRemoteImages,
} from "~/features/library/presentation";
import { postedStars, RatingControl } from "~/features/library/rating";
import {
  ReaderArticle,
  ReaderBody,
  ReaderFooter,
  ReaderHeader,
  ReaderLine,
} from "~/features/library/reader";
import type { Route } from "./+types/library-read";

/** What the reader says about the article's images, or nothing. */
function imageLine(
  urls: readonly string[],
  { images, pending }: { images: readonly ArticleImage[]; pending: boolean },
): string {
  if (!urls.length) return "";
  const held = images.filter((image) => "objectId" in image).length;
  if (held === urls.length)
    return "Images are copies Valise keeps, so reading loads nothing from the original site.";
  if (pending)
    return "Valise is copying the images; until then they are links, so reading loads nothing from the original site.";
  return held
    ? `${held} of ${urls.length} images are copies Valise keeps; the others could not be copied and are links, so reading loads nothing from the original site.`
    : "The images could not be copied and are links, so reading loads nothing from the original site.";
}

/** One owned source, its newest article and the copies of its images. */
export async function loader({ context, request, params }: Route.LoaderArgs) {
  const actor = await requireConsoleActor(context, request);
  const sourceId = sourceIdOf(params.sourceId);
  const source = sourceId ? await actor.store.sources.get(sourceId) : null;
  if (!source)
    throw new Response("No saved item has this id.", { status: 404 });
  // Reading an item is the use search orders by; it never fails the page.
  await actor.store.library.recordUse("source", source.sourceId, "opened");
  const [stars, highlights, copies] = await Promise.all([
    actor.store.library.rating("source", source.sourceId),
    actor.store.sources.highlights(source.sourceId, { removed: true }),
    actor.store.sources.articleImages(source.sourceId),
  ]);
  const article =
    source.article && "markdown" in source.article ? source.article : null;
  const archive = source.assets.find(
    (asset) => asset.available && asset.contentType === "text/html",
  );
  return {
    stars,
    editing: new URL(request.url).searchParams.get("edit") ?? undefined,
    highlights: highlights.map((h) => ({
      highlightId: h.highlightId,
      quote: h.quote,
      prefix: h.prefix,
      suffix: h.suffix,
      note: h.note,
      removedAt: h.removedAt,
    })),
    sourceId: source.sourceId,
    title: source.title,
    url: source.url,
    notes: withoutRemoteImages(source.notes.trim()),
    authors: source.authors,
    archivedAt: source.archivedAt,
    article: article
      ? {
          detected: article.detected,
          markdown: article.detected
            ? withoutRemoteImages(article.markdown, copies.images)
            : "",
          images: article.detected
            ? imageLine(articleImageUrls(article.markdown), copies)
            : "",
          truncated: article.truncated,
          wordCount: article.wordCount,
          pageWordCount: article.pageWordCount,
          extractor: article.extractor,
          published: article.published,
          siteName: article.siteName,
          language: article.language,
          createdAt: article.createdAt,
        }
      : null,
    archive: archive
      ? { assetId: archive.assetId, title: archive.title }
      : null,
  };
}

/**
 * The reader's writes: the rating, and highlights (add, note, remove,
 * restore). A highlight the reader cannot save answers with the reason as
 * data, so the fetcher that posted it can say so beside the text.
 */
export async function action({ context, request, params }: Route.ActionArgs) {
  requireSameOriginAction(request);
  const actor = await requireConsoleActor(context, request);
  const sourceId = sourceIdOf(params.sourceId);
  const source = sourceId ? await actor.store.sources.get(sourceId) : null;
  if (!source)
    throw new Response("No saved item has this id.", { status: 404 });
  const form = await request.formData();
  const back = new URL(request.url).pathname;
  const intent = form.get("intent");
  if (intent === "highlight") {
    try {
      await actor.store.sources.addHighlights(source.sourceId, [
        {
          quote: String(form.get("quote") ?? ""),
          prefix: String(form.get("prefix") ?? ""),
          suffix: String(form.get("suffix") ?? ""),
          note: String(form.get("note") ?? ""),
        },
      ]);
    } catch (error) {
      if (error instanceof HighlightRefused)
        return data({ error: error.message }, { status: 400 });
      throw error;
    }
    return afterSave(form, back);
  }
  if (
    intent === "highlight-note" ||
    intent === "highlight-remove" ||
    intent === "highlight-restore"
  ) {
    const id = highlightIdOf(String(form.get("id") ?? ""));
    const owned = id
      ? (
          await actor.store.sources.highlights(source.sourceId, {
            removed: true,
          })
        ).some((h) => h.highlightId === id)
      : false;
    if (!id || !owned)
      throw new Response("No highlight with this id is on this item.", {
        status: 404,
      });
    try {
      if (intent === "highlight-note")
        await actor.store.sources.setHighlightNote(
          id,
          String(form.get("value") ?? ""),
        );
      else
        await actor.store.sources.setHighlightRemoved(
          id,
          intent === "highlight-remove",
        );
    } catch (error) {
      if (error instanceof HighlightRefused)
        throw new Response(error.message, { status: 400 });
      throw error;
    }
    return afterSave(form, back);
  }
  const stars = postedStars(form);
  if (intent !== "rate" || stars === null)
    throw new Response("A rating is 1 to 3 stars, or 0 to clear.", {
      status: 400,
    });
  await actor.store.library.setRating("source", source.sourceId, stars || null);
  return afterSave(form, back);
}

export default function ReaderPage({ loaderData }: Route.ComponentProps) {
  const {
    sourceId,
    title,
    url,
    notes,
    authors,
    article,
    archive,
    archivedAt,
    stars,
    editing,
    highlights,
  } = loaderData;
  const back = `/library?${new URLSearchParams({ q: title.slice(0, 200), details: sourceRef(sourceId) })}`;
  const published = publishedDate(article?.published ?? null);
  const facts = [
    published,
    article?.detected
      ? `${article.wordCount.toLocaleString("en-US")} words`
      : null,
  ].filter(Boolean);
  return (
    <ApplicationShell
      title="Library"
      lede={<Link to={back}>Back to this item in Library</Link>}
      measure="reading"
    >
      <ReaderArticle lang={article?.language ?? undefined}>
        <ReaderHeader
          eyebrow={article?.siteName ?? pageHost(url)}
          title={title}
        >
          {authors.length || facts.length ? (
            <ReaderLine>
              {authors.length ? "By " : null}
              {authors.map((name, index) => (
                <span key={name}>
                  {index === 0
                    ? ""
                    : index === authors.length - 1
                      ? " and "
                      : ", "}
                  <Link to={`/library/authors/${authorSlug(name)}`}>
                    {name}
                  </Link>
                </span>
              ))}
              {authors.length && facts.length ? " · " : null}
              {facts.join(" · ")}
            </ReaderLine>
          ) : null}
          <ReaderLine>
            {url ? (
              <a href={url} rel="noreferrer noopener" target="_blank">
                Original page
              </a>
            ) : null}
            {url && archive ? " · " : null}
            {archive ? (
              <Link
                to={`/library?${new URLSearchParams({ q: archive.title.slice(0, 200), view: "documents", details: assetRef(archive.assetId) })}`}
              >
                Archived copy
              </Link>
            ) : null}
            {archive ? " · " : null}
            {archive ? (
              <a href={`/library/archive/${archive.assetId}`}>
                Open archived page
              </a>
            ) : null}
          </ReaderLine>
          <RatingControl stars={stars} />
        </ReaderHeader>
        <Highlighter
          action={`/library/read/${sourceId}`}
          editing={editing}
          highlights={highlights}
        >
          {notes ? (
            <ReaderBody label="Notes">
              <h3 className="eyebrow mt-0 mb-2" data-quote-skip>
                Notes
              </h3>
              <Markdown>{notes}</Markdown>
              {article?.detected ? null : (
                <p className="muted mt-4" data-quote-skip>
                  {article
                    ? "No article was found on the page when it was saved."
                    : "No article text was saved for this item."}{" "}
                  {archive
                    ? "The archived copy keeps the whole page."
                    : url
                      ? "Open the original page for the rest."
                      : ""}
                </p>
              )}
            </ReaderBody>
          ) : null}
          {article?.detected ? (
            <ReaderBody label="Article text">
              {notes ? (
                <h3 className="eyebrow mt-8 mb-2" data-quote-skip>
                  Article
                </h3>
              ) : null}
              <Markdown>{article.markdown}</Markdown>
            </ReaderBody>
          ) : notes ? null : (
            <div data-quote-skip>
              <Empty>
                {article
                  ? `No article was found on this page when it was saved (${article.wordCount.toLocaleString("en-US")} of ${article.pageWordCount.toLocaleString("en-US")} words looked like prose), so there is nothing to read here.`
                  : "No article text was saved for this item."}{" "}
                {archive
                  ? "The archived copy keeps the whole page."
                  : url
                    ? "Open the original page to read it."
                    : ""}
              </Empty>
            </div>
          )}
        </Highlighter>
        {article?.detected ? (
          <ReaderFooter>
            {article.extractor === X_EXTRACTOR
              ? "Read by Valise from X's embed of the post"
              : fetchedByValise(article.extractor)
                ? "Fetched from the page by Valise"
                : `Extracted from the page at capture by ${article.extractor}`}{" "}
            on{" "}
            {new Date(article.createdAt * 1000).toLocaleDateString("en-GB", {
              day: "numeric",
              month: "short",
              year: "numeric",
              timeZone: "UTC",
            })}
            .{" "}
            {article.truncated
              ? article.extractor === X_EXTRACTOR
                ? "X's embed gives only the start of a long post; the rest is on X. "
                : "The text was cut at 200,000 characters; the rest is in the original. "
              : ""}
            {article.images}{" "}
            {archive
              ? "The archived copy keeps the whole page as it was."
              : "No page archive was kept; this text is the saved copy."}
          </ReaderFooter>
        ) : null}
      </ReaderArticle>
    </ApplicationShell>
  );
}
