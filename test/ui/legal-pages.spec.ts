import type { Page } from "@playwright/test";
import { expect, goto, signedOut, test } from "./fixtures/session";

/**
 * /privacy, /terms and /support are what the Chrome Web Store, Anthropic's
 * directory and OpenAI's directory link to, so a reviewer must reach them
 * signed out, from the sign-in form, at desktop and phone widths, with or
 * without scripting. docs/operations/legal-pages.md.
 */

test.use({ storageState: signedOut });

const LIMITED_USE =
  "The use of information received from Google APIs will adhere to the Chrome Web Store User Data Policy, including the Limited Use requirements.";

const PAGES = [
  { path: "/privacy", title: "Privacy policy" },
  { path: "/terms", title: "Terms of service" },
  { path: "/support", title: "Support" },
] as const;

async function fitsTheWidth(page: Page, at: string): Promise<void> {
  const overflow = await page.evaluate<number>(
    "document.documentElement.scrollWidth - document.documentElement.clientWidth",
  );
  expect(overflow, `${at} scrolls sideways`).toBeLessThanOrEqual(1);
}

for (const width of [1280, 390]) {
  test(`a signed-out reader opens each legal page from the sign-in form at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width > 400 ? 900 : 844 });
    await goto(page, "/login");
    const footer = page.getByRole("navigation", { name: "Legal" });
    await expect(footer.getByRole("link")).toHaveText([
      "Privacy",
      "Terms",
      "Support",
    ]);

    for (const { path, title } of PAGES) {
      await goto(page, "/login");
      await footer.getByRole("link", { name: title.split(" ")[0] }).click();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
      await expect(page).toHaveTitle(`${title} · Valise`);
      // The page names itself in its own footer, and links the other two.
      await expect(
        page
          .getByRole("navigation", { name: "Legal" })
          .locator('[aria-current="page"]'),
      ).toHaveText(title.split(" ")[0]);
      await fitsTheWidth(page, `${path} at ${width}px`);
    }

    await goto(page, "/privacy");
    await expect(page.getByText(LIMITED_USE)).toBeVisible();
    // Every recipient the policy names is a row a reviewer can find.
    for (const recipient of [
      "Cloudflare",
      "TypeSafe",
      "Resend",
      "Google",
      "MotherDuck",
    ]) {
      await expect(
        page.getByRole("cell", { name: recipient, exact: true }),
      ).toBeVisible();
    }
  });
}

test("the legal pages render without scripting and never ask for a session", async ({
  browser,
}) => {
  const context = await browser.newContext({
    javaScriptEnabled: false,
    storageState: signedOut,
  });
  try {
    const page = await context.newPage();
    for (const { path, title } of PAGES) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(200);
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
    }
    await page.goto("/privacy");
    expect(await page.content()).toContain(LIMITED_USE);
  } finally {
    await context.close();
  }
});
