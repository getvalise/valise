import { localSql } from "./fixtures/local-d1.mjs";
import { expect, goto, mcp, mcpCall, seed, test } from "./fixtures/session";

test.beforeEach(async ({ request }) => seed(request));

/** A directory to keep the walkthrough's screenshots in, when set. */
const SHOTS = process.env.VALISE_CORE_SHOTS;

/**
 * The core memory block (ADR-0025, console contract): a project's core above
 * its list, the global one above the unfiltered list. Read in place, edited
 * in one field, created from the same editor, and refused inline over the
 * cap or after an agent changed it, with the typed text kept.
 */
test("a project's core memory is created, read, edited and refused in place", async ({
  page,
  request,
}) => {
  const project = `core-${crypto.randomUUID().slice(0, 8)}`;
  await page.setViewportSize({ width: 1280, height: 900 });
  await goto(page, `/memories?project=${project}`);
  const block = page.locator(".core-memory");
  await expect(
    block.getByRole("heading", { name: "Core memory" }),
  ).toBeVisible();
  await expect(block).toContainText("None yet");

  await block.getByRole("link", { name: "Create" }).click();
  await expect(page).toHaveURL(/[?&]core=edit/);
  // What it is for and its cap are said where it is written.
  await expect(block).toContainText(
    `What every agent session in ${project} reads before it starts.`,
  );
  await expect(block).toContainText("Up to 3,000 characters");
  const field = block.getByRole("textbox", {
    name: `Core memory for ${project}`,
  });
  await field.fill(
    "- Purpose: one queue for every agent.\n- Never deploy by hand.",
  );
  await block.getByRole("button", { name: "Create" }).click();
  await expect(block.getByRole("link", { name: "Edit" })).toBeVisible();
  await expect(block).toContainText("Purpose: one queue for every agent.");
  await expect(block).toContainText("61 of 3,000 characters");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/project-1280.png` });

  // Over the cap: refused in place, the typed text kept.
  await block.getByRole("link", { name: "Edit" }).click();
  const tooLong = `- Purpose.\n${"word ".repeat(620)}`;
  await field.fill(tooLong);
  await block.getByRole("button", { name: "Save" }).click();
  await expect(block.getByRole("alert")).toContainText(
    `The core memory for project "${project}" would be 3,110 characters; the cap is 3,000. Nothing was saved.`,
  );
  await expect(field).toHaveValue(tooLong);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/over-cap-1280.png` });

  // An agent changes it while the editor is open: refused, typed text kept.
  await goto(page, `/memories?project=${project}&core=edit`);
  const brief = await mcp<{ core: { project: { id: string } } }>(
    request,
    "get_brief",
    { project },
  );
  await mcp(request, "edit_memory", {
    id: brief.core.project.id,
    patch: [{ new_text: "- Added by an agent." }],
  });
  await field.fill("- My rewrite.");
  await block.getByRole("button", { name: "Save" }).click();
  await expect(block.getByRole("alert")).toContainText(
    "An agent changed this core memory after the page loaded; nothing was saved.",
  );
  await expect(field).toHaveValue("- My rewrite.");

  // Reloaded, the edit goes through and the block shows it.
  await goto(page, `/memories?project=${project}&core=edit`);
  await expect(field).toHaveValue(/Added by an agent\./);
  await field.fill("- Purpose: one queue.\n- Added by an agent.");
  await block.getByRole("button", { name: "Save" }).click();
  await expect(block.getByRole("link", { name: "Edit" })).toBeVisible();
  await expect(block).toContainText("Added by an agent.");
  await expect(
    block.getByRole("link", { name: "History and links" }),
  ).toHaveAttribute(
    "href",
    new RegExp(`open=${encodeURIComponent(brief.core.project.id)}`),
  );
});

test("with no global core, one line says so and the list starts above the fold", async ({
  page,
  baseURL,
}) => {
  localSql(
    baseURL!,
    "DELETE FROM memories WHERE memory_type = 'core' AND project IS NULL",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await goto(page, "/memories");
  const block = page.locator(".core-memory");
  await expect(block).toHaveText("Global core memoryNone yetCreate");
  // One line: the heading and its link share it, with no paragraph under.
  const head = (await block.getByRole("heading").boundingBox())!;
  const create = (await block.getByRole("link").boundingBox())!;
  expect(
    Math.abs(head.y + head.height / 2 - (create.y + create.height / 2)),
  ).toBeLessThanOrEqual(2);
  expect(create.height).toBeGreaterThanOrEqual(24);
  expect((await block.boundingBox())!.height).toBeLessThanOrEqual(48);
  // The first memory starts in the top half of a phone, not at y=530.
  const first = page.locator("ul.memories > li").first();
  expect((await first.boundingBox())!.y).toBeLessThan(422);
  await block.getByRole("link", { name: "Create global core memory" }).click();
  await expect(
    block.getByRole("textbox", { name: "Global core memory" }),
  ).toBeVisible();
  await expect(block).toContainText("Up to 2,000 characters");
});

test("the global core sits above the unfiltered list and fits 390px without scripts", async ({
  browser,
  baseURL,
  request,
  session,
}) => {
  // A retried run finds the global core already there; either way one exists.
  await mcpCall(request, "save_memory", {
    title: "Global core memory",
    body: "- The owner prefers plain words and short sentences.",
    type: "core",
    tags: ["core"],
  });
  const context = await browser.newContext({
    baseURL,
    javaScriptEnabled: false,
    storageState: session,
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await goto(page, "/memories", false);
  const block = page.locator(".core-memory");
  await expect(
    block.getByRole("heading", { name: "Global core memory" }),
  ).toBeVisible();
  await expect(block).toContainText("of 2,000 characters");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/global-390.png` });
  expect(
    await page.evaluate("document.documentElement.scrollWidth <= innerWidth"),
  ).toBe(true);
  await block.getByRole("link", { name: "Edit" }).click();
  await expect(page).toHaveURL(/[?&]core=edit/);
  await expect(
    block.getByRole("textbox", { name: "Global core memory" }),
  ).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/global-edit-390.png` });
  expect(
    await page.evaluate("document.documentElement.scrollWidth <= innerWidth"),
  ).toBe(true);
  await context.close();
});
