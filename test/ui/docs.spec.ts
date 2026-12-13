import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { APIRequestContext, Page } from "@playwright/test";
import { docText } from "../../app/concepts/doc-text";
import { BLOCK } from "../../app/features/library/text-quote";
import { expect, goto, mcp, test } from "./fixtures/session";

/**
 * Docs in the console, ADR-0029 "Interaction contract" and "Evidence
 * boundary": the server's text of a doc equals the page's, and a person can
 * comment on a passage, reply, resolve and reopen, edit the body, meet a
 * conflict, follow a marker, read an earlier revision, and comment without
 * scripting, at 1280 and 390 pixels.
 */

const CORPUS = join(import.meta.dirname, "fixtures", "doc-corpus");

type Saved = { id: string; revision: number };

async function saveDoc(
  request: APIRequestContext,
  title: string,
  body: string,
): Promise<{ id: string; docId: string; revision: number }> {
  const saved = await mcp<Saved>(request, "save_doc", { title, body });
  return { ...saved, docId: saved.id.slice("doc:".length) };
}

/** `indexText` over the rendered body, as the browser reads it. */
const pageText = (page: Page) =>
  page.evaluate(`(() => {
    const BLOCK = new RegExp(${JSON.stringify(BLOCK.source)});
    const root = document.querySelector("[data-doc-body]");
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        node.parentElement?.closest("[data-quote-skip]")
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    });
    const blockOf = (node) => {
      let at = node.parentNode;
      while (at && at !== root) {
        if (at.nodeType === 1 && BLOCK.test(at.tagName)) return at;
        at = at.parentNode;
      }
      return root;
    };
    let text = "";
    let block = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.data) continue;
      const owner = blockOf(node);
      if (block !== null && owner !== block && !/\\s$/.test(text)) text += "\\n";
      block = owner;
      text += node.data;
    }
    return text;
  })()`) as Promise<string>;

/** Selects `phrase` inside the doc's text, as a person would. */
async function select(page: Page, phrase: string) {
  await page.evaluate(`(() => {
    const phrase = ${JSON.stringify(phrase)};
    const body = document.querySelector("[data-doc-body]");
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

const painted = (page: Page) =>
  page.evaluate(
    `[...(CSS.highlights.get("valise-doc-quote") ?? [])].map((range) => range.toString())`,
  ) as Promise<string[]>;

/**
 * Per corpus file, passages after its hard structure (a table, a mention
 * card, raw HTML, an image, a hard break) to open threads on. The tint is
 * placed by the app's own `indexText` and `anchorQuote` in the browser, so
 * its strings equalling these quotes proves the two texts agree there.
 */
const CORPUS_QUOTES: Record<string, string[]> = {
  "01-prose.md": ["at the median", "and line two", "after two spaces"],
  "02-structure.md": ["A nested quote", "40 ms", "Closing paragraph"],
  "03-mentions-html.md": [
    "and it blocks the release",
    "A block of raw HTML",
    "then text after it",
  ],
  "04-edges.md": ["Heading right after", "second line", "a dash — here"],
};

test.describe("the server's text is the page's", () => {
  for (const file of readdirSync(CORPUS).filter((name) => name.endsWith(".md")))
    test(`docText equals indexText for ${file}`, async ({ page, request }) => {
      const todo = await mcp<{ id: string }>(request, "create_todo", {
        title: "Ship the cache",
        project: "docs-corpus",
      });
      // One per file: the store refuses a memory that repeats another, and
      // two corpus files can share a worker's store.
      const run = crypto.randomUUID().slice(0, 8);
      const memory = await mcp<{ id: string }>(request, "save_memory", {
        type: "decision",
        title: `Cache before ranking ${run}`,
        body: `The cache ships before the ranking change (${file}, ${run}).`,
        project: "docs-corpus",
        tags: ["mentions"],
      });
      const markdown = readFileSync(join(CORPUS, file), "utf8")
        .replaceAll("{{TODO}}", todo.id)
        .replaceAll("{{MEMORY}}", memory.id);
      const doc = await saveDoc(
        request,
        `Corpus ${file} ${crypto.randomUUID()}`,
        markdown,
      );
      const quotes = CORPUS_QUOTES[file] ?? [];
      for (const quote of quotes)
        await mcp(request, "comment_doc", {
          id: doc.id,
          quote,
          revision: 1,
          body: `On ${quote}`,
        });
      await goto(page, `/docs/${doc.docId}`);
      await expect(page.locator("[data-doc-body]")).toBeVisible();
      if (markdown.includes(todo.id))
        await expect(
          page.locator('[data-doc-body] .mention[data-kind="todo"]'),
        ).toContainText("Ship the cache");
      if (markdown.includes(memory.id)) {
        const cards = page.locator(
          '[data-doc-body] .mention[data-kind="memory"]',
        );
        await expect(cards).toHaveCount(2);
        await expect(cards.first()).toContainText("Cache before ranking");
        await expect(cards.first()).toContainText("decision");
        // On a doc, a card opens the item in the pane beside it.
        await expect(cards.first()).toHaveAttribute(
          "href",
          `/docs/${doc.docId}?open=${encodeURIComponent(memory.id)}`,
        );
      }
      await expect(page.locator(".doc-marker")).toHaveCount(quotes.length);
      expect(await pageText(page)).toBe(docText(markdown));
      await expect
        .poll(async () => (await painted(page)).sort())
        .toEqual([...quotes].sort());
    });
});

// A card's title is one unbreakable run; the doc narrows it to the column
// and truncates the title rather than the page scrolling sideways.
test("mention cards with long titles fit the doc at phone width", async ({
  page,
  request,
}) => {
  const run = crypto.randomUUID().slice(0, 8);
  const todo = await mcp<{ id: string }>(request, "create_todo", {
    title: `Gate hook searches on the server, once per error per session, at most three per session, and record each refusal ${run}`,
    project: `docs-fit-${run}`,
  });
  const memory = await mcp<{ id: string }>(request, "save_memory", {
    type: "decision",
    title: `Search reranks the word-search top fifty with a model chosen on price at equal recall, and memory bodies may leave Cloudflare ${run}`,
    body: "Chosen on price at equal recall.",
    project: `docs-fit-${run}`,
    tags: ["mentions"],
  });
  const doc = await saveDoc(
    request,
    `Fit ${run}`,
    `## Plan\n\n- ${todo.id}, because of ${memory.id}\n- ${memory.id}\n`,
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await goto(page, `/docs/${doc.docId}`);
  const cards = page.locator("[data-doc-body] a.mention");
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(1)).toContainText("Search reranks");
  const [scroll, client] = await page
    .locator("html")
    .evaluate((el: any) => [el.scrollWidth, el.clientWidth] as const);
  expect(scroll).toBeLessThanOrEqual(client);
});

