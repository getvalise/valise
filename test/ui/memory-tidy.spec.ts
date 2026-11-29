import type { APIRequestContext, Page } from "@playwright/test";
import { localQuery, localSql } from "./fixtures/local-d1.mjs";
import { expect, goto, mcp, seed, test } from "./fixtures/session";

/*
 * Memories > Tidy, docs/design/drift-hygiene.md. A night's log of 40 merges
 * and three open questions, as the owner would meet it after a first pass.
 */

const FILLERS = 39;

test.beforeEach(async ({ request }) => seed(request));
test.afterEach(async ({ baseURL }) => clear(baseURL ?? ""));

function clear(baseURL: string) {
  localSql(
    baseURL,
    `DELETE FROM drift_merge_items WHERE merge_id IN (SELECT merge_id FROM drift_merges WHERE user_id = 'local');
     DELETE FROM drift_merges WHERE user_id = 'local';
     DELETE FROM drift_runs WHERE user_id = 'local';
     DELETE FROM drift_questions WHERE user_id = 'local';
     DELETE FROM search_docs WHERE concept = 'todo' AND concept_id IN
       (SELECT todo_id FROM todos WHERE user_id = 'local' AND lower(project) LIKE 'tidy-spec-%');
     DELETE FROM todo_updates WHERE todo_id IN
       (SELECT todo_id FROM todos WHERE user_id = 'local' AND lower(project) LIKE 'tidy-spec-%');
     DELETE FROM todos WHERE user_id = 'local' AND lower(project) LIKE 'tidy-spec-%';`,
  );
}

const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;

/**
 * One real merge over a to-do (`Tidy-Spec` folded into `tidy-spec`), 39
 * older tag merges, a finished run, and three questions, the first over a
 * real to-do tagged with the smaller spelling.
 */
async function seedNight(request: APIRequestContext, baseURL: string) {
  clear(baseURL);
  const suffix = crypto.randomUUID().slice(0, 8);
  const project = `tidy-spec-${suffix}`;
  const variant = `Tidy-Spec-${suffix}`;
  const folded = await mcp<{ id: string }>(request, "create_todo", {
    title: "A to-do the night folded",
    project,
  });
  const tagged = await mcp<{ id: string }>(request, "create_todo", {
    title: "A to-do with the smaller tag",
    project,
    tags: [`eval-${suffix}`],
  });
  const asked = [];
  for (const [from, to, title] of [
    [
      `eval-${suffix}`,
      `evals-${suffix}`,
      `Merge tag “eval-${suffix}” (6 items) into “evals-${suffix}” (92 items)?`,
    ],
    [
      "memory",
      "memories",
      "Merge tag “memory” (18 items) into “memories” (20 items)?",
    ],
    [
      "area:memory",
      "area:memories",
      "Merge tag “area:memory” (10 items) into “area:memories” (20 items)?",
    ],
  ] as const) {
    const created = await mcp<{ id: string }>(request, "create_todo", {
      title,
      project,
      tags: ["memory-question"],
    });
    asked.push({ from, to, todoId: created.id.replace("todo:", "") });
  }
  const now = Math.floor(Date.now() / 1000);
  const statements = [
    `INSERT INTO drift_runs (run_id, user_id, state, started_at, finished_at, report_json)
     VALUES ('drn_spec', 'local', 'done', ${now - 60}, ${now - 50}, ${quote(
       JSON.stringify({
         merges: FILLERS + 1,
         items: 61,
         subjects: 1,
         candidates: [
           {
             facet: "tag",
             reason: "plural",
             from: "dashboards",
             to: "dashboard",
             fromItems: 1,
             toItems: 5,
           },
         ],
       }),
     )});`,
    `INSERT INTO drift_merges (merge_id, user_id, run_id, facet, reason, from_value, to_value, items, created_at)
     VALUES ('dmg_spec_real', 'local', 'drn_spec', 'project', 'case', ${quote(variant)}, ${quote(project)}, 1, ${now - 55});`,
    `INSERT INTO drift_merge_items (merge_id, concept, item_id, had_target)
     VALUES ('dmg_spec_real', 'todo', ${quote(folded.id.replace("todo:", ""))}, 0);`,
    ...Array.from(
      { length: FILLERS },
      (_, i) =>
        `INSERT INTO drift_merges (merge_id, user_id, run_id, facet, reason, from_value, to_value, items, created_at)
         VALUES ('dmg_spec_${i}', 'local', 'drn_spec', 'tag', '${i % 2 ? "case" : "separator"}',
                 'Topic_${i}', 'topic-${i}', ${1 + (i % 7)}, ${now - 100 - i});`,
    ),
    ...asked.map(
      ({ from, to, todoId }, i) =>
        `INSERT INTO drift_questions (question_id, user_id, question_key, todo_id, payload_json, created_at, expires_at)
         VALUES ('dq_spec_${i}', 'local', 'tag:spec-${i}', ${quote(todoId)},
                 ${quote(JSON.stringify({ facet: "tag", reason: "plural", from, to, fromItems: 6, toItems: 92 }))},
                 ${now - 50 + i}, ${now + 14 * 86400});`,
    ),
  ];
  localSql(baseURL, statements.join("\n"));
  return {
    project,
    variant,
    folded: folded.id.replace("todo:", ""),
    tagged: tagged.id.replace("todo:", ""),
    suffix,
  };
}

const merged = (page: Page) =>
  page.getByRole("list", { name: "Merged spellings" }).locator(":scope > li");
