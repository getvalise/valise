import type { Locator, Page } from "@playwright/test";
import { boardSeedSql } from "./fixtures/board.mjs";
import { localQuery, localSql } from "./fixtures/local-d1.mjs";
import { expect, goto, test } from "./fixtures/session";

/*
 * The to-do board, docs/design/board.md. Each test seeds its own projects at
 * production's volume (150 open, 24 done, about 55% in the project the test
 * opens) and reads the board through `?view=board&project=…`.
 */

const COLUMNS = [
  "Backlog",
  "Today",
  "This week",
  "Sometime",
  "In progress",
  "Done",
];

type Seeded = { project: string; prefix: string; board: string };

function seed(baseURL: string, seed = 7): Seeded {
  const tag = crypto.randomUUID().slice(0, 8);
  const prefix = `tdo_b${tag}`;
  localSql(
    baseURL,
    boardSeedSql({ userId: "local", prefix, suffix: `-${tag}`, seed }),
  );
  const project = `valise-${tag}`;
  return {
    project,
    prefix,
    board: `/todos?view=board&project=${project}`,
  };
}

const column = (page: Page, index: number) =>
  page.locator(`.board-column[data-column-index="${index}"]`);
const cards = (scope: Locator) => scope.locator(".board-card");
const card = (page: Page, id: string) =>
  page.locator(`.board-cards > .board-card[data-card-id="todo:${id}"]`);
const idsIn = (scope: Locator) =>
  cards(scope).evaluateAll((nodes) =>
    nodes.map((node: any) => String(node.dataset.cardId).slice(5)),
  );

function row(baseURL: string, id: string) {
  const [found] = localQuery<{ state: string; tags_json: string }>(
    baseURL,
    `SELECT state, tags_json FROM todos WHERE todo_id = '${id}'`,
  );
  return { state: found.state, tags: JSON.parse(found.tags_json) as string[] };
}

/** A mouse drag through dnd-kit's 6px threshold, onto `target`'s top edge. */
async function drag(page: Page, from: Locator, target: Locator, dy = 4) {
  const a = (await from.locator(".board-card-open").boundingBox())!;
  const b = (await target.boundingBox())!;
  await page.mouse.move(a.x + 8, a.y + 6);
  await page.mouse.down();
  await page.mouse.move(a.x + 16, a.y + 16, { steps: 4 });
  await page.mouse.move(b.x + b.width / 2, b.y + dy, { steps: 20 });
  await page.mouse.move(b.x + b.width / 2, b.y + dy + 2, { steps: 4 });
}

const posted = (page: Page) =>
  page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().includes("/todos"),
  );

test.use({ viewport: { width: 1280, height: 900 } });

