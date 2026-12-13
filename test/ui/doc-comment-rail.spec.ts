import type { APIRequestContext, Page } from "@playwright/test";
import { expect, goto, mcp, test } from "./fixtures/session";

/**
 * The doc's comment rail, ADR-0029 amendment of 2026-12-13: anchored cards
 * level with their quotes beside the body and stacked under it, a code
 * block that stays inside its card, comments and replies sent with
 * Cmd+Enter and never reopened in the next one, text buttons with no fill,
 * and the project field every page shares.
 */

const run = Date.now().toString(36);
const PARAGRAPH =
  "The coordinator writes one row per project while sessions wait on the cache and the owner reads every plan. ";

async function railDoc(request: APIRequestContext) {
  const body = Array.from(
    { length: 24 },
    (_, i) => `Paragraph ${i + 1} opens here. ${PARAGRAPH.repeat(3)}`,
  ).join("\n\n");
  const saved = await mcp<{ id: string }>(request, "save_doc", {
    title: `Comment rail ${run} ${Math.random().toString(36).slice(2, 7)}`,
    body,
  });
  const comment = async (args: Record<string, unknown>) =>
    (
      await mcp<{ id: string }>(request, "comment_doc", {
        id: saved.id,
        ...args,
      })
    ).id;
  const code = await comment({
    quote: "Paragraph 3 opens here",
    revision: 1,
    body: "Where does this go?",
  });
  await comment({
    thread: code,
    body: [
      "Neither. `~/.zshenv` ends with:",
      "",
      "```sh",
      `[[ -o interactive ]] || setopt NO_NOMATCH # ${"x".repeat(160)}`,
      "```",
      "",
      `Checked: \`/nonexistent/${"a/".repeat(60)}*.ts\` printed nothing.`,
    ].join("\n"),
  });
  await comment({
    quote: "Paragraph 4 opens here",
    revision: 1,
    body: "Close to the one above.",
  });
  await comment({
    quote: "Paragraph 20 opens here",
    revision: 1,
    body: "Far down the page.",
  });
  await comment({ body: "On the whole doc." });
  return { id: saved.id, path: `/docs/${saved.id.slice("doc:".length)}` };
}

type Placed = { card: number; bottom: number; marker: number | null };

/** Each card's top beside its marker's, in page coordinates. */
const placement = (page: Page) =>
  page.evaluate(`Array.from(document.querySelectorAll(".doc-threads > li")).map((li) => {
    const marker = document.getElementById("marker-" + li.getAttribute("data-thread"));
    return {
      card: li.getBoundingClientRect().top + scrollY,
      bottom: li.getBoundingClientRect().bottom + scrollY,
      marker: marker ? marker.getBoundingClientRect().top + scrollY : null,
    };
  })`) as Promise<Placed[]>;

const sideways = (page: Page) =>
  page.evaluate(
    "document.documentElement.scrollWidth - document.documentElement.clientWidth",
  ) as Promise<number>;

/** How far a selector's content reaches past its box. */
const overflow = (page: Page, selector: string) =>
  page.evaluate(
    `(() => { const el = document.querySelector(${JSON.stringify(selector)}); return el.scrollWidth - el.clientWidth; })()`,
  ) as Promise<number>;

