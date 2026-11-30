import type { Page } from "@playwright/test";
import { expect, mcp, test, goto as visit } from "./fixtures/session";

// Failed and canceled to-dos in the list and the pane. ADR-0018, amendment
// of 2026-11-29, "Console interaction contract".

const cardFor = (page: Page, id: string) =>
  page.locator(".todo-list > .todo-card", {
    has: page.locator(`input[name="id"][value="${id}"]`),
  });

for (const javaScriptEnabled of [true, false])
  test(`failed and canceled rows say so and reopen, with scripting ${javaScriptEnabled ? "on" : "off"}`, async ({
    browser,
    request,
  }) => {
    const marker = crypto.randomUUID().slice(0, 8);
    const project = `outcomes-${marker}`;
    const make = async (title: string, depends_on?: string[]) =>
      (
        await mcp(request, "create_todo", {
          title: `${title} ${marker}`,
          project,
          ...(depends_on ? { depends_on } : {}),
        })
      ).id as string;
    const prerequisite = await make("Copy the shard");
    const dependent = await make("Cut over", [prerequisite]);
    const spare = await make("Draft the announcement");
    const { token } = await mcp(request, "claim_todo", {
      id: prerequisite,
      ttl_seconds: 600,
    });
    await mcp(request, "complete_todo", {
      id: prerequisite,
      token,
      summary: "the shard refused the copy",
      outcome: "failed",
    });

    // Desktop with scripting, a phone without it.
    const context = await browser.newContext({
      javaScriptEnabled,
      viewport: javaScriptEnabled
        ? { width: 1280, height: 900 }
        : { width: 390, height: 844 },
    });
    const page = await context.newPage();
    const goto = (path: string) => visit(page, path, javaScriptEnabled);
    const list = `/todos?project=${project}`;
    const failedRow = cardFor(page, prerequisite);
    // The agent's outcome reaches D1 through the coordinator's mirror alarm.
    await expect(async () => {
      await goto(list);
      await expect(failedRow.locator(":scope > .todo-ended")).toBeVisible({
        timeout: 500,
      });
    }).toPass();

    // A failed row stays in the default list: pill, the failure as its
    // status, and the way out on the line a blocker would take.
    await expect(failedRow.locator(":scope > .todo-tags .pill")).toHaveText(
      "failed",
    );
    await expect(failedRow).toContainText("the shard refused the copy");
    await expect(failedRow.locator(":scope > .todo-ended")).toContainText(
      "Failed. Reopen it to retry, or cancel it.",
    );
    await expect(
      failedRow.getByRole("button", {
        name: `Reopen: Copy the shard ${marker}`,
      }),
    ).toBeVisible();

    // The dependent's pane says what it waits on and what clears it.
    await goto(`${list}&open=${encodeURIComponent(dependent)}`);
    const pane = page.getByRole("dialog", {
      name: `Cut over ${marker}`,
      exact: true,
    });
    await expect(
      pane.getByText(
        `Waiting on “Copy the shard ${marker}”, which failed. This stays unclaimable until it is retried or the relation is removed.`,
      ),
    ).toBeVisible();

    // Cancel the failed one from its row.
    await goto(list);
    await failedRow
      .getByRole("button", { name: `Cancel to-do: Copy the shard ${marker}` })
      .click();
    if (javaScriptEnabled) {
      // The row holds its place, read as canceled, with Reopen under the
      // pointer (P4, P12), though the revalidated list no longer sends it.
      await expect(failedRow.locator(":scope > .todo-ended")).toContainText(
        "Canceled. Nobody will pick it up.",
      );
      await page.waitForLoadState("networkidle");
      await expect(failedRow).toBeVisible();
    } else {
      // Without scripting the page reloads, and the canceled row is behind
      // the done toggle.
      await expect(failedRow).toHaveCount(0);
    }
    await goto(list);
    await expect(failedRow).toHaveCount(0);
    await page
      .getByRole("link", { name: "Show done and canceled (1)", exact: true })
      .click();
    await expect(failedRow.locator(":scope > .todo-tags .pill")).toHaveText(
      "canceled",
    );

    // The dependent now says its prerequisite was canceled.
    await goto(`${list}&open=${encodeURIComponent(dependent)}`);
    await expect(
      pane.getByText(
        `Waiting on “Copy the shard ${marker}”, which was canceled. Remove the relation, or point it at the work that replaced it.`,
      ),
    ).toBeVisible();

    // Reopen puts it back in the default list as pending.
    await goto(`${list}&done=show`);
    await failedRow
      .getByRole("button", { name: `Reopen: Copy the shard ${marker}` })
      .click();
    await expect(failedRow.locator(":scope > .todo-ended")).toHaveCount(0);
    // With scripting the post rides a fetcher; leaving first can abort it.
    await page.waitForLoadState("networkidle");
    await goto(list);
    await expect(failedRow).toBeVisible();
    await expect(failedRow.locator(":scope > .todo-tags .pill")).toHaveCount(0);

    // A pending to-do cancels from its pane, beside Block this.
    await goto(`${list}&open=${encodeURIComponent(spare)}`);
    const sparePane = page.getByRole("dialog", {
      name: `Draft the announcement ${marker}`,
      exact: true,
    });
    await expect(
      sparePane.getByRole("link", { name: "Block this" }),
    ).toBeVisible();
    await sparePane
      .getByRole("button", {
        name: `Cancel to-do: Draft the announcement ${marker}`,
      })
      .click();
    await expect(sparePane.locator(".todo-ended")).toContainText(
      "Canceled. Nobody will pick it up.",
    );
    await context.close();
  });