test("the board lays a project's to-dos out by their column tags, at production volume, and fits 1280", async ({
  page,
  baseURL,
}) => {
  const { board, project } = seed(baseURL!);
  const started = Date.now();
  await goto(page, board);
  const loaded = Date.now() - started;
  await expect(page.locator(".board-column h2")).toHaveText(COLUMNS);
  // Every open card of the project, and the done ones of the last 14 days.
  const [{ open, recent, older }] = localQuery<{
    open: number;
    recent: number;
    older: number;
  }>(
    baseURL!,
    `SELECT SUM(state <> 'done') AS open,
            SUM(state = 'done' AND completed_at >= unixepoch() - 14 * 86400) AS recent,
            SUM(state = 'done' AND completed_at < unixepoch() - 14 * 86400) AS older
       FROM todos WHERE project = '${project}'`,
  );
  expect(open).toBeGreaterThan(60);
  await expect(cards(page.locator(".board"))).toHaveCount(open + recent);
  await expect(cards(column(page, 5))).toHaveCount(recent);
  for (let index = 0; index < COLUMNS.length; index++) {
    await expect(column(page, index).locator(".board-count")).toHaveText(
      String(await cards(column(page, index)).count()),
    );
  }
  // A card sits in the column its tag names; no tag is Backlog.
  for (const [index, tag] of [
    [1, "column:today"],
    [2, "column:week"],
  ] as const) {
    for (const id of (await idsIn(column(page, index))).slice(0, 3))
      expect(row(baseURL!, id).tags).toContain(tag);
  }
  for (const id of (await idsIn(column(page, 0))).slice(0, 3))
    expect(
      row(baseURL!, id).tags.some((tag) => tag.startsWith("column:")),
    ).toBe(false);
  // Never-moved cards rank by creation, so the seed's order holds.
  const backlog = await idsIn(column(page, 0));
  expect([...backlog].sort()).toEqual(backlog);
  // Done shows newest completion first, and counts the older ones.
  await expect(column(page, 5).locator(".board-column-foot a")).toHaveText(
    `${older} done before the last 14 days`,
  );
  // At 1280 the columns are wide enough for a two-line title, so the board,
  // not the page, scrolls sideways by less than two columns, and Done, cut at
  // the edge, says there is more.
  const { client, scroll, pageFits } = await page.evaluate<{
    client: number;
    scroll: number;
    pageFits: boolean;
  }>(`(() => {
    const board = document.querySelector(".board-scroll");
    return {
      client: board.clientWidth,
      scroll: board.scrollWidth,
      pageFits:
        document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    };
  })()`);
  const width = (await column(page, 0).boundingBox())!.width;
  expect(pageFits).toBe(true);
  expect(width).toBeGreaterThanOrEqual(220);
  expect(scroll).toBeGreaterThan(client);
  expect(scroll - client).toBeLessThan(2 * width);
  const edge = (await page.locator(".board-scroll").boundingBox())!;
  const cut = (await column(page, 5).boundingBox())!;
  expect(cut.x).toBeLessThan(edge.x + edge.width);
  expect(cut.x + cut.width).toBeGreaterThan(edge.x + edge.width);
  // A title is two lines at most, the rest in its tooltip.
  const { lineHeight, heights } = await page.evaluate<{
    lineHeight: number;
    heights: number[];
  }>(`({
    lineHeight: Number.parseFloat(
      getComputedStyle(document.querySelector(".board-card-title")).lineHeight,
    ),
    heights: [...document.querySelectorAll(".board-card-open")].map(
      (title) => title.clientHeight,
    ),
  })`);
  for (const height of heights)
    expect(height).toBeLessThanOrEqual(2 * lineHeight + 1);
  // A blocked card says on what; a claimed one says it is claimed.
  await expect(
    page.locator(".board-card.is-blocked .board-blocked").first(),
  ).toHaveText(/Blocked on the vendor's API key/);
  await expect(
    page.locator(".board-card.is-claimed .board-claim").first(),
  ).toBeVisible();
  expect(loaded).toBeLessThan(5000);
});

test("a drag moves a card between columns and within one, and a reload keeps both", async ({
  page,
  baseURL,
}) => {
  const { board } = seed(baseURL!, 11);
  await goto(page, board);
  const [first] = await idsIn(column(page, 0));
  const today = await idsIn(column(page, 1));
  // Onto the second card in Today: it lands above it.
  const save = posted(page);
  await drag(page, card(page, first), card(page, today[1]));
  await page.mouse.up();
  await save;
  await expect(card(page, first)).toHaveAttribute("data-card-id", /./);
  expect(await idsIn(column(page, 1))).toContain(first);
  const placed = await idsIn(column(page, 1));
  expect(row(baseURL!, first).tags).toContain("column:today");
  await page.waitForLoadState("networkidle");
  await page.reload();
  await expect(cards(column(page, 1))).toHaveCount(placed.length);
  expect(await idsIn(column(page, 1))).toEqual(placed);

  // Within one column: the last card of Today to its top.
  const inToday = await idsIn(column(page, 1));
  const last = inToday[inToday.length - 1];
  const reorder = posted(page);
  await drag(page, card(page, last), card(page, inToday[0]), 2);
  await page.mouse.up();
  await reorder;
  await page.waitForLoadState("networkidle");
  await page.reload();
  expect((await idsIn(column(page, 1)))[0]).toBe(last);
  // Nothing else moved: the rest keep their order (P4).
  expect((await idsIn(column(page, 1))).slice(1)).toEqual(inToday.slice(0, -1));
});

test("Escape mid-drag puts the card back and writes nothing", async ({
  page,
  baseURL,
}) => {
  const { board } = seed(baseURL!, 13);
  await goto(page, board);
  const backlog = await idsIn(column(page, 0));
  const tags = row(baseURL!, backlog[0]).tags;
  let posts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST") posts += 1;
  });
  await drag(page, card(page, backlog[0]), column(page, 3), 60);
  await expect(column(page, 3)).toHaveClass(/\bis-over\b/);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect(await idsIn(column(page, 0))).toEqual(backlog);
  await page.waitForTimeout(300);
  expect(posts).toBe(0);
  expect(row(baseURL!, backlog[0]).tags).toEqual(tags);
});

