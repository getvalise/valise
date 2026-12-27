import type { Page } from "@playwright/test";
import { localSql } from "./fixtures/asset-processing";
import { expect, goto, mcp, test } from "./fixtures/session";

/**
 * Highlighting in the reader: select a passage, choose Highlight, and it is
 * painted on the text and listed under it with a note, Remove and Restore.
 * Synthetic articles at desktop and phone widths, and the list with
 * scripting off. ADR-0015, amendment of 2026-12-03.
 */

const PARAGRAPHS = [
  "Hawthorn hedges shelter bumblebees early in spring, before the meadows flower.",
  "Blackthorn flowers first, white on bare wood, and the queens feed on it in March.",
  "A hedge laid in its third winter thickens at the base and keeps livestock in.",
];

async function article(
  request: Parameters<typeof mcp>[0],
  baseURL: string,
  notes = "",
) {
  const run = crypto.randomUUID().slice(0, 8);
  const title = `Hedge laying ${run}`;
  const source = await mcp<{ id: string }>(request, "save_source", {
    kind: "bookmark",
    title,
    url: `https://hedges.example/laying/${run}`,
    notes,
    tags: [],
  });
  const sourceId = source.id.slice("source:".length);
  const markdown = PARAGRAPHS.join("\n\n").replaceAll("'", "''");
  await localSql(
    baseURL,
    `INSERT INTO source_articles (source_id, revision, user_id, detected, markdown, text,
       word_count, page_word_count, extractor, site_name, created_at)
     SELECT source_id, revision, user_id, 1, '${markdown}', '${markdown}',
       44, 60, 'defuddle-0.19', 'Hedge Notes', unixepoch()
       FROM sources WHERE source_id = '${sourceId}';`,
  );
  return { id: source.id, sourceId, title };
}

/** Selects `phrase` inside the reader's article text, as a person would. */
async function select(page: Page, phrase: string) {
  await page.evaluate(`(() => {
    const phrase = ${JSON.stringify(phrase)};
    const body = document.querySelector('[aria-label="Article text"]');
    if (!body) throw new Error("no article text");
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.data.indexOf(phrase);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + phrase.length);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      return;
    }
    throw new Error("no text " + phrase);
  })()`);
}

/** The text of each range painted under a highlight name. */
const paintedAs = (page: Page, name: string) =>
  page.evaluate(
    `[...(CSS.highlights.get(${JSON.stringify(name)}) ?? [])].map((range) => range.toString())`,
  ) as Promise<string[]>;
const painted = (page: Page) => paintedAs(page, "valise-highlight");

const list = (page: Page) => page.getByRole("list", { name: "Highlights" });

