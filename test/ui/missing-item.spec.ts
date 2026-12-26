import type { APIRequestContext, Page } from "@playwright/test";
import { localSql } from "./fixtures/local-d1.mjs";
import { expect, goto, mcp, test } from "./fixtures/session";

/*
 * A URL that names an item this account cannot open says so, and says the
 * same thing whether the item was deleted, never existed or is another
 * account's. docs/design/principles.md, P3.
 */

const GONE = "00000000-0000-4000-8000-000000000000";

/** Another account, and `sql` run with its id to hand it a row. */
function giveAway(baseURL: string, sql: (user: string) => string) {
  const user = `usr_missing_${crypto.randomUUID().slice(0, 8)}`;
  localSql(
    baseURL,
    `INSERT INTO users (user_id, email, display_name, role, created_at, email_verified)
     VALUES ('${user}', '${user}@example.com', '', 'member', unixepoch(), 1);
     ${sql(user)}`,
  );
}

const pane = (page: Page) => page.locator("dialog.modal[open]");

async function theirTodo(
  request: APIRequestContext,
  baseURL: string,
  title: string,
): Promise<string> {
  const { id } = await mcp(request, "create_todo", { title, project: "other" });
  giveAway(
    baseURL,
    (user) =>
      `UPDATE todos SET user_id = '${user}' WHERE todo_id = '${id.slice(5)}';`,
  );
  return id;
}

const ROUTES = [
  {
    path: "/todos?project=none-of-these",
    param: "open",
    noun: "to-do",
    gone: `todo:tdo_${GONE}`,
    theirs: theirTodo,
  },
  {
    path: "/todos?view=board&project=none-of-these",
    param: "open",
    noun: "to-do",
    gone: `todo:tdo_${GONE}`,
    theirs: theirTodo,
  },
  {
    path: "/memories?project=none-of-these",
    param: "open",
    noun: "memory",
    gone: `memory:mem_${GONE}`,
    async theirs(request: APIRequestContext, baseURL: string, title: string) {
      const { id } = await mcp(request, "save_memory", {
        type: "fact",
        title,
        body: title,
        tags: ["missing"],
      });
      giveAway(
        baseURL,
        (user) =>
          `UPDATE memories SET user_id = '${user}' WHERE memory_id = '${id.slice(7)}';`,
      );
      return String(id);
    },
  },
  {
    path: "/library?project=none-of-these",
    param: "details",
    noun: "bookmark",
    gone: `source:src_${GONE}`,
    async theirs(request: APIRequestContext, baseURL: string, title: string) {
      const { id } = await mcp(request, "save_source", {
        kind: "bookmark",
        title,
        url: `https://example.com/${crypto.randomUUID()}`,
      });
      giveAway(
        baseURL,
        (user) =>
          `UPDATE sources SET user_id = '${user}' WHERE source_id = '${id.slice(7)}';`,
      );
      return String(id);
    },
  },
];

for (const { path, param, noun, gone, theirs } of ROUTES) {
  test(`${path}: ?${param}= says a gone ${noun} and another account's the same way, and closing drops it`, async ({
    browser,
    page,
    request,
    baseURL,
  }) => {
    const title = `Not for this reader ${crypto.randomUUID().slice(0, 8)}`;
    const foreign = await theirs(request, baseURL!, title);
    const noScript = await browser.newContext({
      baseURL,
      javaScriptEnabled: false,
      viewport: { width: 390, height: 844 },
    });
    const plain = await noScript.newPage();
    for (const [view, scripting] of [
      [page, true],
      [plain, false],
    ] as const) {
      const said: string[] = [];
      for (const id of [gone, foreign]) {
        await goto(
          view,
          `${path}&${param}=${encodeURIComponent(id)}`,
          scripting,
        );
        await expect(pane(view)).toHaveCount(1);
        await expect(pane(view).locator(".modal-body")).toHaveText(
          `This ${noun} no longer exists or is not yours.`,
        );
        said.push(await pane(view).innerText());
      }
      expect(said[1]).toBe(said[0]);
      await expect(view.locator("body")).not.toContainText(title);
      await (scripting
        ? pane(view).getByRole("button", { name: "Close" })
        : pane(view).getByRole("link", { name: "Close" })
      ).click();
      await expect(view).toHaveURL(path);
      await expect(pane(view)).toHaveCount(0);
    }
    await noScript.close();
  });
}