test("the keyboard picks a card up with Space, moves it with arrows, and drops it with Space", async ({
  page,
  baseURL,
}) => {
  const { board } = seed(baseURL!, 17);
  await goto(page, board);
  const before = await idsIn(column(page, 2));
  const link = card(page, before[0]).locator(".board-card-open");
  await link.focus();
  await page.keyboard.press("Space");
  await expect(card(page, before[0])).toHaveClass(/\bis-dragging\b/);
  // dnd-kit announces the card over itself once it has measured the cards;
  // an arrow pressed before that moves nothing. The next card shifting up
  // says the arrow landed, so press until it does.
  await expect(page.locator("[id^='DndLiveRegion']")).toContainText("is over");
  for (let tries = 0; tries < 3; tries++) {
    await page.keyboard.press("ArrowDown");
    try {
      await expect(card(page, before[1])).toHaveAttribute(
        "style",
        /translate3d\(0px, -\d/,
        { timeout: 2000 },
      );
      break;
    } catch (missed) {
      if (tries === 2) throw missed;
    }
  }
  const save = posted(page);
  await page.keyboard.press("Space");
  await save;
  await expect(page.locator("[id^='DndLiveRegion']")).toContainText("Dropped");
  const after = await idsIn(column(page, 2));
  expect(after.slice(0, 2)).toEqual([before[1], before[0]]);
  await page.waitForLoadState("networkidle");
  await page.reload();
  expect((await idsIn(column(page, 2))).slice(0, 2)).toEqual([
    before[1],
    before[0],
  ]);
  // Enter still opens the card: the link is the card's door (P13).
  await card(page, before[1]).locator(".board-card-open").focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`open=todo%3A${before[1]}`));
});

test("a drop on Done completes the to-do through the coordinator; a done card stays put and its menu reopens it", async ({
  page,
  baseURL,
}) => {
  const { board } = seed(baseURL!, 19);
  await goto(page, board);
  const [id] = await idsIn(column(page, 3));
  const save = posted(page);
  await drag(page, card(page, id), column(page, 5), 60);
  await page.mouse.up();
  await save;
  await expect(page.locator(".board-notice.is-error")).toHaveCount(0);
  await expect(card(page, id)).toHaveClass(/\bis-done\b/);
  expect((await idsIn(column(page, 5)))[0]).toBe(id);
  await expect.poll(() => row(baseURL!, id).state).toBe("done");
  // Its tags stay, so reopening from the pane sends it back where it was.
  expect(row(baseURL!, id).tags).toContain("column:sometime");

  // A done card does not drag.
  await page.waitForLoadState("networkidle");
  await drag(page, card(page, id), column(page, 1), 60);
  await page.mouse.up();
  expect(await idsIn(column(page, 5))).toContain(id);

  // Its Move menu reopens it into a column.
  await card(page, id)
    .getByLabel(/^Move /)
    .click();
  const reopen = posted(page);
  await page.getByRole("button", { name: "Reopen in Today" }).click();
  await reopen;
  expect(await idsIn(column(page, 1))).toContain(id);
  await expect.poll(() => row(baseURL!, id).state).toBe("pending");
  expect(row(baseURL!, id).tags).toContain("column:today");
  expect(row(baseURL!, id).tags).not.toContain("column:sometime");
});

