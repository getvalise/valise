import { localSql } from "./fixtures/asset-processing";
import { expect, goto, mcp, test } from "./fixtures/session";

/**
 * The reader shows Valise's own copies of an article's images and asks the
 * original site for nothing. The image bytes are a double; the job that makes
 * the copies is test/d1/article-images.worker.test.ts. ADR-0015, amendment
 * of 2026-12-27.
 */

const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

for (const [name, viewport] of [
  ["desktop", { width: 1280, height: 900 }],
  ["320px", { width: 320, height: 844 }],
] as const)
  test(`the reader shows copied images in place and links the rest, at ${name}`, async ({
    page,
    baseURL,
    request,
  }) => {
    await page.setViewportSize(viewport);
    const run = crypto.randomUUID();
    const { id } = await mcp<{ id: string }>(request, "save_source", {
      kind: "bookmark",
      title: "Hedge pictures",
      url: `https://hedges.example/${run}`,
      notes: "",
      tags: [],
    });
    const sourceId = id.slice("source:".length);
    const markdown =
      "Before the hedge.\n\n![A laid hedge](https://hedges.example/laid.png)\n\nBetween them.\n\n![A drawing](https://hedges.example/plan.svg)";
    await localSql(
      baseURL!,
      `INSERT INTO source_articles (source_id, revision, user_id, detected, markdown, text,
         word_count, page_word_count, extractor, created_at)
       SELECT source_id, revision, user_id, 1, '${markdown}', 'Before the hedge.', 6, 6,
         'valise-paste-html-1', unixepoch() FROM sources WHERE source_id = '${sourceId}';`,
    );
    const outside: string[] = [];
    page.on("request", (sent) => {
      if (sent.url().includes("hedges.example")) outside.push(sent.url());
    });
    await page.route("**/files/obj_*", (route) =>
      route.fulfill({ contentType: "image/png", body: PIXEL }),
    );

    await goto(page, `/library/read/${sourceId}`);
    const text = page.getByLabel("Article text");
    await expect(
      text.getByRole("link", { name: "Image: A laid hedge" }),
    ).toBeVisible();
    await expect(page.getByText("Valise is copying the images")).toBeVisible();

    await localSql(
      baseURL!,
      `UPDATE source_article_images SET due_at = NULL, images_json =
         '[{"url":"https://hedges.example/laid.png","objectId":"obj_${run}","size":70},
           {"url":"https://hedges.example/plan.svg","refused":"not a PNG"}]'
        WHERE source_id = '${sourceId}';`,
    );
    await page.reload();
    const image = text.getByRole("img", { name: "A laid hedge" });
    await expect(image).toHaveAttribute("src", `/files/obj_${run}`);
    await expect
      .poll(() =>
        image.evaluate(
          (node) => (node as unknown as { naturalWidth: number }).naturalWidth,
        ),
      )
      .toBe(1);
    await expect(
      text.getByRole("link", { name: "Image: A drawing" }),
    ).toHaveAttribute("href", "https://hedges.example/plan.svg");
    await expect(
      page.getByText("1 of 2 images are copies Valise keeps"),
    ).toBeVisible();
    expect(outside).toEqual([]);
    expect(
      await page.evaluate(
        "document.documentElement.scrollWidth - document.documentElement.clientWidth",
      ),
    ).toBeLessThanOrEqual(1);
  });
