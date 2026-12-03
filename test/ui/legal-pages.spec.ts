import type { Page } from "@playwright/test";
import { expect, goto, signedOut, test } from "./fixtures/session";

/**
 * The privacy policy, terms and support page live on getvalise.dev
 * (`LEGAL_ORIGIN` in wrangler.jsonc). The sign-in form links all three, so a
 * store reviewer or a new member finds them before signing in, at desktop
 * and phone widths and without scripting. docs/operations/legal-pages.md.
 */

test.use({ storageState: signedOut });

const LINKS = [
  ["Privacy", "https://getvalise.dev/privacy/"],
  ["Terms", "https://getvalise.dev/terms/"],
  ["Support", "https://getvalise.dev/support/"],
] as const;

async function fitsTheWidth(page: Page, at: string): Promise<void> {
  const overflow = await page.evaluate<number>(
    "document.documentElement.scrollWidth - document.documentElement.clientWidth",
  );
  expect(overflow, `${at} scrolls sideways`).toBeLessThanOrEqual(1);
}

for (const width of [1280, 390]) {
  test(`the sign-in form links the legal documents on getvalise.dev at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width > 400 ? 900 : 844 });
    await goto(page, "/login");
    const footer = page.getByRole("navigation", { name: "Legal" });
    await expect(footer.getByRole("link")).toHaveText(
      LINKS.map(([label]) => label),
    );
    for (const [label, href] of LINKS) {
      const link = footer.getByRole("link", { name: label });
      await expect(link).toHaveAttribute("href", href);
      // P10: every target is at least 24px tall.
      expect((await link.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(
        24,
      );
    }
    await fitsTheWidth(page, `/login at ${width}px`);
  });
}

test("the legal links are in the sign-in page's HTML, without scripting", async ({
  browser,
}) => {
  const context = await browser.newContext({
    javaScriptEnabled: false,
    storageState: signedOut,
  });
  try {
    const page = await context.newPage();
    const response = await page.goto("/login");
    expect(response?.status()).toBe(200);
    const html = await page.content();
    for (const [, href] of LINKS) expect(html).toContain(`href="${href}"`);
  } finally {
    await context.close();
  }
});
