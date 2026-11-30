import type { Page } from "@playwright/test";
import { localSql } from "./fixtures/local-d1.mjs";
import { expect, goto, test } from "./fixtures/session";

/*
 * Proposing the standard handoff entry from /hooks (ADR-0023, amendment of
 * 2026-11-30): one form, which lands on the entry's review. Approving it is
 * the passkey flow test/ui/hook-approval.spec.ts walks.
 */

function reset(baseURL: string) {
  localSql(
    baseURL,
    `DELETE FROM hook_runs; DELETE FROM hook_runnable_decisions;
     DELETE FROM hook_runnable_versions; DELETE FROM hook_runnables;`,
  );
}

async function noSideScroll(page: Page) {
  expect(
    await page.evaluate(
      "document.documentElement.scrollWidth <= document.documentElement.clientWidth",
    ),
  ).toBe(true);
}

async function proposeAndReview(page: Page, scripting: boolean) {
  await goto(page, "/hooks", scripting);
  const offer = page.getByRole("button", {
    name: "Propose the standard handoff hook",
  });
  await expect(offer).toBeVisible();
  await offer.click();
  await expect(page).toHaveURL(/\/hooks\?runnable=handoff$/);
  await expect(page.getByText("Waiting for your approval")).toBeVisible();
  await expect(page.getByText('["node","./handoff.mjs"]')).toBeVisible();
  await expect(
    page.getByText(
      "changed_since_last_run, git_repo_only, min_context_tokens 120000",
    ),
  ).toBeVisible();
  await expect(page.locator("pre.hook-file")).toContainText(
    "Valise's standard handoff hook",
  );
  await expect(
    page.getByText("Version", { exact: false }).first(),
  ).toContainText("proposed by");
}

for (const width of [1280, 390]) {
  test(`proposes the standard handoff hook and opens its review at ${width}px`, async ({
    page,
    baseURL,
  }, testInfo) => {
    if (!baseURL) throw new Error("no baseURL");
    reset(baseURL);
    await page.setViewportSize({ width, height: 900 });
    await goto(page, "/hooks");
    await page.screenshot({
      path: testInfo.outputPath(`hooks-offer-${width}.png`),
      fullPage: true,
    });
    await proposeAndReview(page, true);
    await noSideScroll(page);
    await page.screenshot({
      path: testInfo.outputPath(`handoff-review-${width}.png`),
      fullPage: true,
    });
    // Once an entry is named handoff, the offer is gone.
    await goto(page, "/hooks");
    await expect(
      page.getByRole("button", { name: "Propose the standard handoff hook" }),
    ).toHaveCount(0);
    await expect(page.getByRole("link", { name: "handoff" })).toBeVisible();
  });
}

test.describe("with scripting off", () => {
  test.use({ javaScriptEnabled: false });

  test("the offer is a plain form", async ({ page, baseURL }) => {
    if (!baseURL) throw new Error("no baseURL");
    reset(baseURL);
    await proposeAndReview(page, false);
  });
});

for (const width of [1280, 390]) {
  test(`proposes the transcript upload pair from the standard hooks at ${width}px`, async ({
    page,
    baseURL,
  }, testInfo) => {
    if (!baseURL) throw new Error("no baseURL");
    reset(baseURL);
    await page.setViewportSize({ width, height: 900 });
    await goto(page, "/hooks");
    await expect(
      page.getByRole("heading", { name: "Standard hooks" }),
    ).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath(`standard-hooks-${width}.png`),
      fullPage: true,
    });
    await page
      .getByRole("button", { name: "Propose the transcript upload hooks" })
      .click();
    await expect(page).toHaveURL(/\/hooks\?runnable=transcript-upload$/);
    await expect(page.getByText("Waiting for your approval")).toBeVisible();
    await expect(
      page.getByText('["node","./transcript-upload.mjs"]'),
    ).toBeVisible();
    await expect(page.locator("pre.hook-file")).toContainText(
      "Generated from app/hooks/standard/transcript-upload.src.mjs",
    );
    await noSideScroll(page);
    await page.screenshot({
      path: testInfo.outputPath(`upload-review-${width}.png`),
      fullPage: true,
    });
    await goto(page, "/hooks");
    for (const name of ["transcript-upload", "transcript-upload-end"])
      await expect(page.getByRole("link", { name, exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Propose the transcript upload hooks" }),
    ).toHaveCount(0);
    // The handoff offer stays, since no entry is named handoff.
    await expect(
      page.getByRole("button", { name: "Propose the standard handoff hook" }),
    ).toBeVisible();
  });
}
