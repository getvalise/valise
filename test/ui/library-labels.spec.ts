import { expect, goto, mcp, test } from "./fixtures/session";

/*
 * The Library names what a reader saved, not the table it is in, and opens on
 * the list. docs/retros/2026-10-24-library.md; ADR-0015, amendment of
 * 2026-12-26.
 */
test("the Library says saved article and bookmarks, and keeps the summary budget behind its help", async ({
  page,
  request,
}) => {
  const run = `labels-${crypto.randomUUID().slice(0, 8)}`;
  const save = (kind: string, title: string) =>
    mcp(request, "save_source", {
      kind,
      title: `${title} ${run}`,
      url: `https://example.com/${kind}/${run}`,
      notes: "Kept for the argument in its second half.",
      project: run,
    });
  await save("bookmark", "A saved page");
  const article = await save("document", "A saved article");

  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await goto(page, `/library?project=${run}`);
    const tabs = page.getByRole("navigation", { name: "Library view" });
    await expect(tabs.getByRole("link")).toHaveText([
      "Bookmarks",
      "Documents",
      "Pages",
    ]);
    const rows = page.locator(".library-item");
    await expect(rows).toHaveCount(2);
    // Saved in the same second, so their order is not fixed.
    for (const label of ["Saved article", "Saved page"])
      await expect(
        rows
          .filter({ hasText: `A ${label.toLowerCase()} ${run}` })
          .locator(".pill"),
      ).toHaveText(label);

    // Spend and queue length are bookkeeping: there when asked for.
    const budget = page.getByText(/^Bookmark summaries/);
    await expect(budget).toBeHidden();
    await page.getByText("What can I search?").click();
    await expect(budget).toBeVisible();
    if (width === 390) {
      await page.getByText("What can I search?").click();
      const first = (await rows.first().boundingBox())!;
      expect(first.y).toBeLessThan(534);
    }

    await goto(
      page,
      `/library?project=${run}&details=${encodeURIComponent(article.id)}`,
    );
    await expect(
      page.getByRole("dialog").locator(".pane-heading .eyebrow"),
    ).toHaveText("Saved article");

    await goto(page, `/library?project=${run}&q=nothing-holds-this`);
    await expect(
      page.getByText("No bookmarks in this view.", { exact: false }),
    ).toBeVisible();
    await expect(budget).toBeHidden();
    await goto(page, `/library?project=${run}&archived=1`);
    await expect(
      page.getByText("No archived bookmarks in this view."),
    ).toBeVisible();
    await expect(page.getByRole("main")).not.toContainText(/\bsources?\b/i);
  }
});
