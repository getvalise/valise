import type { Locator } from "@playwright/test";
import { expect, goto, mcp, test } from "./fixtures/session";

/*
 * P10: a small link inside a row that is itself a link takes a 24px hit area,
 * so a near miss follows the small link instead of opening the row.
 */

/** What a press 11px above and below the link's centre would land on. */
async function nearMisses(link: Locator) {
  return link.evaluate((node: any) => {
    const box = node.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    return [-11, 11].map((dy) => {
      const hit = node.ownerDocument.elementFromPoint(x, y + dy);
      return hit === node || node.contains(hit);
    });
  });
}

test("a memory's type and a bookmark's host take a 24px press", async ({
  page,
  request,
}) => {
  const run = crypto.randomUUID().slice(0, 8);
  await mcp(request, "save_memory", {
    type: "decision",
    title: `Hit area ${run}`,
    body: "A type link sits on the row's own link.",
    tags: ["ui"],
    project: "valise",
  });
  await mcp(request, "save_source", {
    kind: "bookmark",
    title: `Hit area ${run}`,
    url: `https://example.com/${run}`,
    notes: "A host link sits on the row's own link.",
    project: "valise",
  });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await goto(page, `/memories?q=${run}`);
    const type = page.locator("ul.memories a.facet");
    await expect(type).toHaveText("decision");
    expect(await nearMisses(type)).toEqual([true, true]);
    // The area takes no layout space, so the facts line keeps its height.
    expect((await type.boundingBox())!.height).toBeLessThan(24);

    await goto(page, `/library?q=${run}`);
    const host = page.locator(".library-item .library-host-link");
    await expect(host).toHaveText("example.com");
    expect(await nearMisses(host)).toEqual([true, true]);
  }
});
