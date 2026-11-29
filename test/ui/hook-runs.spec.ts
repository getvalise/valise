import type { Page } from "@playwright/test";
import { localQuery, localSql } from "./fixtures/local-d1.mjs";
import { expect, goto, mcp, test } from "./fixtures/session";

/*
 * An entry's runs on its review page (ADR-0023, amendment of 2026-11-30),
 * at desktop and phone widths. Reports are seeded into hook_runs as the
 * runner's POST /mcp/hooks/runs would store them.
 */

const HANDOFF = {
  name: "handoff",
  event: "Stop",
  argv: ["sh", "./handoff.sh"],
  outputs: ["HANDOFF.md"],
  files: [
    { path: "handoff.sh", content: "#!/bin/sh\necho handoff > HANDOFF.md\n" },
  ],
};

const LONG_RESULT = `# Handoff\n\nBranch hook-run-reports. ${"Next: walk the runs view at 390 px and keep the screenshots. ".repeat(6)}`;

function reset(baseURL: string) {
  localSql(
    baseURL,
    `DELETE FROM hook_runs; DELETE FROM hook_runnable_decisions;
     DELETE FROM hook_runnable_versions; DELETE FROM hook_runnables;`,
  );
}

function seedRuns(baseURL: string, versionHash: string) {
  const [{ runnable_id: runnable, user_id: user }] = localQuery<{
    runnable_id: string;
    user_id: string;
  }>(
    baseURL,
    "SELECT runnable_id, user_id FROM hook_runnables WHERE name = 'handoff'",
  );
  // Three runs inside today's UTC day whatever the hour, one two days back.
  const now = Math.floor(Date.now() / 1000);
  const dayStart = now - (now % 86_400);
  const today = (fraction: number) =>
    dayStart + Math.floor((now - dayStart) * fraction);
  const rows: [string, number, string, string, number | null, string | null][] =
    [
      [
        "r1",
        dayStart - 2 * 86_400 + 3600,
        "ok",
        "dumky-mbp",
        4200,
        "HANDOFF.md written",
      ],
      ["r2", today(0.25), "ok", "cloud-vm-7", 3100, LONG_RESULT],
      [
        "r3",
        today(0.5),
        "failed",
        "dumky-mbp",
        0,
        "exited 1: fatal: not a git repository",
      ],
      ["r4", today(0.75), "ok", "dumky-mbp", null, "HANDOFF.md written"],
    ];
  localSql(
    baseURL,
    rows
      .map(
        ([id, at, outcome, machine, micro, result]) =>
          `INSERT INTO hook_runs (user_id, run_id, runnable_id, version_hash, machine, session, repo,
             started_at, duration_ms, outcome, cost_microusd, result, received_at)
           VALUES ('${user}', '${id}', '${runnable}', '${versionHash}', '${machine}',
             '1a2b3c4d-0000-4000-8000-000000000000', 'valise', ${at}, 2400, '${outcome}',
             ${micro === null ? "NULL" : micro}, ${result === null ? "NULL" : `'${result.replace(/'/g, "''")}'`}, ${at});`,
      )
      .join("\n"),
  );
}

async function noSideScroll(page: Page) {
  expect(
    await page.evaluate(
      "document.documentElement.scrollWidth <= document.documentElement.clientWidth",
    ),
  ).toBe(true);
}

for (const width of [1280, 390]) {
  test(`an entry's runs, cost per day and caps at ${width}px`, async ({
    page,
    request,
    baseURL,
  }, testInfo) => {
    if (!baseURL) throw new Error("no baseURL");
    reset(baseURL);
    await page.setViewportSize({ width, height: 900 });
    const proposed = await mcp(request, "propose_hook", HANDOFF);

    await goto(page, "/hooks?runnable=handoff");
    const runs = page.locator(".hook-runs");
    await expect(runs).toContainText("No runs yet.");

    seedRuns(baseURL, proposed.version_hash);
    await goto(page, "/hooks?runnable=handoff");
    await expect(runs).toContainText("Today: $0.0031 of $0.50, 3 of 20 runs");
    await expect(runs.locator("caption").first()).toHaveText(
      "Last 2 days with runs",
    );
    const rows = runs.locator(".run-list > li");
    await expect(rows).toHaveCount(4);
    await expect(rows.first()).toContainText("unpriced");
    await expect(rows.nth(1)).toHaveClass(/run-failed/);
    await expect(rows.nth(1)).toContainText(
      "exited 1: fatal: not a git repository",
    );
    // A long result shows its start; the rest opens in place.
    await expect(rows.nth(2).locator(".run-result")).toContainText("# Handoff");
    const long = rows.nth(2).locator("details");
    await long.locator("summary").click();
    await expect(long.locator("pre")).toContainText("keep the screenshots");
    await noSideScroll(page);
    await runs.screenshot({ path: testInfo.outputPath(`runs-${width}.png`) });
    await page.screenshot({
      path: testInfo.outputPath(`review-with-runs-${width}.png`),
      fullPage: true,
    });
  });
}