const questions = (page: Page) =>
  page.getByRole("list", { name: "Questions" }).locator(":scope > li");

test("Tidy shows the night, undoes a merge in its row and answers a question", async ({
  page,
  request,
  baseURL,
}, testInfo) => {
  const night = await seedNight(request, baseURL ?? "");
  await page.setViewportSize({ width: 1280, height: 900 });
  await goto(page, "/memories/tidy");

  const sections = page.getByRole("navigation", { name: "Memories sections" });
  await expect(sections.getByRole("link", { name: "Tidy" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(
    page.getByText(
      /^Last pass .* UTC: 40 spellings folded in 61 items, 1 duplicate subject joined\.$/,
    ),
  ).toBeVisible();
  await expect(questions(page)).toHaveCount(3);
  await expect(merged(page)).toHaveCount(FILLERS + 1);
  await testInfo.attach("default-1280", {
    body: await page.screenshot({ fullPage: false }),
    contentType: "image/png",
  });

  // Undo: the newest row, which is the real one. It stays where it was and
  // its control becomes Merge again (P4, P12).
  const row = merged(page).first();
  await expect(row).toContainText(`${night.variant} → ${night.project}`);
  const before = await row.boundingBox();
  await row.getByRole("button", { name: "Undo" }).click();
  await expect(row.getByRole("button", { name: "Merge again" })).toBeVisible();
  await expect(row.getByText("Undone")).toBeVisible();
  expect((await row.boundingBox())?.y).toBe(before?.y);
  await expect
    .poll(
      () =>
        localQuery(
          baseURL ?? "",
          `SELECT project FROM todos WHERE todo_id = ${quote(night.folded)}`,
        )[0]?.project,
    )
    .toBe(night.variant);
  await row.getByRole("button", { name: "Merge again" }).click();
  await expect(row.getByRole("button", { name: "Undo" })).toBeVisible();
  await expect
    .poll(
      () =>
        localQuery(
          baseURL ?? "",
          `SELECT project FROM todos WHERE todo_id = ${quote(night.folded)}`,
        )[0]?.project,
    )
    .toBe(night.project);

  // Merge on a question folds the real to-do's tag and logs it with Undo.
  const question = questions(page).first();
  await expect(question).toContainText(`eval-${night.suffix}`);
  await expect(question).toContainText("both stay as they are");
  await question.getByRole("button", { name: "Merge" }).click();
  await expect(questions(page)).toHaveCount(2);
  await expect(merged(page)).toHaveCount(FILLERS + 2);
  await expect(merged(page).first()).toContainText(
    `eval-${night.suffix} → evals-${night.suffix}`,
  );
  expect(
    JSON.parse(
      String(
        localQuery(
          baseURL ?? "",
          `SELECT tags_json FROM todos WHERE todo_id = ${quote(night.tagged)}`,
        )[0]?.tags_json,
      ),
    ),
  ).toEqual([`evals-${night.suffix}`]);

  // Keep both closes the question for good.
  await questions(page)
    .first()
    .getByRole("button", { name: "Keep both" })
    .click();
  await expect(questions(page)).toHaveCount(1);
  await testInfo.attach("after-actions-1280", {
    body: await page.screenshot({ fullPage: false }),
    contentType: "image/png",
  });

  // The count beside Tidy follows the open questions on every Memories page.
  await goto(page, "/memories");
  await expect(
    page
      .getByRole("navigation", { name: "Memories sections" })
      .getByRole("link", { name: "Tidy" }),
  ).toHaveAccessibleDescription("1 question waiting");

  // Similar pairs left alone are one disclosure away.
  await goto(page, "/memories/tidy");
  await page.getByText("Similar, left alone (1)").click();
  await expect(
    page.getByText(/dashboards.*\(1\) and.*dashboard.*\(5\), plural/),
  ).toBeVisible();
});

test("Tidy fits a phone, says when a pass failed, and works without scripting", async ({
  browser,
  request,
  baseURL,
  session,
}, testInfo) => {
  const night = await seedNight(request, baseURL ?? "");
  localSql(
    baseURL ?? "",
    `INSERT INTO drift_runs (run_id, user_id, state, started_at, finished_at, error)
     VALUES ('drn_spec_failed', 'local', 'failed', ${Math.floor(Date.now() / 1000)}, ${Math.floor(Date.now() / 1000)}, 'D1_ERROR: too many SQL variables');`,
  );
  const context = await browser.newContext({
    baseURL,
    javaScriptEnabled: false,
    storageState: session,
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await goto(page, "/memories/tidy", false);
  await expect(page.getByRole("alert")).toContainText(
    "stopped: D1_ERROR: too many SQL variables. The merges below still stand",
  );
  await expect(merged(page)).toHaveCount(FILLERS + 1);
  expect(
    await page.evaluate("document.documentElement.scrollWidth <= innerWidth"),
  ).toBe(true);
  await testInfo.attach("default-390", {
    body: await page.screenshot({ fullPage: false }),
    contentType: "image/png",
  });

  // Without scripting, Undo is a document post that lands back on the page.
  await merged(page).first().getByRole("button", { name: "Undo" }).click();
  await expect(
    merged(page).first().getByRole("button", { name: "Merge again" }),
  ).toBeVisible();
  expect(
    localQuery(
      baseURL ?? "",
      `SELECT project FROM todos WHERE todo_id = ${quote(night.folded)}`,
    )[0]?.project,
  ).toBe(night.variant);
  await context.close();
});
