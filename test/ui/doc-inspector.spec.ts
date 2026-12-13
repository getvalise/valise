import type { APIRequestContext, Page } from "@playwright/test";
import { expect, goto, mcp, test } from "./fixtures/session";

/**
 * The pane beside a doc, ADR-0029 amendment of 2026-12-13: a to-do or
 * memory card on a doc opens the item beside it, the doc stays, and the
 * clicked card does not move.
 */

async function seed(request: APIRequestContext) {
  const tag = crypto.randomUUID().slice(0, 8);
  const memory = await mcp<{ id: string }>(request, "save_memory", {
    type: "decision",
    title: `Warm the inspector store nightly ${tag}`,
    body: `Inspector fixture ${tag}: warm the store at 03:00 so the first read after midnight is fast.`,
    project: "inspector",
    tags: ["inspector"],
  });
  const todo = await mcp<{ id: string }>(request, "create_todo", {
    title: `Ship the cache ${tag}`,
    body: `Done when the cache serves the brief.\n\nWhy: ${memory.id}`,
    project: "inspector",
    tags: ["cache"],
    refs: [{ kind: "file", value: "app/cache.ts" }],
  });
  await mcp(request, "comment_todo", {
    id: todo.id,
    body: "Measured: the brief reads in 40 ms from the cache.",
    summary: "The cache serves the brief in 40 ms.",
  });
  const filler = Array.from(
    { length: 14 },
    (_, n) =>
      `Paragraph ${n + 1} says where the work stands, at enough length to wrap across two lines of the reading column.`,
  );
  const body = [
    "## Current state",
    ...filler.slice(0, 7),
    `The work is tracked in ${todo.id} and rests on ${memory.id}.`,
    ...filler.slice(7),
  ].join("\n\n");
  const doc = await mcp<{ id: string }>(request, "save_doc", {
    title: `Inspector ${tag}`,
    body,
    refs: [{ kind: "todo", value: todo.id }],
  });
  await mcp(request, "comment_doc", {
    id: doc.id,
    quote: "Paragraph 3 says where the work stands",
    body: `Is this still true? See ${memory.id}.`,
  });
  return {
    path: `/docs/${doc.id.slice("doc:".length)}`,
    todo: todo.id,
    memory: memory.id,
    todoTitle: `Ship the cache ${tag}`,
    memoryTitle: `Warm the inspector store nightly ${tag}`,
  };
}

const box = (page: Page, selector: string) =>
  page.evaluate(
    `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width }; })()`,
  ) as Promise<{
    top: number;
    bottom: number;
    left: number;
    right: number;
    width: number;
  }>;

type Seeded = Awaited<ReturnType<typeof seed>>;

/**
 * The card is where it was clicked, or, when the page cannot scroll that
 * far (a first thread moved under the body, near the page's end), the page
 * is scrolled to its end and the card is in view.
 */
async function expectHeld(page: Page, selector: string, before: number) {
  const now = await box(page, selector);
  const end = (await page.evaluate(
    "scrollY + innerHeight >= document.documentElement.scrollHeight - 1",
  )) as boolean;
  if (Math.abs(now.top - before) < 1) return;
  expect(end, `moved ${now.top - before}px with room to scroll`).toBe(true);
  await expect(page.locator(selector)).toBeInViewport();
}

const BODY_TODO = ".doc-body a.mention[data-kind=todo]";
const REF_TODO = ".doc-refs a.mention[data-kind=todo]";
const THREAD_MEMORY = ".doc-aside a.mention[data-kind=memory]";

/** The doc route's loader, as a client navigation asks for it. */
function docLoads(page: Page, seeded: Seeded) {
  const seen: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    // Single fetch names the routes it asks for; the root's own loader
    // revalidates on every navigation and is not the doc's.
    const routes = url.searchParams.get("_routes")?.split(",") ?? ["all"];
    if (
      url.pathname === `${seeded.path}.data` &&
      routes.some((route) => route !== "root")
    )
      seen.push(url.search);
  });
  return seen;
}

