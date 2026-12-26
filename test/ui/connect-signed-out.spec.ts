import { expect, password, signedOut, test } from "./fixtures/session";

test.use({ storageState: signedOut });

const REDIRECT = "http://127.0.0.1:4567/callback";

test("a signed-out person signs in, sees the app's request and allows it", async ({
  page,
  baseURL,
}, testInfo) => {
  const registered = await page.request.post(`${baseURL}/register`, {
    data: {
      client_name: "Signed-out journey",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
    },
  });
  const { client_id } = (await registered.json()) as { client_id: string };
  const authorize = new URL("/authorize", baseURL);
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: REDIRECT,
    scope: "search:read",
    resource: `${baseURL}/mcp`,
    code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    code_challenge_method: "S256",
    state: "signed-out",
  }).toString();

  await page.goto(authorize.href);
  await expect(page).toHaveURL(/\/login\?next=/);
  await expect(
    page.getByText("An app asks to connect to your Valise."),
  ).toBeVisible();
  for (const [name, width, height] of [
    ["desktop", 1440, 900],
    ["phone", 390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.screenshot({ path: testInfo.outputPath(`login-${name}.png`) });
  }

  await page.getByLabel("Administrator password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Allow Signed-out journey to open the case?",
  );
  await expect(page.getByLabel("Administrator password")).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("consent.png"),
    fullPage: true,
  });

  // Nothing listens on the callback, so the code is read off the request.
  const callback = page.waitForRequest((request) =>
    request.url().startsWith(REDIRECT),
  );
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  const answered = new URL((await callback).url());
  expect(answered.searchParams.get("code")).toBeTruthy();
  expect(answered.searchParams.get("state")).toBe("signed-out");
});