test("the Move menu moves to a column, to the top and to the bottom", async ({
  page,
  baseURL,
}) => {
  const { board } = seed(baseURL!, 23);
  await goto(page, board);
  const sometime = await idsIn(column(page, 3));
  const id = sometime[sometime.length - 1];
  await card(page, id)
    .getByLabel(/^Move /)
    .click();
  const top = posted(page);
  await page.getByRole("button", { name: "Top of this column" }).click();
  await top;
  expect((await idsIn(column(page, 3)))[0]).toBe(id);
  await card(page, id)
    .getByLabel(/^Move /)
    .click();
  const week = posted(page);
  await page.getByRole("button", { name: "This week", exact: true }).click();
  await week;
  const inWeek = await idsIn(column(page, 2));
  expect(inWeek[inWeek.length - 1]).toBe(id);
  await page.waitForLoadState("networkidle");
  await page.reload();
  const reloaded = await idsIn(column(page, 2));
  expect(reloaded[reloaded.length - 1]).toBe(id);
  expect(row(baseURL!, id).tags).toContain("column:week");
});

test("the Move menu works with scripting off", async ({ browser, baseURL }) => {
  const { board } = seed(baseURL!, 29);
  const plain = await browser.newContext({
    javaScriptEnabled: false,
    viewport: { width: 1280, height: 900 },
  });
  try {
    const page = await plain.newPage();
    await page.goto(board);
    const [id] = await idsIn(column(page, 0));
    await card(page, id).locator(".board-move").click();
    await page
      .getByRole("button", { name: "In progress", exact: true })
      .click();
    await expect(page).toHaveURL(/view=board/);
    expect(await idsIn(column(page, 4))).toContain(id);
    expect(row(baseURL!, id).tags).toContain("column:in-progress");
  } finally {
    await plain.close();
  }
});

test("a card opens the pane beside the board, and the URL holds view, project and card", async ({
  page,
  baseURL,
}) => {
  const { board, project } = seed(baseURL!, 31);
  await goto(page, board);
  const [id] = await idsIn(column(page, 1));
  const before = (await card(page, id).boundingBox())!;
  await card(page, id).locator(".board-card-open").click();
  await expect(page).toHaveURL(
    new RegExp(`view=board.*project=${project}.*open=todo%3A${id}`),
  );
  const pane = page.locator("dialog.modal[open]");
  await expect(pane).toBeVisible();
  await expect(pane).toContainText(
    await card(page, id).locator(".board-card-open").innerText(),
  );
  // Opening reads the card's thread; nothing on the board moved (P4).
  expect(await idsIn(column(page, 1))).toContain(id);
  expect(
    Math.abs((await card(page, id).boundingBox())!.y - before.y),
  ).toBeLessThanOrEqual(1);
  // A reload reproduces the view.
  await page.reload();
  await expect(page.locator("dialog.modal[open]")).toBeVisible();
  await expect(card(page, id)).toHaveClass(/\bis-open\b/);
});

