import { addDocuments, closeAddDialog, itemDetails } from "./fixtures/library";
import { expect, goto, test } from "./fixtures/session";

/**
 * Pages, ADR-0026: an HTML file in Library becomes a page from one
 * three-way control. Private opens for the owner through a signed view;
 * Public opens for anyone with the link; Off takes the link down.
 */

const HTML = `<!doctype html><title>Room</title><body><h1>Room model</h1>
<script>document.body.insertAdjacentHTML("beforeend", '<p id="made">Made by a script</p>');
let stored = "none"; try { localStorage.setItem("k", "v"); stored = "yes"; } catch { stored = "blocked"; }
document.body.insertAdjacentHTML("beforeend", '<p id="storage">' + stored + "</p>");</script>`;

test("an HTML file becomes a private page, then a public one, and Off takes it down", async ({
  page,
  browser,
}, testInfo) => {
  await goto(page, "/library?view=documents");
  const upload = await addDocuments(page);
  const title = `Room page ${crypto.randomUUID()}`;
  await upload.getByLabel(/^File, up to/).setInputFiles({
    name: "room.html",
    mimeType: "text/html",
    buffer: Buffer.from(HTML),
  });
  await upload.getByLabel("Title", { exact: true }).fill(title);
  await upload.getByRole("button", { name: "Upload", exact: true }).click();
  await closeAddDialog(page);
  const row = page.locator(".library-item", {
    has: page.getByRole("heading", { name: title, exact: true }),
  });
  await itemDetails(row);

  // Default view: Off, with what each choice means.
  const control = page.getByRole("group", { name: `Page for ${title}` });
  const choice = (name: string) =>
    control.getByRole("button", { name, exact: true });
  await expect(choice("Off")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".library-page")).toContainText(
    "Public opens for anyone with the link",
  );
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(control).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath(`page-default-${width}.png`),
    });
  }
  await page.setViewportSize({ width: 1280, height: 900 });

  // Primary action: Private publishes at once.
  await choice("Private").click();
  await expect(choice("Private")).toHaveAttribute("aria-pressed", "true");
  await expect(row.locator(".library-page-badge")).toHaveText("Private page");
  await expect(page.locator(".library-page")).toContainText(
    "Only you, signed in.",
  );
  const [privateView] = await Promise.all([
    page.waitForEvent("popup"),
    page
      .locator(".library-page")
      .getByRole("link", { name: "Open page", exact: true })
      .click(),
  ]);
  await expect(privateView.locator("#made")).toHaveText("Made by a script");
  // The sandbox gives the page an opaque origin: no storage, no cookies.
  await expect(privateView.locator("#storage")).toHaveText("blocked");
  expect(privateView.url()).toMatch(/\/v\/pg_[0-9a-f-]{36}\/\d+\/[\w-]{43}\/$/);
  await privateView.close();

  // Public shows the link, opened here by a browser with no session.
  await choice("Public").click();
  await expect(choice("Public")).toHaveAttribute("aria-pressed", "true");
  await expect(row.locator(".library-page-badge")).toHaveText("Public page");
  const link = (await page.locator(".library-page-url").textContent()) ?? "";
  expect(link).toMatch(/\/p\/[\w-]{22}\/$/);
  await page.screenshot({ path: testInfo.outputPath("page-public-1280.png") });
  const stranger = await browser.newContext();
  const visitor = await stranger.newPage();
  await visitor.goto(link);
  await expect(visitor.locator("#made")).toHaveText("Made by a script");

  // Reversal is the same control: Off takes the link down.
  await choice("Off").click();
  await expect(choice("Off")).toHaveAttribute("aria-pressed", "true");
  await expect(row.locator(".library-page-badge")).toHaveCount(0);
  const gone = await visitor.goto(link);
  expect(gone?.status()).toBe(404);
  await stranger.close();
});
