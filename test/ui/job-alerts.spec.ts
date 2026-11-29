import { localSql } from "./fixtures/local-d1.mjs";
import { expect, goto, mcp, test } from "./fixtures/session";

/**
 * Stopped unattended jobs, said in the console header and in get_brief.
 * ADR-0019, amendment of 2026-11-29. The job: notice that a backup, an
 * embedding drain or a nightly clean-up stopped, without opening its page.
 * Rows go straight into this worker's D1, because the jobs that write them
 * run on crons the suite does not fire.
 */

const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
const now = () => Math.floor(Date.now() / 1000);

function row(
  userId: string,
  job: string,
  values: {
    lastOkAt?: number | null;
    lastFailedAt?: number | null;
    error?: string | null;
    failures?: number;
    expectEvery?: number | null;
  },
) {
  const value = (v: number | string | null | undefined) =>
    v === null || v === undefined
      ? "NULL"
      : typeof v === "string"
        ? quote(v)
        : String(v);
  return `INSERT INTO job_health (user_id, job, last_ok_at, last_failed_at, last_error, failures, expect_every, updated_at)
    VALUES (${quote(userId)}, ${quote(job)}, ${value(values.lastOkAt)}, ${value(values.lastFailedAt)},
      ${value(values.error)}, ${values.failures ?? 0}, ${value(values.expectEvery)}, unixepoch());`;
}

test.beforeEach(({ baseURL }) => {
  localSql(baseURL!, "DELETE FROM job_health;");
});

test.afterEach(({ baseURL }) => {
  localSql(baseURL!, "DELETE FROM job_health;");
});

test("a page with every job well draws no alert", async ({ page, baseURL }) => {
  localSql(
    baseURL!,
    row("", "vectors", { lastOkAt: now() - 30, expectEvery: 60 }),
  );
  await goto(page, "/todos");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: "Stopped jobs" })).toHaveCount(
    0,
  );
});

test("stopped jobs read first on every page, at desktop and phone widths", async ({
  page,
  baseURL,
  request,
}) => {
  const at = now();
  localSql(
    baseURL!,
    [
      row("", "backup", {
        lastOkAt: at - 3 * 86_400,
        lastFailedAt: at - 600,
        error:
          "no complete snapshot (since:2026-11-26T03-23-00Z); the workbench has the run",
        failures: 3,
      }),
      row("", "vectors", { lastOkAt: at - 3 * 3600, expectEvery: 60 }),
      row("local", "drift_hygiene", {
        lastFailedAt: at - 120,
        error: `D1_ERROR: ${"too many SQL variables ".repeat(18)}`.slice(
          0,
          500,
        ),
        failures: 1,
        expectEvery: 86_400,
      }),
      // Another account's job is never shown here.
      row("someone-else", "drift_hygiene", {
        lastFailedAt: at,
        error: "not yours",
        failures: 1,
      }),
    ].join("\n"),
  );
  for (const [path, width] of [
    ["/todos", 1280],
    ["/memories", 1280],
    ["/todos", 390],
  ] as const) {
    await page.setViewportSize({ width, height: 800 });
    await goto(page, path);
    const alerts = page.getByRole("region", { name: "Stopped jobs" });
    await expect(alerts).toBeVisible();
    const lines = alerts.locator("p");
    await expect(lines).toHaveCount(3);
    await expect(alerts).toContainText(
      "Nightly project and tag clean-up failed",
    );
    await expect(alerts).toContainText(
      "Daily backup failed 3 runs in a row, last at",
    );
    await expect(alerts).toContainText(
      "Memory embeddings has not succeeded since",
    );
    await expect(alerts).not.toContainText("not yours");
    // A long error is cut to one bounded line.
    expect((await lines.first().textContent())!.length).toBeLessThan(260);
    // System jobs link the admin to the workbench, where the runs are.
    await expect(alerts.getByRole("link", { name: "Workbench" })).toHaveCount(
      2,
    );
    // Above the page's own heading.
    const alertsBox = await alerts.boundingBox();
    const headingBox = await page
      .getByRole("heading", { level: 1 })
      .boundingBox();
    expect(alertsBox!.y).toBeLessThan(headingBox!.y);
    expect(
      await page.evaluate(
        "document.documentElement.scrollWidth - document.documentElement.clientWidth",
      ),
    ).toBeLessThanOrEqual(1);
    await test.info().attach(`job-alerts-${width}px${path.replace("/", "-")}`, {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  }

  // get_brief says the same, first.
  const brief = await mcp<{ stopped_jobs: { job: string }[] }>(
    request,
    "get_brief",
    {},
  );
  expect(brief.stopped_jobs.map((job) => job.job).sort()).toEqual([
    "backup",
    "drift_hygiene",
    "vectors",
  ]);
});
