import { addDocuments, closeAddDialog, itemDetails } from "./fixtures/library";
import { localSql } from "./fixtures/local-d1.mjs";
import { expect, test } from "./fixtures/session";

/**
 * Pages, ADR-0026 and its amendment of 2026-11-30, at the volume the owner's
 * store will reach: 60 HTML files under one project, 5 of them a bookmark's
 * snapshot and one with four versions. Every HTML file opens for its owner
 * without publishing; sharing is a link turned on and off; snapshots live on
 * their bookmark; a row's details link never keeps another file's pane.
 */

const HTML = `<!doctype html><title>Room</title><body><h1>Room model</h1>
<script>document.body.insertAdjacentHTML("beforeend", '<p id="made">Made by a script</p>');
let stored = "none"; try { localStorage.setItem("k", "v"); stored = "yes"; } catch { stored = "blocked"; }
document.body.insertAdjacentHTML("beforeend", '<p id="storage">' + stored + "</p>");</script>`;

/** 59 synthetic HTML files, older than the uploaded one, 5 of them snapshots. */
function volume(run: string, roomId: string): string {
  const id = (prefix: string, x: string) =>
    `'${prefix}_'||lower(hex(randomblob(4)))||'-0000-4000-8000-'||printf('%012d', ${x})`;
  return `
    WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<59)
    INSERT INTO objects (object_id,user_id,r2_key,name,content_type,size,sha256,created_at)
    SELECT 'obj_${run}_'||x, a.user_id, 'synthetic/${run}/'||x, 'page-'||x||'.html',
      'text/html', 2048*x, printf('%064d', x), 1700000000+x
      FROM n JOIN assets a ON a.asset_id='${roomId}';
    INSERT INTO assets (asset_id,user_id,state,object_id,title,description,file_name,content_type,
      declared_size,project,tags_json,source_agent,source_client,created_at,updated_at,finalized_at)
    SELECT ${id("ast", "CAST(substr(o.object_id, length('obj_${run}_')+1) AS INTEGER)")},
      o.user_id,'ready',o.object_id,
      '${run} Page '||substr(o.object_id, length('obj_${run}_')+1),'',o.name,'text/html',o.size,
      '${run}','[]','synthetic-volume','playwright',o.created_at,o.created_at,o.created_at
      FROM objects o WHERE o.object_id LIKE 'obj_${run}_%';
    -- Pages 1 to 5 are snapshots: a document source links each.
    INSERT INTO sources (source_id,user_id,kind,title,url,notes,project,tags_json,revision,source_agent,source_client,created_at,updated_at)
    SELECT 'src_'||substr(a.asset_id,5), a.user_id, 'document', '${run} Bookmark '||a.title,
      'https://example.test/${run}/'||a.asset_id, '', '${run}', '[]', 1, 'synthetic-volume', 'playwright',
      a.created_at, a.created_at
      FROM assets a WHERE a.project='${run}' AND a.source_agent='synthetic-volume'
        AND CAST(substr(a.object_id, length('obj_${run}_')+1) AS INTEGER) <= 5;
    INSERT INTO source_revisions (revision_id,source_id,revision,kind,title,url,notes,project,tags_json,source_agent,source_client,created_at)
    SELECT 'srv_'||source_id,source_id,1,kind,title,url,notes,project,tags_json,source_agent,source_client,created_at
      FROM sources WHERE project='${run}';
    INSERT INTO source_revision_assets (source_id,revision,asset_id,position)
    SELECT source_id, 1, 'ast_'||substr(source_id,5), 0 FROM sources WHERE project='${run}';
    -- The uploaded page has three earlier versions; its own bytes are the fourth.
    UPDATE asset_versions SET version = 4 WHERE asset_id='${roomId}';
    INSERT INTO objects (object_id,user_id,r2_key,name,content_type,size,sha256,created_at)
    SELECT 'obj_${run}_v'||x, a.user_id, 'synthetic/${run}/v'||x, 'room.html', 'text/html', 900+x,
      printf('%064d', 100+x), 1699990000+x
      FROM (SELECT 1 AS x UNION ALL SELECT 2 UNION ALL SELECT 3) JOIN assets a ON a.asset_id='${roomId}';
    INSERT INTO asset_versions (asset_id,version,object_id,file_name,note,source_agent,source_client,created_at)
    SELECT '${roomId}', x, 'obj_${run}_v'||x, 'room.html', 'Version '||x||' of the room.', 'claude-code', 'oauth', 1699990000+x
      FROM (SELECT 1 AS x UNION ALL SELECT 2 UNION ALL SELECT 3);
    -- A stylesheet beside the page, in its folder.
    INSERT INTO objects (object_id,user_id,r2_key,name,content_type,size,sha256,created_at)
    SELECT 'obj_${run}_css', user_id, 'synthetic/${run}/css', 'room.css', 'text/css', 120, printf('%064d', 999), 1699999999
      FROM assets WHERE asset_id='${roomId}';
    INSERT INTO assets (asset_id,user_id,state,object_id,title,description,file_name,content_type,
      declared_size,project,tags_json,source_agent,source_client,created_at,updated_at,finalized_at)
    SELECT ${id("ast", "777")}, user_id, 'ready', 'obj_${run}_css', 'room.css', '', 'room.css', 'text/css',
      120, NULL, '[]', 'synthetic-volume', 'playwright', 1699999999, 1699999999, 1699999999
      FROM assets WHERE asset_id='${roomId}';
    UPDATE asset_folder_files SET folder_id='${roomId}'
      WHERE asset_id=(SELECT asset_id FROM assets WHERE object_id='obj_${run}_css');`;
}

