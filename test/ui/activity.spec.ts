import { expect, goto, mcp, test } from "./fixtures/session";

// J9: what changed while I was away, read from the writes themselves.
test("activity lists what agents changed, by session, and links to each item", async ({
  page,
  request,
}) => {
  const project = `trail-${crypto.randomUUID().slice(0, 8)}`;
  const todo = await mcp(
    request,
    "create_todo",
    { title: "Trail ui task", project },
    { agent: "trail-agent", client: "trail-client" },
  );
  const lease = await mcp(
    request,
    "claim_todo",
    { id: todo.id },
    { agent: "trail-agent", client: "trail-client" },
  );
  await mcp(
    request,
    "complete_todo",
    { id: todo.id, token: lease.token, summary: "Trail ui task done." },
    { agent: "trail-agent", client: "trail-client" },
  );

  await goto(page, `/activity?project=${project}`);
  await expect(page.getByTestId("activity-outcomes")).toContainText(
    "1 to-do completed, 1 to-do created",
  );
  const run = page.getByRole("region", { name: /^trail-agent/ });
  await expect(run).toContainText("3 changes");
  await expect(run.locator(".activity-event")).toHaveText([
    /^completed Trail ui task · Trail ui task done\./,
    /^claimed Trail ui task/,
    /^created Trail ui task/,
  ]);
  // Each change is a one-line item-list row that says its kind with an icon.
  const rows = run.locator(".item-list > .activity-event");
  await expect(rows).toHaveCount(3);
  await expect(rows.getByRole("img", { name: "To-do" })).toHaveCount(3);
  for (const row of await rows.all()) {
    expect((await row.boundingBox())!.height).toBeLessThanOrEqual(36);
  }
  await run.getByRole("link", { name: "Trail ui task" }).first().click();
  await expect(page).toHaveURL(
    new RegExp(`/todos\\?open=${encodeURIComponent(todo.id)}`),
  );

  // The day narrows to one UTC day.
  await goto(page, "/activity?day=2000-01-01");
  await expect(page.getByText("Nothing was saved")).toBeVisible();
});