test("columns are renamed, retagged and reordered in the editor, and the board follows", async ({
  page,
  baseURL,
}) => {
  const { board } = seed(baseURL!, 37);
  await goto(page, `${board}`);
  const sometime = await idsIn(column(page, 3));
  await page.getByRole("link", { name: "Edit columns" }).click();
  const dialog = page.getByRole("dialog", { name: "Board columns" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Column 2 name").fill("Now");
  await dialog.getByLabel("Column 4 tag").fill("someday");
  await dialog.getByRole("button", { name: "Move Now right" }).click();
  await dialog.getByLabel("Only for").check();
  const save = posted(page);
  await dialog.getByRole("button", { name: "Save columns" }).click();
  await save;
  await expect(dialog).toBeHidden();
  await expect(page.locator(".board-column h2")).toHaveText([
    "Backlog",
    "This week",
    "Now",
    "Sometime",
    "In progress",
    "Done",
  ]);
  // Cards tagged column:sometime no longer match a column: they are Backlog.
  const backlog = await idsIn(column(page, 0));
  for (const id of sometime.slice(0, 3)) expect(backlog).toContain(id);
  // Only this project's board changed.
  await goto(page, "/todos?view=board");
  await expect(page.locator(".board-column h2")).toHaveText(COLUMNS);
  // An invalid draft says why and saves nothing.
  await goto(page, board);
  await page.getByRole("link", { name: "Edit columns" }).click();
  await dialog.getByLabel("Column 1 tag").fill("column:week");
  await dialog.getByRole("button", { name: "Save columns" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(
    /Two columns map to the tag "column:week"/,
  );
});

test("a column's foot adds a to-do with that column's tag", async ({
  page,
  baseURL,
}) => {
  const { board, project } = seed(baseURL!, 41);
  await goto(page, board);
  await column(page, 2).getByRole("link", { name: "New to-do" }).click();
  await page.getByLabel("New to-do in This week").fill("Draft the board notes");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(
    column(page, 2).locator(".board-card", {
      hasText: "Draft the board notes",
    }),
  ).toBeVisible();
  const [made] = localQuery<{ tags_json: string; project: string }>(
    baseURL!,
    `SELECT tags_json, project FROM todos WHERE title = 'Draft the board notes' AND project = '${project}'`,
  );
  expect(JSON.parse(made.tags_json)).toContain("column:week");
});

test.describe("on a wide desktop", () => {
  test.use({ viewport: { width: 1920, height: 1080 } });

  test("the columns share the window's width, up to 22rem each", async ({
    page,
    baseURL,
  }) => {
    const { board } = seed(baseURL!, 47);
    await goto(page, board);
    await expect(page.locator(".board-column h2")).toHaveText(COLUMNS);
    const measure = () =>
      page.evaluate<{
        client: number;
        scroll: number;
        pageFits: boolean;
        rem: number;
        widths: number[];
        right: number;
        edge: number;
      }>(`(() => {
        const scroll = document.querySelector(".board-scroll");
        const columns = [...document.querySelectorAll(".board-column")];
        return {
          client: scroll.clientWidth,
          scroll: scroll.scrollWidth,
          pageFits:
            document.documentElement.scrollWidth <= document.documentElement.clientWidth,
          rem: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
          widths: columns.map((one) => one.getBoundingClientRect().width),
          right: columns.at(-1).getBoundingClientRect().right,
          edge: scroll.getBoundingClientRect().right,
        };
      })()`);
    // At 1920 the board is past the console's 72rem cap and all six columns
    // fit side by side, wider than their 15rem floor, so nothing scrolls.
    const wide = await measure();
    expect(wide.pageFits).toBe(true);
    expect(wide.scroll).toBeLessThanOrEqual(wide.client);
    const { rem } = wide;
    expect(wide.client).toBeGreaterThan(72 * rem);
    for (const width of wide.widths) {
      expect(width).toBeGreaterThan(15 * rem);
      expect(width).toBeLessThanOrEqual(22 * rem);
    }
    expect(Math.max(...wide.widths) - Math.min(...wide.widths)).toBeLessThan(1);
    // At 2560 a column stops at 22rem and the room left over stays empty on
    // the right, rather than stretching a card past a scannable line.
    await page.setViewportSize({ width: 2560, height: 1080 });
    const widest = await measure();
    expect(widest.pageFits).toBe(true);
    for (const width of widest.widths) expect(width).toBeCloseTo(22 * rem, 0);
    expect(widest.right).toBeLessThan(widest.edge - 16);
  });
});

test("a card's circle completes it into Done and reopens it in its column", async ({
  page,
  baseURL,
}) => {
  const { board } = seed(baseURL!, 43);
  await goto(page, board);
  const [id] = await idsIn(column(page, 2));
  const circle = () => card(page, id).locator(".board-check .check-circle");
  await expect(circle()).toHaveAttribute("aria-checked", "false");
  const complete = posted(page);
  await circle().click();
  await complete;
  await expect(page.locator(".board-notice.is-error")).toHaveCount(0);
  expect((await idsIn(column(page, 5)))[0]).toBe(id);
  await expect(circle()).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => row(baseURL!, id).state).toBe("done");
  expect(row(baseURL!, id).tags).toContain("column:week");
  // The same circle reopens it in the column its tag names (P12).
  await expect(circle()).toHaveAccessibleName(/^Reopen in This week: /);
  const reopen = posted(page);
  await circle().click();
  await reopen;
  expect(await idsIn(column(page, 2))).toContain(id);
  await expect.poll(() => row(baseURL!, id).state).toBe("pending");
  expect(row(baseURL!, id).tags).toContain("column:week");
});

test("a card's circle completes it with scripting off", async ({
  browser,
  baseURL,
}) => {
  const { board } = seed(baseURL!, 59);
  const plain = await browser.newContext({
    javaScriptEnabled: false,
    viewport: { width: 1280, height: 900 },
  });
  try {
    const page = await plain.newPage();
    await page.goto(board);
    const [id] = await idsIn(column(page, 0));
    await card(page, id).locator(".board-check .check-circle").click();
    await expect(page).toHaveURL(/view=board/);
    expect(await idsIn(column(page, 5))).toContain(id);
    expect(row(baseURL!, id).state).toBe("done");
  } finally {
    await plain.close();
  }
});

test("a canceled to-do leaves the board for a link at Done's foot; a failed one stays, marked", async ({
  page,
  browser,
  baseURL,
}) => {
  const { board, prefix, project } = seed(baseURL!);
  await goto(page, board);
  const [canceled, failed] = await idsIn(column(page, 0));
  const done = await cards(column(page, 5)).count();
  localSql(
    baseURL!,
    `UPDATE todos SET state = 'canceled' WHERE todo_id = '${canceled}';
     UPDATE todos SET state = 'failed' WHERE todo_id = '${failed}';`,
  );
  const noScript = await browser.newContext({
    baseURL,
    javaScriptEnabled: false,
  });
  for (const view of [page, await noScript.newPage()]) {
    await view.goto(board);
    await expect(card(view, canceled)).toHaveCount(0);
    await expect(cards(column(view, 5))).toHaveCount(done);
    // Red strap and icon beside the word, so colour is not the only signal.
    const marked = card(view, failed);
    await expect(marked).toHaveClass(/is-failed/);
    await expect(marked.locator(".board-blocked")).toHaveText("Failed");
    await expect(marked.locator(".board-blocked svg")).toHaveCount(1);
    await expect(marked.locator(".board-move")).toHaveCount(0);
  }
  await noScript.close();
  // Its pane says what to do about it, and does it.
  await card(page, failed).locator(".board-card-open").click();
  const pane = page.locator("dialog.modal[open]");
  await expect(pane.locator(".todo-ended")).toContainText(
    "Failed. Reopen it to retry, or cancel it.",
  );
  await pane.getByRole("button", { name: /^Reopen: / }).click();
  await expect(card(page, failed)).not.toHaveClass(/is-failed/);

  const foot = column(page, 5).locator(".board-column-foot a");
  await expect(foot).toHaveText(
    /^\d+ done before the last 14 days · 1 canceled$/,
  );
  await foot.click();
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get("done") === "show" &&
      url.searchParams.get("project") === project,
  );
  const [{ title }] = localQuery<{ title: string }>(
    baseURL!,
    `SELECT title FROM todos WHERE todo_id = '${canceled}'`,
  );
  expect(prefix).toBeTruthy();
  await page.goto(
    `/todos?project=${project}&done=show&q=${encodeURIComponent(title)}`,
  );
  await expect(
    page.locator(".todo-card", { hasText: title }).first(),
  ).toContainText("canceled");
});

test("a card's footer counts its sub-tasks, updates and files", async ({
  page,
  baseURL,
}) => {
  const { board, project } = seed(baseURL!, 53);
  const count = (table: string) =>
    `(SELECT COUNT(*) FROM ${table} x WHERE x.todo_id = t.todo_id)`;
  const [threaded] = localQuery<{ todo_id: string; n: number }>(
    baseURL!,
    `SELECT t.todo_id, ${count("todo_updates")} + ${count("todo_comments")} AS n
       FROM todos t WHERE t.project = '${project}' AND t.state <> 'done'
      ORDER BY n DESC, t.todo_id LIMIT 1`,
  );
  const [filed] = localQuery<{ todo_id: string }>(
    baseURL!,
    `SELECT t.todo_id FROM todos t JOIN todo_attachments a USING (todo_id)
      WHERE t.project = '${project}' AND t.state <> 'done' LIMIT 1`,
  );
  const [tasked] = localQuery<{ todo_id: string }>(
    baseURL!,
    `SELECT todo_id FROM todos WHERE project = '${project}'
        AND state <> 'done' AND body LIKE '%- [x]%' LIMIT 1`,
  );
  const [bare] = localQuery<{ todo_id: string }>(
    baseURL!,
    `SELECT t.todo_id FROM todos t WHERE t.project = '${project}'
        AND t.state = 'pending' AND t.body NOT LIKE '%- [%'
        AND ${count("todo_updates")} + ${count("todo_comments")}
          + ${count("todo_attachments")} = 0 LIMIT 1`,
  );
  await goto(page, board);
  const titled = (id: string, title: string) =>
    card(page, id).locator(`.board-fact[title="${title}"]`);
  await expect(titled(threaded.todo_id, `${threaded.n} updates`)).toHaveText(
    new RegExp(`^${threaded.n}`),
  );
  await expect(titled(filed.todo_id, "1 file")).toHaveText(/^1/);
  await expect(titled(tasked.todo_id, "1 of 3 sub-tasks done")).toHaveText(
    /^1\/3/,
  );
  // A card with nothing to count shows no icons, only its tags.
  await expect(card(page, bare.todo_id).locator(".board-fact")).toHaveCount(0);
});

test.describe("at 390px", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("one column at a time, a row of names to jump, the Move menu, and the pane as a sheet", async ({
    page,
    baseURL,
  }) => {
    const { board } = seed(baseURL!, 43);
    await goto(page, board);
    const jump = page.getByRole("navigation", { name: "Columns" });
    await expect(jump).toBeVisible();
    const first = (await column(page, 0).boundingBox())!;
    expect(first.width).toBeGreaterThan(390 * 0.7);
    expect(first.width).toBeLessThan(390);
    // No horizontal scroll on the page itself; the board scrolls inside.
    expect(
      await page.evaluate(
        "document.documentElement.scrollWidth <= document.documentElement.clientWidth",
      ),
    ).toBe(true);
    await jump.getByRole("link", { name: /^Done/ }).click();
    // The last column scrolls fully into view.
    await expect
      .poll(async () => {
        const box = (await column(page, 5).boundingBox())!;
        return box.x >= 0 && box.x + box.width <= 390;
      })
      .toBe(true);
    // The menu is the touch screen's move.
    await jump.getByRole("link", { name: /^Backlog/ }).click();
    const [id] = await idsIn(column(page, 0));
    await card(page, id)
      .getByLabel(/^Move /)
      .tap();
    const save = posted(page);
    await page.getByRole("button", { name: "Today", exact: true }).tap();
    await save;
    expect(await idsIn(column(page, 1))).toContain(id);
    // A card opens as the bottom sheet.
    await card(page, id).locator(".board-card-open").tap();
    await expect(page.locator("dialog.modal[open]")).toBeVisible();
  });
});