test("beside the body, each anchored card starts level with its quote, and a code block stays in its card", async ({
  page,
  request,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const doc = await railDoc(request);
  await goto(page, doc.path);
  await expect(page.getByRole("list", { name: "Comments" })).toBeVisible();

  // The rail holds its column with a 160-character line in a comment.
  expect(await overflow(page, ".doc-aside")).toBe(0);
  expect(await sideways(page)).toBe(0);

  // Whole-doc first, then the three anchored ones in document order. The
  // first and the last start within a line of their quotes; the second is
  // pushed under the long card above it rather than overlapping it.
  await expect
    .poll(async () => (await placement(page))[3]?.card ?? 0)
    .toBeGreaterThan(2000);
  const [whole, first, second, last] = await placement(page);
  expect(whole.marker).toBeNull();
  expect(Math.abs(first.card - (first.marker ?? 0))).toBeLessThan(24);
  expect(second.card).toBeGreaterThan(first.bottom);
  expect(Math.abs(last.card - (last.marker ?? 0))).toBeLessThan(24);
  await page.screenshot({
    path: testInfo.outputPath("rail-1280.png"),
    fullPage: true,
  });

  // An open reply pushes the card under it down.
  const cards = page.locator(".doc-threads > li");
  await cards.nth(1).getByRole("button", { name: "+ Reply" }).click();
  await expect
    .poll(async () => (await placement(page))[2].card)
    .toBeGreaterThan(second.card);
});

test("under the body, the cards stack and nothing scrolls sideways", async ({
  page,
  request,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const doc = await railDoc(request);
  await goto(page, doc.path);
  await expect(page.getByRole("list", { name: "Comments" })).toBeVisible();
  expect(await sideways(page)).toBe(0);
  const margins = (await page.evaluate(
    `Array.from(document.querySelectorAll(".doc-threads > li"), (li) => getComputedStyle(li).marginTop)`,
  )) as string[];
  expect(margins.every((margin) => margin === "0px")).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("rail-390.png"),
    fullPage: true,
  });
});

test("Cmd+Enter sends a comment and a reply, and the next one opens empty", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const doc = await railDoc(request);
  await goto(page, doc.path);
  const threads = page.getByRole("list", { name: "Comments" });

  await page.getByRole("link", { name: "+ Add comment" }).click();
  const modal = page.getByRole("dialog", { name: "Comment" });
  await modal.getByRole("textbox", { name: "Comment" }).fill("Sent by keys.");
  await modal.getByRole("textbox", { name: "Comment" }).press("Meta+Enter");
  await expect(modal).toHaveCount(0);
  await expect(threads).toContainText("Sent by keys.");

  await page.getByRole("link", { name: "+ Add comment" }).click();
  await expect(modal.getByRole("textbox", { name: "Comment" })).toHaveValue("");
  await modal.getByRole("button", { name: "Cancel" }).click();
  await expect(modal).toHaveCount(0);

  const card = threads.locator("> li", { hasText: "Close to the one above." });
  await card.getByRole("button", { name: "+ Reply" }).click();
  await card.getByRole("textbox", { name: "Reply" }).fill("Dropped.");
  await card.getByRole("button", { name: "Cancel" }).click();
  await card.getByRole("button", { name: "+ Reply" }).click();
  const reply = card.getByRole("textbox", { name: "Reply" });
  await expect(reply).toHaveValue("");
  await reply.fill("Replied by keys.");
  await reply.press("Control+Enter");
  await expect(card).toContainText("Replied by keys.");
  await expect(reply).toHaveCount(0);
});

test("text buttons take no fill on hover", async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const doc = await railDoc(request);
  await goto(page, doc.path);
  for (const name of ["+ Reply", "Resolve"]) {
    const button = page.getByRole("button", { name }).first();
    await button.hover();
    await expect(button).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(button).toHaveCSS("text-decoration-line", "underline");
    expect((await button.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(
      24,
    );
  }
});

test("a doc's project is the shared project field, offering the owner's projects", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const offered = `rail-offered-${run}`;
  await mcp(request, "save_doc", {
    title: `Offers its project ${run}`,
    body: "Text.",
    project: offered,
  });
  const doc = await railDoc(request);
  await goto(page, doc.path);
  const facts = page.locator(".doc-facts");
  await facts.getByRole("link", { name: "Add a project" }).click();
  const box = facts.getByRole("combobox", { name: "Project" });
  // The editor has the row's width, not a collapsed chip's.
  expect((await box.boundingBox())?.width ?? 0).toBeGreaterThan(100);
  await box.fill(offered.slice(0, -2));
  await expect(page.getByRole("option", { name: offered })).toBeVisible();
  await page.getByRole("option", { name: offered }).click();
  await facts.getByRole("button", { name: "Save" }).click();
  await expect(facts.locator(".project-chip")).toHaveText(offered);
  await page.reload();
  await expect(facts.locator(".project-chip")).toHaveText(offered);
});