/** About 8,000 words: 200 paragraphs, each opening with a unique phrase. */
function longBody(): string {
  const words =
    "the brief reads four tables and the coordinator writes one row per project while sessions wait on the cache and the owner reads every plan on a phone before the next session starts work on it";
  const paragraphs: string[] = [];
  for (let n = 1; n <= 200; n++) {
    if (n % 25 === 1) paragraphs.push(`## Part ${Math.ceil(n / 25)}`);
    paragraphs.push(`Paragraph ${n} opens here. ${words}. ${words}.`);
  }
  return paragraphs.join("\n\n");
}

async function longDoc(request: APIRequestContext) {
  const body = longBody();
  const title = `Long plan ${crypto.randomUUID().slice(0, 8)}`;
  const doc = await saveDoc(request, title, body);
  const threads: string[] = [];
  for (let n = 1; n <= 30; n++) {
    const opened = await mcp<{ id: string }>(request, "comment_doc", {
      id: doc.id,
      quote: `Paragraph ${n * 6} opens here`,
      body: `Question ${n} about paragraph ${n * 6}.`,
    });
    threads.push(opened.id);
  }
  // Three resolved, and two detached by a revision that drops their text.
  for (const thread of threads.slice(0, 3))
    await mcp(request, "comment_doc", { id: doc.id, thread, resolve: true });
  const revised = body
    .replace(/Paragraph 174 opens here\.[^\n]*/, "Paragraph 174 was cut.")
    .replace(/Paragraph 180 opens here\.[^\n]*/, "Paragraph 180 was cut.");
  await mcp(request, "save_doc", {
    id: doc.id,
    expected_revision: 1,
    body: revised,
    note: "Cut two paragraphs",
  });
  return { ...doc, title, revision: 2, body: revised, threads };
}

