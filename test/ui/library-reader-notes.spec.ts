import { localSql } from "./fixtures/asset-processing";
import { expect, goto, mcp, test } from "./fixtures/session";

/**
 * The reader shows a source's notes, so text saved in notes is readable
 * where the article is. The X-shaped case: a 30-word embed article that only
 * links to an X Article, whose body sits in the notes. ADR-0015, amendment
 * of 2026-12-03.
 */

async function xShapedBookmark(
  request: Parameters<typeof mcp>[0],
  baseURL: string,
) {
  const run = crypto.randomUUID().slice(0, 8);
  const title = `@hedges: How to build a hedgerow ${run}`;
  const notes = [
    "Saved from X bookmarks.",
    "",
    "X Article:",
    "",
    `> **How to build a hedgerow**`,
    ">",
    `> Plant hawthorn first, then blackthorn, and lay the hedge in its third winter (${run}).`,
  ].join("\n");
  const source = await mcp<{ id: string }>(request, "save_source", {
    kind: "bookmark",
    title,
    url: `https://x.example/hedges/status/${run}`,
    notes,
    tags: [],
  });
  const sourceId = source.id.slice("source:".length);
  const post = `wrote about hedgerows https://x.example/i/article/${run}`;
  await localSql(
    baseURL,
    `INSERT INTO source_articles (source_id, revision, user_id, detected, markdown, text,
       word_count, page_word_count, extractor, created_at)
     SELECT source_id, revision, user_id, 1, '${post}', '${post}', 30, 30,
       'valise-x-embed-1', unixepoch()
       FROM sources WHERE source_id = '${sourceId}';`,
  );
  return { id: source.id, sourceId, run, title, post };
}

for (const [name, viewport] of [
  ["desktop", { width: 1280, height: 900 }],
  ["mobile", { width: 390, height: 844 }],
] as const)
  test(`the reader shows notes above a short article at ${name} width`, async ({
    page,
    request,
    baseURL,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    const item = await xShapedBookmark(request, baseURL ?? "");
    await goto(page, `/library/read/${item.sourceId}`);
    const notes = page.getByRole("region", { name: "Notes" });
    await expect(notes.getByRole("heading", { name: "Notes" })).toBeVisible();
    await expect(notes).toContainText(
      `lay the hedge in its third winter (${item.run})`,
    );
    const article = page.getByRole("region", { name: "Article text" });
    await expect(article).toContainText(item.post);
    // Notes come first: the Article body is what the owner opened it for.
    const notesBox = await notes.boundingBox();
    const articleBox = await article.boundingBox();
    expect(notesBox && articleBox && notesBox.y < articleBox.y).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`reader-notes-${name}.png`),
      fullPage: true,
    });
  });

test("a notes-only bookmark opens in the reader from its pane and says no article was saved", async ({
  page,
  request,
}) => {
  const run = crypto.randomUUID().slice(0, 8);
  const title = `Hedge laying notes ${run}`;
  const saved = await mcp<{ id: string }>(request, "save_source", {
    kind: "bookmark",
    title,
    url: `https://hedges.example/laying/${run}`,
    notes: `Lay the hedge in its third winter (${run}).`,
    tags: [],
  });
  await goto(page, `/library?details=${encodeURIComponent(saved.id)}`);
  await page
    .getByRole("dialog", { name: title })
    .getByRole("link", { name: "Open in the reader" })
    .click();
  const notes = page.getByRole("region", { name: "Notes" });
  await expect(notes).toContainText(`third winter (${run})`);
  await expect(notes).toContainText("No article text was saved for this item.");
  await expect(page.getByRole("region", { name: "Article text" })).toHaveCount(
    0,
  );
});

test("a bookmark with neither notes nor article keeps the empty state", async ({
  page,
  request,
}) => {
  const run = crypto.randomUUID().slice(0, 8);
  const saved = await mcp<{ id: string }>(request, "save_source", {
    kind: "bookmark",
    title: `Bare hedge ${run}`,
    url: `https://hedges.example/bare/${run}`,
    tags: [],
  });
  await goto(page, `/library/read/${saved.id.slice("source:".length)}`);
  await expect(page.getByRole("region", { name: "Notes" })).toHaveCount(0);
  await expect(page.getByRole("article")).toContainText(
    "No article text was saved for this item.",
  );
});