test("at 1280 a card opens beside the doc, holds its place, and closes", async ({
  page,
  request,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const seeded = await seed(request);
  await goto(page, seeded.path);
  const loads = docLoads(page, seeded);
  const pane = page.getByRole("dialog", { name: seeded.todoTitle });

  // Closed: the threads sit beside the body, as before.
  const article = await box(page, ".doc-article");
  expect((await box(page, ".doc-aside")).left).toBeGreaterThan(
    article.right - 1,
  );

  await expect(page.locator(BODY_TODO)).toContainText(seeded.todoTitle);
  await expect(page.locator(REF_TODO)).toContainText(seeded.todoTitle);
  await page.screenshot({ path: testInfo.outputPath("doc-closed-1280.png") });
  const before = (await box(page, BODY_TODO)).top;
  await page.locator(BODY_TODO).click();
  await expect(pane).toBeVisible();
  await expect(page).toHaveURL(
    new RegExp(`\\?open=${encodeURIComponent(seeded.todo)}$`),
  );
  await expect(pane).toContainText("The cache serves the brief in 40 ms.");
  await expect(pane).toContainText("Done when the cache serves the brief.");
  await expect(pane).toContainText("app/cache.ts");
  await expect(
    pane.getByRole("link", { name: "Open in To-dos" }),
  ).toHaveAttribute("href", `/todos?open=${encodeURIComponent(seeded.todo)}`);
  expect(Math.abs((await box(page, BODY_TODO)).top - before)).toBeLessThan(1);
  // The page gave the pane its width, so the threads went under the body.
  const narrowed = await box(page, ".doc-article");
  expect((await box(page, ".doc-aside")).top).toBeGreaterThan(
    narrowed.bottom - 1,
  );
  await page.screenshot({
    path: testInfo.outputPath("todo-pane-1280.png"),
  });

  // Text selected in the pane is not a quote: no Comment button.
  await page.evaluate(`(() => {
    const prose = document.querySelector(".doc-inspector .prose p");
    const range = document.createRange();
    range.selectNodeContents(prose);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  })()`);
  await page.waitForTimeout(100);
  await expect(page.getByRole("button", { name: "Comment" })).toHaveCount(0);

  // A card in the pane replaces what the pane shows.
  await pane.locator("a.mention[data-kind=memory]").click();
  const memoryPane = page.getByRole("dialog", { name: seeded.memoryTitle });
  await expect(memoryPane).toBeVisible();
  await expect(memoryPane).toContainText("warm the store at 03:00");
  await expect(
    memoryPane.getByRole("link", { name: "Open in Memories" }),
  ).toBeVisible();

  // Escape closes it, and the card is where it was clicked.
  await page.keyboard.press("Escape");
  await expect(memoryPane).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`${seeded.path}$`));
  expect(Math.abs((await box(page, BODY_TODO)).top - before)).toBeLessThan(1);
  expect((await box(page, ".doc-aside")).left).toBeGreaterThan(
    article.right - 1,
  );

  // A ref opens the same pane; Close shuts it.
  await page.locator(REF_TODO).click();
  await expect(pane).toBeVisible();
  await pane.getByRole("button", { name: "Close" }).click();
  await expect(pane).toBeHidden();

  // A card in a thread comment, which the narrower page moves under the
  // body, stays at the offset it was clicked at.
  const threadBefore = (await box(page, THREAD_MEMORY)).top;
  await page.locator(THREAD_MEMORY).click();
  await expect(memoryPane).toBeVisible();
  await expectHeld(page, THREAD_MEMORY, threadBefore);
  await page.screenshot({
    path: testInfo.outputPath("memory-pane-from-thread-1280.png"),
  });
  await page.keyboard.press("Escape");
  await expect(memoryPane).toBeHidden();
  await expectHeld(page, THREAD_MEMORY, threadBefore);

  // None of it ran the doc's loader.
  expect(loads).toEqual([]);

  // A reload keeps the pane open, from the doc's loader.
  await goto(page, `${seeded.path}?open=${encodeURIComponent(seeded.todo)}`);
  await expect(pane).toBeVisible();
  await expect(pane).toContainText("The cache serves the brief in 40 ms.");
  // A marker still leads to its thread with the pane open.
  await page.locator(".doc-marker").first().click();
  await expect(page.locator(".doc-thread").first()).toBeInViewport();
  await expect(pane).toBeVisible();
});

test("at 1600 the threads stay beside the body with the pane open", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const seeded = await seed(request);
  await goto(page, seeded.path);
  await page.locator(BODY_TODO).click();
  await expect(
    page.getByRole("dialog", { name: seeded.todoTitle }),
  ).toBeVisible();
  const article = await box(page, ".doc-article");
  expect((await box(page, ".doc-aside")).left).toBeGreaterThan(
    article.right - 1,
  );
});

test("at 390 a card opens the sheet and stays above it", async ({
  page,
  request,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const seeded = await seed(request);
  await goto(page, seeded.path);
  await expect(page.locator(BODY_TODO)).toContainText(seeded.todoTitle);
  // Low on the screen, where the sheet would cover it.
  await page.evaluate(`(() => {
    const card = document.querySelector(${JSON.stringify(BODY_TODO)});
    scrollBy(0, card.getBoundingClientRect().top - innerHeight + 80);
  })()`);
  await page.locator(BODY_TODO).click();
  const pane = page.getByRole("dialog", { name: seeded.todoTitle });
  await expect(pane).toBeVisible();
  await expect(pane).toHaveAttribute("data-sheet-height", "half");
  await expect(pane).toContainText("The cache serves the brief in 40 ms.");
  const sheet = await box(page, "dialog.modal-pane");
  expect((await box(page, BODY_TODO)).bottom).toBeLessThan(sheet.top + 1);
  await page.screenshot({ path: testInfo.outputPath("todo-sheet-390.png") });
  await pane.getByRole("button", { name: "Close" }).click();
  await expect(pane).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`${seeded.path}$`));
});

test("an id that is gone opens a pane that says so; a malformed one opens nothing", async ({
  page,
  request,
}) => {
  const seeded = await seed(request);
  const gone = `todo:tdo_${crypto.randomUUID()}`;
  await goto(page, `${seeded.path}?open=${encodeURIComponent(gone)}`);
  await expect(page.locator("dialog.modal-pane")).toContainText(
    "This to-do is not in your Valise. It may have been deleted.",
  );
  await expect(page.locator(".doc-title")).toBeVisible();
  await goto(page, `${seeded.path}?open=todo:nonsense`);
  await expect(page.locator("dialog.modal-pane")).toHaveCount(0);
  await expect(page.locator(".doc-title")).toBeVisible();
});

test.describe("without scripting", () => {
  test.use({ javaScriptEnabled: false });

  test("a card is a link to the pane, and Close is a link back", async ({
    page,
    request,
  }) => {
    const seeded = await seed(request);
    await goto(page, seeded.path, false);
    await page.locator(BODY_TODO).click();
    await expect(page).toHaveURL(
      new RegExp(`\\?open=${encodeURIComponent(seeded.todo)}$`),
    );
    const pane = page.getByRole("dialog", { name: seeded.todoTitle });
    await expect(pane).toContainText("The cache serves the brief in 40 ms.");
    await pane.getByRole("link", { name: "Close" }).click();
    await expect(page).toHaveURL(new RegExp(`${seeded.path}$`));
    await expect(page.locator("dialog.modal-pane")).toHaveCount(0);
  });
});