for (const [name, viewport] of [
  ["desktop", { width: 1280, height: 900 }],
  ["mobile", { width: 390, height: 844 }],
] as const)
  test(`reads, comments, replies, resolves, edits and follows history at ${name} width`, async ({
    page,
    request,
  }, testInfo) => {
    test.setTimeout(120_000);
    await page.setViewportSize(viewport);
    const doc = await longDoc(request);
    const path = `/docs/${doc.docId}`;

    // The list: waiting on you first, with its badge.
    await goto(page, "/docs");
    const waiting = page.getByRole("list", { name: "Waiting on you" });
    await expect(
      waiting.getByRole("link", { name: doc.title }).first(),
    ).toBeVisible();
    await expect(waiting).toContainText("27 waiting on you");
    await page.screenshot({
      path: testInfo.outputPath(`list-${name}.png`),
      fullPage: true,
    });

    // The doc: 27 open threads, 2 of them detached, markers on the 25 anchored.
    await goto(page, path);
    const threads = page.getByRole("list", { name: "Comments" });
    await expect(threads.locator("> li")).toHaveCount(27);
    await expect(threads.getByText("No longer in the text")).toHaveCount(2);
    await expect(page.locator(".doc-marker")).toHaveCount(25);
    // The open, anchored threads are paragraphs 24 to 168: 6 to 18 are
    // resolved, 174 and 180 detached.
    const open = Array.from(
      { length: 25 },
      (_, n) => `Paragraph ${(n + 4) * 6} opens here`,
    );
    await expect
      .poll(async () => (await painted(page)).sort())
      .toEqual([...open].sort());
    expect(await pageText(page)).toBe(docText(doc.body));
    await expect(page.getByRole("link", { name: "3 resolved" })).toBeVisible();
    // Detached threads come before the anchored ones, as fetch orders them.
    await expect(threads.locator("> li").first()).toContainText(
      "No longer in the text",
    );
    const wide = viewport.width >= 1024;
    const column = await page.locator(".doc-aside").boundingBox();
    const text = await page.locator(".doc-article").boundingBox();
    if (wide)
      expect(column?.x ?? 0).toBeGreaterThan(
        (text?.x ?? 0) + (text?.width ?? 0) - 1,
      );
    else
      expect(column?.y ?? 0).toBeGreaterThan(
        (text?.y ?? 0) + (text?.height ?? 0) - 1,
      );
    await page.screenshot({ path: testInfo.outputPath(`doc-${name}.png`) });

    // A marker leads to its card, and Show in text leads back.
    const marker = page.locator(".doc-marker").first();
    const markerTarget = await marker.getAttribute("href");
    await marker.click();
    await expect(page).toHaveURL(new RegExp(`${markerTarget}$`));
    const card = page.locator(markerTarget ?? "");
    await expect(card).toBeInViewport();
    await card.getByRole("link", { name: "Show in text" }).click();
    await expect(marker).toBeInViewport();

    // Select a passage and comment on it.
    await select(page, "Paragraph 7 opens here");
    const offer = page.getByRole("button", { name: "Comment", exact: true });
    await expect(offer).toBeVisible();
    if (!wide) await expect(page.locator(".doc-bottom-bar")).toBeVisible();
    await offer.click();
    const modal = page.getByRole("dialog", { name: "Comment" });
    await expect(modal).toBeVisible();
    await expect(modal).toContainText("Paragraph 7 opens here");
    await modal
      .getByRole("textbox", { name: "Comment" })
      .fill("Is seven right?");
    await page.screenshot({
      path: testInfo.outputPath(`comment-modal-${name}.png`),
    });
    await modal.getByRole("button", { name: "Comment" }).click();
    await expect(modal).toHaveCount(0);
    await expect(threads.locator("> li")).toHaveCount(28);
    await expect(threads).toContainText("Is seven right?");
    await expect(page.locator(".doc-marker")).toHaveCount(26);

    // Reply in place, then resolve: the card becomes a line where it was.
    const mineId = await threads
      .locator("> li", { hasText: "Is seven right?" })
      .getAttribute("id");
    const mine = page.locator(`[id="${mineId}"]`);
    await mine.getByRole("button", { name: "+ Reply" }).click();
    await mine.getByRole("textbox", { name: "Reply" }).fill("Yes, seven.");
    await mine.getByRole("button", { name: "Reply", exact: true }).click();
    await expect(mine).toContainText("Yes, seven.");
    const posted = () =>
      page.waitForResponse(
        (response) => response.request().method() === "POST" && response.ok(),
      );
    let landed = posted();
    await mine.getByRole("button", { name: "Resolve" }).click();
    await landed;
    await expect(mine).toContainText("Resolved by you");
    await expect(threads.locator("> li")).toHaveCount(28);
    landed = posted();
    await mine.getByRole("button", { name: "Reopen" }).click();
    await landed;
    await expect(mine.getByRole("button", { name: "Resolve" })).toBeVisible();

    // Edit the body so a thread detaches.
    await page.getByRole("link", { name: "✎ Edit" }).click();
    const editor = page.getByRole("textbox", { name: "Body" });
    await expect(editor).toBeVisible();
    const current = await editor.inputValue();
    await editor.fill(
      current.replace("Paragraph 30 opens here.", "Paragraph thirty begins."),
    );
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("status")).toContainText(
      "This edit took the text of 1 comment out",
    );
    await expect(threads.getByText("No longer in the text")).toHaveCount(3);

    // A conflict: an agent saves while the owner edits.
    await page.getByRole("link", { name: "✎ Edit" }).click();
    await expect(editor).toBeVisible();
    await mcp(request, "save_doc", {
      id: doc.id,
      expected_revision: 3,
      body: `${current}\n\nAn agent's line.`,
    });
    await editor.fill(`${await editor.inputValue()}\n\nThe owner's line.`);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("alert")).toContainText(
      "Revision 4 was saved while you edited. Your text is still here",
    );
    await expect(editor).toHaveValue(/The owner's line\.$/);

    // History: open revision 1 from the table.
    await goto(page, path);
    await page.getByRole("link", { name: /4 saved versions/ }).click();
    const history = page.getByRole("dialog", { name: /History of/ });
    await expect(history.getByRole("row")).toHaveCount(5);
    await history.getByRole("button", { name: "Revision 1" }).click();
    await history.getByRole("link", { name: "Open revision 1" }).click();
    await expect(page.getByRole("status")).toContainText("Revision 1 of 4");
    await expect(page.locator("[data-doc-body]")).toContainText(
      "Paragraph 174 opens here",
    );
    // The detached threads from revision 1 are marked in their place there.
    await expect(page.locator(".doc-marker")).toHaveCount(27);
  });