for (const [name, viewport] of [
  ["desktop", { width: 1280, height: 900 }],
  ["mobile", { width: 390, height: 844 }],
] as const)
  test(`highlights a passage, adds a note, removes and restores it, at ${name} width`, async ({
    page,
    request,
    baseURL,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    const item = await article(request, baseURL ?? "");
    await goto(page, `/library/read/${item.sourceId}`);
    await expect(
      page.getByRole("region", { name: "Article text" }),
    ).toBeVisible();
    await expect(page.locator(".reader-highlights")).toContainText(
      "None yet. Select a passage",
    );

    await select(page, "Blackthorn flowers first");
    const offer = page.getByRole("button", { name: "Highlight", exact: true });
    await expect(offer).toBeVisible();
    // The button sits under the selection, inside the column.
    const box = await offer.boundingBox();
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(
      viewport.width,
    );
    await page.screenshot({
      path: testInfo.outputPath(`offer-${name}.png`),
    });
    const saved = page.waitForResponse(
      (response) => response.request().method() === "POST" && response.ok(),
    );
    await offer.click();
    // Painted on the click, before the save lands (P11).
    await expect
      .poll(() => painted(page))
      .toEqual(["Blackthorn flowers first"]);
    await saved;
    await expect(list(page).locator("li")).toHaveCount(1);
    await expect(list(page)).toContainText("Blackthorn flowers first");
    await expect(offer).toHaveCount(0);

    // It survives a reload, painted and listed.
    await page.reload();
    await expect
      .poll(() => painted(page))
      .toEqual(["Blackthorn flowers first"]);

    // A note, in the row's own place.
    await list(page).getByRole("link", { name: "Add note" }).click();
    await list(page).getByRole("textbox", { name: "Note" }).fill("queens feed");
    const noted = page.waitForResponse(
      (response) => response.request().method() === "POST" && response.ok(),
    );
    await list(page).getByRole("button", { name: "Save" }).click();
    // The note paints on the click (P11); reload only once the write landed.
    await expect(list(page)).toContainText("queens feed");
    await noted;
    await page.reload();
    await expect(list(page)).toContainText("queens feed");
    await page.screenshot({
      path: testInfo.outputPath(`listed-${name}.png`),
      fullPage: true,
    });

    // Remove leaves the row with Restore in the same place (P12).
    await list(page).getByRole("button", { name: "Remove" }).click();
    await expect(
      list(page).getByRole("button", { name: "Restore" }),
    ).toBeVisible();
    await expect.poll(() => painted(page)).toEqual([]);
    await list(page).getByRole("button", { name: "Restore" }).click();
    await expect(
      list(page).getByRole("button", { name: "Remove" }),
    ).toBeVisible();
    await expect
      .poll(() => painted(page))
      .toEqual(["Blackthorn flowers first"]);

    // Search finds the item by the passage.
    const found = await mcp<{ results: { id: string }[] }>(request, "search", {
      query: "queens feed",
      type: "source",
    });
    expect(found.results.map((hit) => hit.id)).toContain(item.id);
  });

test("a selection outside the text offers nothing, and a passage that left the text says so", async ({
  page,
  request,
  baseURL,
}) => {
  const item = await article(request, baseURL ?? "");
  await mcp(request, "save_source", {
    id: item.id,
    highlights: [
      { quote: "A sentence the article never had." },
      { quote: "keeps livestock in", prefix: "thickens at the base and " },
    ],
  });
  await goto(page, `/library/read/${item.sourceId}`);
  await expect.poll(() => painted(page)).toEqual(["keeps livestock in"]);
  const missing = list(page).locator("li", {
    hasText: "A sentence the article never had.",
  });
  await expect(missing).toContainText("Not found in the current text");
  await page.evaluate(`(() => {
    const range = document.createRange();
    range.selectNodeContents(document.getElementById("reader-title"));
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  })()`);
  await page.waitForTimeout(100);
  await expect(
    page.getByRole("button", { name: "Highlight", exact: true }),
  ).toHaveCount(0);
});

test("a link to a passage marks it in the text", async ({
  page,
  request,
  baseURL,
}) => {
  const item = await article(request, baseURL ?? "");
  const saved = await mcp<{ highlights: { id: string }[] }>(
    request,
    "save_source",
    { id: item.id, highlights: [{ quote: "keeps livestock in" }] },
  );
  await goto(page, `/library/read/${item.sourceId}#${saved.highlights[0].id}`);
  await expect
    .poll(() => paintedAs(page, "valise-highlight-active"))
    .toEqual(["keeps livestock in"]);
});

test.describe("with scripting off", () => {
  test.use({ javaScriptEnabled: false });
  test("lists highlights, edits a note and removes one through form posts", async ({
    page,
    request,
    baseURL,
  }) => {
    const item = await article(request, baseURL ?? "");
    await mcp(request, "save_source", {
      id: item.id,
      highlights: [{ quote: "Blackthorn flowers first" }],
    });
    await page.goto(`/library/read/${item.sourceId}`);
    await expect(list(page)).toContainText("Blackthorn flowers first");
    await list(page).getByRole("link", { name: "Add note" }).click();
    await list(page).getByRole("textbox", { name: "Note" }).fill("March");
    await list(page).getByRole("button", { name: "Save" }).click();
    await expect(list(page)).toContainText("March");
    await list(page).getByRole("button", { name: "Remove" }).click();
    await expect(
      list(page).getByRole("button", { name: "Restore" }),
    ).toBeVisible();
  });
});

test("the Library pane lists highlights that open the passage in the reader, and the card counts them", async ({
  page,
  request,
  baseURL,
}) => {
  const item = await article(request, baseURL ?? "");
  const saved = await mcp<{ highlights: { id: string }[] }>(
    request,
    "save_source",
    {
      id: item.id,
      highlights: [
        { quote: "Blackthorn flowers first", note: "early nectar" },
        { quote: "keeps livestock in" },
      ],
    },
  );
  await goto(page, `/library?details=${encodeURIComponent(item.id)}`);
  const pane = page.getByRole("dialog", { name: item.title });
  const listed = pane.getByRole("list", { name: "Highlights" });
  await expect(listed.locator("li")).toHaveCount(2);
  await expect(listed).toContainText("early nectar");
  const row = page.locator(".library-item", {
    has: page.locator(`input[name="id"][value="${item.id}"]`),
  });
  await expect(row.locator(".library-byline")).toContainText("2 highlights");
  await listed.getByRole("link", { name: "keeps livestock in" }).click();
  await expect(page).toHaveURL(
    new RegExp(`/library/read/${item.sourceId}#${saved.highlights[1].id}$`),
  );
  await expect
    .poll(() => paintedAs(page, "valise-highlight-active"))
    .toEqual(["keeps livestock in"]);
});

test("a page shared from a phone reads one paragraph per line, and an older highlight across two still paints", async ({
  page,
  baseURL,
  request,
}) => {
  const item = await article(request, baseURL!);
  const lines = PARAGRAPHS.join("\n").replaceAll("'", "''");
  // As the Shortcut's saves are stored, with a highlight made when the lines
  // ran together as one paragraph.
  await localSql(
    baseURL!,
    `UPDATE source_articles SET markdown = '${lines}', text = '${lines}',
       extractor = 'valise-paste-1' WHERE source_id = '${item.sourceId}';
     INSERT INTO source_highlights (highlight_id, source_id, user_id, quote, prefix, suffix,
       note, source_agent, source_client, created_at, updated_at)
     SELECT 'hl_${crypto.randomUUID()}', source_id, user_id,
       'before the meadows flower. Blackthorn flowers first', 'early in spring, ',
       ', white on bare wood', '', 'test', 'test', unixepoch(), unixepoch()
       FROM sources WHERE source_id = '${item.sourceId}';`,
  );
  await goto(page, `/library/read/${item.sourceId}`);
  await expect(page.getByLabel("Article text").locator("p")).toHaveText(
    PARAGRAPHS,
  );
  await expect
    .poll(async () => (await painted(page)).join("").replace(/\s+/g, " "))
    .toBe("before the meadows flower. Blackthorn flowers first");
});