test("Pages at volume: open without publishing, share and stop, versions, snapshots on their bookmark", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(120_000);
  const run = `pages${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const title = `${run} Room`;
  await page.goto("/library?view=documents");
  const upload = await addDocuments(page);
  await upload.getByLabel(/^File, up to/).setInputFiles({
    name: "room.html",
    mimeType: "text/html",
    buffer: Buffer.from(HTML),
  });
  await upload.getByLabel("Title", { exact: true }).fill(title);
  await upload.getByRole("button", { name: "Upload", exact: true }).click();
  await expect(
    upload.getByRole("list", { name: "Upload results" }),
  ).toContainText("room.html: Uploaded");
  await closeAddDialog(page);
  const uploaded = page.locator(".library-item", {
    has: page.getByRole("heading", { name: title, exact: true }),
  });
  const roomId = (
    await uploaded.locator('input[name="id"]').first().inputValue()
  ).slice(6);
  await localSql(
    baseURL ?? "",
    `UPDATE assets SET project='${run}' WHERE asset_id='${roomId}';${volume(run, roomId)}`,
  );

  // Default view: 55 pages (60 HTML files less 5 snapshots; the room's
  // stylesheet has no project), thirty to a page, each dated.
  await page.goto(`/library?view=pages&project=${run}`);
  const pages = page.getByRole("region", { name: "Pages", exact: true });
  const rows = pages.locator(".library-item");
  await expect(rows).toHaveCount(30);
  await expect(
    page.getByRole("link", { name: "Pages (30+)", exact: true }),
  ).toBeVisible();
  await expect(rows.locator("time")).toHaveCount(30);
  const room = pages.locator(".library-item", {
    has: page.getByRole("heading", { name: title, exact: true }),
  });
  await expect(room.locator(".library-file-meta")).toContainText("· v4 ·");
  await expect(room.locator(".library-file-meta")).toContainText("Updated");
  // A type with no extractor says nothing about extraction, on any row.
  await expect(pages).not.toContainText("Text extraction is not available");
  await expect(pages.getByText("Processing details")).toHaveCount(0);
  for (const snapshot of [1, 2, 3, 4, 5])
    await expect(
      pages.getByRole("heading", {
        name: `${run} Page ${snapshot}`,
        exact: true,
      }),
    ).toHaveCount(0);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(room).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath(`pages-list-${width}.png`),
    });
  }
  await page.setViewportSize({ width: 1280, height: 900 });

  // Primary action: Open page, on the row, with nothing published.
  const [fromRow] = await Promise.all([
    page.waitForEvent("popup"),
    room.getByRole("link", { name: `Open page ${title}` }).click(),
  ]);
  await expect(fromRow.locator("#made")).toHaveText("Made by a script");
  await expect(fromRow.locator("#storage")).toHaveText("blocked");
  expect(fromRow.url()).toMatch(/\/v\/ast_[0-9a-f-]{36}\/4\/\d+\/[\w-]{43}\/$/);
  await fromRow.close();

  // The pane: Open page first, sharing off, versions on one line, the
  // stylesheet behind a closed disclosure, no extraction noise.
  await itemDetails(room);
  const pane = room.locator(".library-item-details");
  await expect(pane.locator(".library-page")).toContainText(
    "Not shared. Only you can open it.",
  );
  await expect(pane).not.toContainText("Off removes the link");
  await expect(pane).not.toContainText("No extracted text yet");
  await expect(pane).not.toContainText("Searchable content");
  await expect(pane.getByRole("button", { name: "Process file" })).toHaveCount(
    0,
  );
  await expect(pane.locator(".library-beside > summary")).toHaveText(
    "1 file beside it",
  );
  await expect(pane.getByRole("link", { name: "room.css" })).toBeHidden();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await pane.locator(".library-page").scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath(`page-pane-${width}.png`),
    });
  }
  await page.setViewportSize({ width: 1280, height: 900 });

  // Share link, copy, open it signed out; Stop sharing kills it.
  await pane.getByRole("button", { name: `Share a link to ${title}` }).click();
  const link = pane.locator(".library-page-url");
  await expect(link).toHaveText(/\/p\/[\w-]{22}\/$/);
  await expect(room.locator(".library-page-badge")).toHaveText("Shared");
  await expect(pane.getByRole("button", { name: "Copy link" })).toBeVisible();
  const shared = (await link.textContent()) ?? "";
  const stranger = await browser.newContext();
  const visitor = await stranger.newPage();
  await visitor.goto(shared);
  await expect(visitor.locator("#made")).toHaveText("Made by a script");
  await pane.getByRole("button", { name: `Stop sharing ${title}` }).click();
  await expect(room.locator(".library-page-badge")).toHaveCount(0);
  await expect(pane.locator(".library-page")).toContainText("Not shared.");
  expect((await visitor.goto(shared))?.status()).toBe(404);
  await stranger.close();

  // Versions: one line, a table on request, newest first.
  await pane.getByRole("link", { name: /4 saved versions/ }).click();
  const history = page.getByRole("dialog", { name: `History of ${title}` });
  await expect(history).toBeVisible();
  await expect(history.locator("tbody tr")).toHaveCount(4);
  await expect(history.locator("tbody tr").nth(1)).toContainText(
    "Version 3 of the room.",
  );
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({
      path: testInfo.outputPath(`versions-${width}.png`),
    });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.keyboard.press("Escape");
  await expect(history).toBeHidden();

  // Older pages: the rest, 25.
  await page
    .getByRole("link", { name: "Older HTML files", exact: true })
    .click();
  await expect(page).toHaveURL(/pagesAfter=/);
  await expect(rows).toHaveCount(25);

  // A snapshot lives on its bookmark.
  await page.goto(`/library?project=${run}`);
  const bookmarks = page.getByRole("region", {
    name: "Saved pages",
    exact: true,
  });
  const bookmark = bookmarks.locator(".library-item", {
    has: page.getByRole("heading", { name: `${run} Bookmark ${run} Page 3` }),
  });
  await expect(bookmark.locator(".library-byline")).toContainText("Snapshot");
  await itemDetails(bookmark);
  const section = bookmark.getByRole("region", { name: "Snapshot" });
  await expect(section).toContainText("The full page as it looked on");
  await expect(
    section.getByRole("link", { name: "View snapshot" }),
  ).toHaveAttribute("href", /^\/library\/archive\/ast_[0-9a-f-]{36}$/);
  await expect(
    bookmark
      .getByRole("region", { name: "Attached documents" })
      .locator("ul.attachments > li"),
  ).toHaveCount(0);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await section.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath(`bookmark-snapshot-${width}.png`),
    });
  }
  await page.setViewportSize({ width: 1280, height: 900 });

  // Documents leaves the snapshots out too.
  await page.goto(`/library?view=documents&project=${run}`);
  const documents = page.getByRole("region", {
    name: "Documents",
    exact: true,
  });
  await expect(
    documents.getByRole("heading", { name: `${run} Page 3`, exact: true }),
  ).toHaveCount(0);

  // The owner's state bug: a folder file's processing pane must not follow
  // the next row. Open the room's stylesheet, then the next row.
  const folder = documents.locator(".library-item", {
    has: page.getByRole("heading", { name: title, exact: true }),
  });
  await itemDetails(folder);
  await folder
    .getByRole("list", { name: "Files in this folder" })
    .getByRole("link", { name: "room.css" })
    .click();
  await expect(page).toHaveURL(/[?&]processing=ast_/);
  const next = documents.locator(".library-item", {
    has: page.getByRole("heading", { name: `${run} Page 59`, exact: true }),
  });
  const href =
    (await next
      .locator(":scope > .library-item-details > .library-details-link")
      .getAttribute("href")) ?? "";
  expect(href).not.toContain("processing=");
  await page.goto(href);
  await expect(next.locator(":scope > .library-item-details")).toHaveAttribute(
    "data-expanded",
    "true",
  );
  await expect(
    page.getByRole("list", { name: "Files in this folder" }),
  ).not.toContainText("room.css");
});