test("activity's toolbar offers known projects and keeps the day beside them", async ({
  page,
  request,
}) => {
  const project = `trail-facet-${crypto.randomUUID().slice(0, 8)}`;
  await mcp(request, "create_todo", { title: "Facet proof", project });
  const today = new Date().toISOString().slice(0, 10);
  await page.setViewportSize({ width: 390, height: 844 });
  await goto(page, "/activity");
  const toolbar = page.locator(".list-toolbar");
  // The trail has no text search, so the toolbar offers none.
  await expect(toolbar.getByRole("searchbox")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Project" })).toHaveCount(0);

  await toolbar.getByLabel("Day").fill(today);
  await toolbar.getByRole("button", { name: "Show day" }).click();
  await expect(page).toHaveURL(`/activity?day=${today}`);

  // A project is picked from the ones written (P9), and keeps the day.
  await toolbar.locator('button[data-facet="project"]').click();
  await page.getByPlaceholder("Project").fill(project);
  await page.getByRole("option", { name: project }).click();
  await expect(page).toHaveURL(`/activity?project=${project}&day=${today}`);
  await expect(page.locator(".activity-event")).toHaveCount(1);
  await expect(page.getByTestId("activity-outcomes")).toContainText(
    `in ${project}`,
  );

  // A day heading keeps the project; Reset drops both and clears the field.
  await expect(page.locator(".activity-day a")).toHaveAttribute(
    "href",
    `/activity?project=${project}&day=${today}`,
  );
  await toolbar.getByRole("link", { name: "Reset" }).click();
  await expect(page).toHaveURL("/activity");
  await expect(toolbar.getByLabel("Day")).toHaveValue("");
  expect(
    await page.evaluate("document.documentElement.scrollWidth <= innerWidth"),
  ).toBe(true);
});

test("activity fits 320px and works without scripts", async ({
  browser,
  baseURL,
  request,
  session,
}) => {
  const project = `trail-phone-${crypto.randomUUID().slice(0, 6)}`;
  await mcp(request, "create_todo", {
    title: "A long synthetic trail title that has to wrap on a phone screen",
    project,
  });
  await mcp(request, "save_memory", {
    type: "decision",
    title: "A memory beside the to-do in the trail",
    body: "So the trail shows two kinds.",
    project,
    tags: ["trail"],
  });
  const context = await browser.newContext({
    baseURL,
    javaScriptEnabled: false,
    storageState: session,
    viewport: { width: 320, height: 700 },
  });
  const page = await context.newPage();
  await goto(page, "/activity", false);
  const today = new Date().toISOString().slice(0, 10);
  await page.getByLabel("Day").fill(today);
  await page.getByRole("button", { name: "Show day" }).click();
  await page.getByLabel("Project").selectOption(project);
  await page.getByRole("button", { name: "Filter" }).click();
  // Without scripts too, one filter keeps the other.
  await expect(page).toHaveURL(new RegExp(`day=${today}.*project=${project}`));
  await expect(page.getByLabel("Project")).toHaveValue(project);
  await expect(page.locator(".activity-event")).toHaveCount(2);
  await expect(
    page.locator(".activity-event").getByRole("img", { name: "Memory" }),
  ).toHaveCount(1);
  expect(
    await page.evaluate("document.documentElement.scrollWidth <= innerWidth"),
  ).toBe(true);
  await context.close();
});

test("transcripts under Activity open a bounded, linkable conversation", async ({
  page,
  baseURL,
  browser,
  session,
}) => {
  const id = `trn_${crypto.randomUUID()}`;
  const other = `trn_${crypto.randomUUID()}`;
  const seed = (
    user: string,
    sessionId: string,
    title: string,
    turns: number,
  ) =>
    fetch(`${baseURL}/__dev/transcripts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        user,
        sessions: [
          {
            id: sessionId === "own" ? id : other,
            title,
            at: 1000,
            client: "claude-code",
            device: "laptop",
            sessionId: `session-${sessionId}-${id}`,
            from: 0,
            turns: Array.from({ length: turns }, (_, i) => ({
              kind: i ? "assistant" : "human",
              text: `Synthetic turn ${i}`,
            })),
          },
        ],
      }),
    }).then((response) => expect(response.ok).toBe(true));
  await seed("local", "own", "Synthetic review conversation", 401);
  await seed("other-account", "other", "Private conversation", 1);
  await goto(page, "/activity");
  await page
    .getByRole("navigation", { name: "Activity sections" })
    .getByRole("link", { name: "Transcripts" })
    .click();
  await expect(
    page.getByRole("list", { name: "Captured sessions" }),
  ).toContainText("Synthetic review conversation");
  await expect(
    page.getByRole("list", { name: "Captured sessions" }),
  ).not.toContainText("Private conversation");
  await page
    .getByRole("link", { name: "Synthetic review conversation" })
    .click();
  await expect(page.getByRole("dialog")).toContainText("Synthetic turn 0");
  await expect(page.locator(".transcript-turn")).toHaveCount(400);
  await page.getByRole("link", { name: "Later turns" }).click();
  await expect(page.locator(".transcript-turn")).toHaveCount(1);
  await expect(page.getByRole("dialog")).toContainText("Synthetic turn 400");
  const response = await page.request.get(
    `/activity/transcripts?open=transcript:${other}`,
  );
  expect(response.status()).toBe(404);

  const context = await browser.newContext({
    baseURL,
    javaScriptEnabled: false,
    storageState: session,
    viewport: { width: 320, height: 700 },
  });
  const phone = await context.newPage();
  await goto(phone, `/activity/transcripts?open=transcript:${id}`, false);
  await expect(phone.getByRole("dialog")).toContainText("Synthetic turn 0");
  expect(
    await phone.evaluate("document.documentElement.scrollWidth <= innerWidth"),
  ).toBe(true);
  await context.close();
});
