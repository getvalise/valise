import { readFile } from "node:fs/promises";
import { build } from "esbuild";
import { expect, test } from "./fixtures/session";

/**
 * On an X post's page the extension saves the post as the article whatever
 * its length, leaves other people's replies out, and finds the X Article
 * the post links. ADR-0015, amendment of 2026-12-03. The page is an
 * X-shaped fixture routed at x.com; no live X page is read.
 */

const fixture = new URL("./fixtures/x-post-capture.html", import.meta.url);
let extractor = "";

test.beforeAll(async () => {
  const bundled = await build({
    stdin: {
      contents:
        'import { extractArticle } from "./extract.mjs"; globalThis.valiseExtractArticle = extractArticle;',
      resolveDir: new URL("../../clients/chrome-extension/", import.meta.url)
        .pathname,
    },
    bundle: true,
    format: "iife",
    platform: "browser",
    write: false,
  });
  extractor = bundled.outputFiles[0].text;
});

type Extracted =
  import("../../clients/chrome-extension/capture.mjs").ExtractedArticle;

async function extractAt(page: import("@playwright/test").Page, url: string) {
  const html = await readFile(fixture, "utf8");
  await page.route(`${new URL(url).origin}/**`, (route) =>
    route.fulfill({ contentType: "text/html; charset=utf-8", body: html }),
  );
  await page.goto(url);
  await page.addScriptTag({ content: extractor });
  return (await page.evaluate(
    "globalThis.valiseExtractArticle()",
  )) as Extracted;
}

test("an X post is the article at any length, without replies, and names the Article it links", async ({
  page,
}) => {
  const article = await extractAt(
    page,
    "https://x.com/wrenhalvorsen/status/1900000000000000001",
  );
  expect(article.detected).toBe(true);
  expect(article.wordCount).toBeLessThan(150);
  expect(article.text).toContain("The harbour survey is out.");
  expect(article.text).not.toContain("Brightwater reply marker");
  expect(article.authors.join(" ")).toContain("wrenhalvorsen");
  expect(article.xArticleUrl).toBe(
    "https://x.com/wrenhalvorsen/article/1900000000000000002",
  );
});

test("the same page anywhere else keeps the 150-word floor", async ({
  page,
}) => {
  const article = await extractAt(
    page,
    "https://capture.example.org/wrenhalvorsen/status/1900000000000000001",
  );
  expect(article.detected).toBe(false);
  expect(article.xArticleUrl ?? null).toBeNull();
});
