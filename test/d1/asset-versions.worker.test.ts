import { env } from "cloudflare:test";
import { afterEach, expect, it } from "vitest";
import { listAssetFolders } from "~/concepts/asset-folders";
import {
  AssetRefused,
  listAssetsPage,
  listAssetVersions,
  readAsset,
} from "~/concepts/assets";
import { storeAssetBytes, uploadAssetFile } from "~/concepts/library";

/**
 * ADR-0026, amendment of 2026-11-30: a file keeps its versions, and an HTML
 * file a source links is that source's snapshot, left out of Pages and
 * Documents. The MCP and HTTP paths are test/mcp/pages.worker.test.ts.
 */

const store = {
  DB: env.DB,
  BUNDLES: env.BUNDLES,
  TOKEN_PEPPER: "versions-test",
};
const provenance = {
  userId: "local",
  agent: "vitest",
  client: "vitest",
  session: null,
};
const upload = (name: string, type: string, body = `original ${name}`) =>
  uploadAssetFile(
    store,
    new File([body], name, { type }),
    { title: name },
    provenance,
  );
const bytes = (text: string) =>
  new TextEncoder().encode(text).buffer as ArrayBuffer;

afterEach(async () => {
  for (const table of [
    "source_revision_assets",
    "source_revisions",
    "sources",
    "search_docs",
    "assets",
    "asset_folders",
    "objects",
  ])
    await env.DB.prepare(`DELETE FROM ${table}`).run();
});

it("writes version 1 for every new file, whatever path stored it", async () => {
  const file = await upload("notes.txt", "text/plain");
  expect(file.version).toBe(1);
  const versions = await listAssetVersions(env.DB, "local", file.assetId);
  expect(versions).toMatchObject([
    { version: 1, objectId: file.objectId, fileName: "notes.txt", note: "" },
  ]);
  // A row written straight to the table, as an import or an older Worker
  // would, gets its version 1 from the trigger.
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO objects (object_id,user_id,r2_key,name,content_type,size,sha256,created_at)
       VALUES ('obj_direct','local','direct','direct.txt','text/plain',3,'abc',1)`,
    ),
    env.DB.prepare(
      `INSERT INTO assets (asset_id,user_id,state,object_id,title,file_name,content_type,declared_size,source_agent,source_client,created_at,updated_at,finalized_at)
       VALUES ('ast_00000000-0000-4000-8000-000000000001','local','ready','obj_direct','Direct','direct.txt','text/plain',3,'import','import',1,1,1)`,
    ),
  ]);
  expect(
    await listAssetVersions(
      env.DB,
      "local",
      "ast_00000000-0000-4000-8000-000000000001",
    ),
  ).toMatchObject([{ version: 1, objectId: "obj_direct" }]);
});

it("appends a version under the same id and refuses another type", async () => {
  const file = await upload("room.html", "text/html", "<p>one</p>");
  const second = await storeAssetBytes(
    store,
    {
      fileName: "room.html",
      contentType: "text/html",
      versionOf: file.assetId,
      versionNote: "Second.",
    },
    bytes("<p>two</p>"),
    provenance,
  );
  expect(second.assetId).toBe(file.assetId);
  expect(second.version).toBe(2);
  expect(second.objectId).not.toBe(file.objectId);
  expect(
    (await listAssetVersions(env.DB, "local", file.assetId)).map((v) => [
      v.version,
      v.note,
    ]),
  ).toEqual([
    [2, "Second."],
    [1, ""],
  ]);
  await expect(
    storeAssetBytes(
      store,
      {
        fileName: "room.txt",
        contentType: "text/plain",
        versionOf: file.assetId,
      },
      bytes("two"),
      provenance,
    ),
  ).rejects.toThrow(AssetRefused);
  const rows = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM assets WHERE user_id = 'local'",
  ).first<{ n: number }>();
  expect(rows?.n).toBe(1);
  expect((await readAsset(env.DB, "other", file.assetId))?.version).toBe(
    undefined,
  );
});

it("leaves a bookmark's snapshot out of Pages and Documents", async () => {
  const made = await upload("made.html", "text/html");
  const captured = await upload("captured.html", "text/html");
  const pdf = await upload("paper.pdf", "application/pdf");
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO sources (source_id,user_id,kind,title,url,revision,source_agent,source_client,created_at,updated_at)
       VALUES ('src_00000000-0000-4000-8000-000000000001','local','document','Captured','https://example.test/',1,'t','t',1,1)`,
    ),
    env.DB.prepare(
      `INSERT INTO source_revisions (revision_id,source_id,revision,kind,title,url,source_agent,source_client,created_at)
       VALUES ('srv_1','src_00000000-0000-4000-8000-000000000001',1,'document','Captured','https://example.test/','t','t',1)`,
    ),
    // The PDF is linked too: only an HTML file becomes a snapshot.
    env.DB.prepare(
      `INSERT INTO source_revision_assets (source_id,revision,asset_id,position)
       VALUES ('src_00000000-0000-4000-8000-000000000001',1,?,0),
              ('src_00000000-0000-4000-8000-000000000001',1,?,1)`,
    ).bind(captured.assetId, pdf.assetId),
  ]);
  const pages = await listAssetsPage(env.DB, "local", false, {
    contentType: "text/html",
  });
  expect(pages.items.map((asset) => asset.assetId)).toEqual([made.assetId]);
  const folders = await listAssetFolders(env.DB, "local", false);
  expect(folders.items.map((folder) => folder.folderId).sort()).toEqual(
    [made.assetId, pdf.assetId].sort(),
  );
});