for (const [name, viewport] of [
  ["desktop", { width: 1280, height: 900 }],
  ["mobile", { width: 390, height: 844 }],
] as const)
  test(`a 100,000-character doc with 200 quoted threads renders, and its server time is recorded, at ${name} width`, async ({
    page,
    request,
  }, testInfo) => {
    test.setTimeout(180_000);
    await page.setViewportSize(viewport);
    const filler = "A sentence about the cache and the brief. ".repeat(11);
    const paragraphs: string[] = [];
    for (let n = 1; paragraphs.join("\n\n").length < 98_000; n++)
      paragraphs.push(`Section ${n} begins. ${filler}`);
    const body = paragraphs.join("\n\n");
    const doc = await saveDoc(
      request,
      `Big ${crypto.randomUUID().slice(0, 8)}`,
      body,
    );
    // 200 open threads is the cap; each quotes a different paragraph.
    for (let n = 1; n <= 200; n++)
      await mcp(request, "comment_doc", {
        id: doc.id,
        quote: `Section ${n} begins`,
        revision: 1,
        body: `Note ${n}`,
      });
    const times: number[] = [];
    for (let run = 0; run < 3; run++) {
      await goto(page, `/docs/${doc.docId}`);
      times.push(
        Number(await page.locator(".doc-page").getAttribute("data-server-ms")),
      );
    }
    await expect(page.locator(".doc-marker")).toHaveCount(200);
    await expect.poll(async () => (await painted(page)).length).toBe(200);
    const line = `${body.length} characters, 200 quoted threads: loader ${times.join(", ")} ms at ${name} width`;
    testInfo.annotations.push({ type: "server time", description: line });
    console.log(`docs: ${line}`);
  });

test.describe("without scripting", () => {
  test.use({ javaScriptEnabled: false });

  test("comments with a pasted quote, replies and resolves through forms", async ({
    page,
    request,
  }) => {
    const doc = await saveDoc(
      request,
      `No script ${crypto.randomUUID().slice(0, 8)}`,
      "The first paragraph names the cache.\n\nThe second paragraph names the brief.",
    );
    const path = `/docs/${doc.docId}`;
    await goto(page, path, false);
    await page.getByRole("link", { name: "+ Add comment" }).click();
    const modal = page.getByRole("dialog", { name: "Comment" });
    await modal
      .getByRole("textbox", { name: /Passage/ })
      .fill("names the brief");
    await modal.getByRole("textbox", { name: "Comment" }).fill("Which brief?");
    await modal.getByRole("button", { name: "Comment" }).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    const threads = page.getByRole("list", { name: "Comments" });
    await expect(threads).toContainText("Which brief?");
    await expect(page.locator(".doc-marker")).toHaveCount(1);

    // An ambiguous quote is refused with the modal kept.
    await page.getByRole("link", { name: "+ Add comment" }).click();
    await modal
      .getByRole("textbox", { name: /Passage/ })
      .fill("paragraph names the");
    await modal.getByRole("textbox", { name: "Comment" }).fill("Both?");
    await modal.getByRole("button", { name: "Comment" }).click();
    await expect(page.getByRole("dialog", { name: "Comment" })).toContainText(
      "This passage appears more than once. Select a longer passage.",
    );

    await goto(page, path, false);
    await threads.getByRole("link", { name: "+ Reply" }).click();
    await threads
      .getByRole("textbox", { name: "Reply" })
      .fill("The session brief.");
    await threads.getByRole("button", { name: "Reply", exact: true }).click();
    await expect(threads).toContainText("The session brief.");
    await threads.getByRole("button", { name: "Resolve" }).click();
    await expect(page.getByRole("link", { name: "1 resolved" })).toBeVisible();
  });
});