test("an id of no kind, and a document that is gone, say so in the Library's pane", async ({
  page,
}) => {
  await goto(page, "/library?details=not-an-id");
  await expect(pane(page)).toContainText(
    "This item no longer exists or is not yours.",
  );
  await goto(page, `/library?details=asset:ast_${GONE}`);
  await expect(pane(page)).toContainText(
    "This document no longer exists or is not yours.",
  );
  await pane(page).getByRole("button", { name: "Close" }).click();
  await expect(page).toHaveURL("/library");
});

test("on a phone the sheet leaves the list where it was", async ({
  page,
  request,
}) => {
  const run = `sheet-${crypto.randomUUID().slice(0, 8)}`;
  for (let index = 0; index < 12; index++)
    await mcp(request, "create_todo", {
      title: `Row ${index} ${run}`,
      project: run,
    });
  await page.setViewportSize({ width: 390, height: 844 });
  await goto(page, `/todos?project=${run}&open=todo:tdo_${GONE}`);
  await expect(page.locator("dialog.modal-sheet[open]")).toHaveCount(1);
  expect(await page.evaluate("window.scrollY")).toBe(0);
});

test("a mention clicked in the list opens a to-do the filters hide, or says it is missing", async ({
  page,
  request,
}) => {
  const run = `mention-${crypto.randomUUID().slice(0, 8)}`;
  const hidden = await mcp(request, "create_todo", {
    title: `Outside the filter ${run}`,
    project: "other",
  });
  const gone = `todo:tdo_${crypto.randomUUID()}`;
  const listed = await mcp(request, "create_todo", {
    title: `Names two others ${run}`,
    body: `After ${hidden.id} and ${gone}.`,
    project: run,
  });
  const start = `/todos?project=${run}&open=${encodeURIComponent(listed.id)}`;
  await goto(page, start);
  const link = (id: string) =>
    pane(page)
      .locator(`a[href*="${id.slice(5)}"]`)
      .first();
  await link(hidden.id).click();
  await expect(
    page.getByRole("dialog", { name: `Outside the filter ${run}` }),
  ).toBeVisible();
  await goto(page, start);
  await link(gone).click();
  await expect(pane(page).locator(".modal-body")).toHaveText(
    "This to-do no longer exists or is not yours.",
  );
});

test("the reader's own archived memory says archived, not missing", async ({
  page,
  request,
  baseURL,
}) => {
  const { id } = await mcp(request, "save_memory", {
    type: "fact",
    title: "Archived on purpose",
    body: "Archived on purpose.",
    tags: ["missing"],
  });
  localSql(
    baseURL!,
    `UPDATE memories SET deleted_at = unixepoch() WHERE memory_id = '${id.slice(7)}';`,
  );
  await goto(page, `/memories?open=${encodeURIComponent(id)}`);
  await expect(pane(page).locator(".modal-body")).toHaveText(
    "This memory is archived.",
  );
});

test("an owned bookmark opens from its link whatever the filters, and deleting it leaves no missing pane", async ({
  page,
  request,
}) => {
  const title = `Linked bookmark ${crypto.randomUUID().slice(0, 8)}`;
  const { id } = await mcp(request, "save_source", {
    kind: "bookmark",
    title,
    url: `https://example.com/${crypto.randomUUID()}`,
    notes: "Read the second half.",
  });
  for (const filter of ["project=none-of-these", "view=documents"]) {
    await goto(page, `/library?${filter}&details=${encodeURIComponent(id)}`);
    await expect(page.locator(".library-item", { hasText: title })).toHaveCount(
      0,
    );
    await expect(pane(page)).toContainText("Read the second half.");
  }
  await pane(page)
    .getByRole("button", { name: `Archive ${title}` })
    .click();
  await expect(pane(page)).toHaveCount(0);
  await expect(page).toHaveURL("/library?view=documents");

  // Archived, it still opens from its link, with the way back.
  await goto(page, `/library?details=${encodeURIComponent(id)}`);
  await expect(
    pane(page).getByRole("button", { name: `Restore ${title}` }),
  ).toBeVisible();
  await pane(page)
    .getByRole("button", { name: `Delete permanently: ${title}` })
    .click();
  await expect(pane(page)).toHaveCount(0);
  await expect(page).toHaveURL("/library");
});
