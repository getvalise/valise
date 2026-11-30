import { env } from "cloudflare:test";
import { afterEach, expect, it } from "vitest";
import { listAssetFolders } from "~/concepts/asset-folders";
import { listAssetsPage, listAssetVersions } from "~/concepts/assets";
import migration from "../../drizzle/0086_pages_data_fold.sql?raw";

/**
 * The by-hand data fold of ADR-0026's amendment of 2026-11-30, run on rows
 * shaped like production's on that day: the Notion snapshot no source
 * linked, with fonts in its folder; the OpenCode chain of four files and the
 * Lutonhof chain of three; a private page row. The migration already ran,
 * as a no-op, when this file's database was migrated; here it runs again
 * after the rows exist.
 */

const NOTION = "ast_90153aaf-97da-4817-8506-ac6555e7bbcd";
const BOOKMARK = "src_0cdf2011-a819-4d2b-bf1d-f322a96917d5";
const OPENCODE = [
  "ast_7e81b2c4-cf64-4ab2-924e-fa526883ffbc",
  "ast_0a5c2bdb-9b45-479f-afff-d5a0fc21f0f0",
  "ast_7fb61e76-6814-41ba-8948-ac3ab80c8497",
  "ast_97118d1a-fcd2-433d-a170-e93fa735313d",
];
const LUTONHOF = [
  "ast_a3d25a90-d64f-4dcf-ae28-e2fab1e428ed",
  "ast_c986341c-4a18-498e-bcbc-58b05cf19903",
  "ast_63f5f9c9-2c24-40e8-8449-26950abad4f8",
];
const TITLES: Record<string, string> = {
  [OPENCODE[0]]: `Superseded: OpenCode agent spacing page with a single pooled trend line (use asset:${OPENCODE[1]})`,
  [OPENCODE[1]]: `Superseded: OpenCode agent spacing page with per-writer lines over all messages (use asset:${OPENCODE[2]})`,
  [OPENCODE[2]]: `Superseded: OpenCode agent spacing page that hid the overview lines on selection (use asset:${OPENCODE[3]})`,
  [OPENCODE[3]]: "Interactive D3 page: OpenCode agents dropping spaces",
  [LUTONHOF[0]]: "Lutonhof living room 3D planner (superseded)",
  [LUTONHOF[1]]: "Lutonhof living room: 3D bookshelf and furniture planner",
  [LUTONHOF[2]]:
    "Lutonhof living room: 3D bookshelf, furniture and light planner",
  [NOTION]: "A new shape for work",
};

function statements(sql: string): string[] {
  return sql
    .split("--> statement-breakpoint")
    .map((part) =>
      part
        .split("\n")
        .filter((line) => !line.trim().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter(Boolean);
}

async function file(
  assetId: string,
  name: string,
  type: string,
  createdAt: number,
  folder = assetId,
) {
  const objectId = `obj_${assetId.slice(4)}`;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO objects (object_id,user_id,r2_key,name,content_type,size,sha256,created_at)
       VALUES (?, 'local', ?, ?, ?, 10, 'x', ?)`,
    ).bind(objectId, `k/${objectId}`, name, type, createdAt),
    env.DB.prepare(
      `INSERT INTO assets (asset_id,user_id,state,object_id,title,description,file_name,content_type,declared_size,source_agent,source_client,created_at,updated_at,finalized_at)
       VALUES (?, 'local', 'ready', ?, ?, 'described', ?, ?, 10, 'claude-code', 'oauth', ?, ?, ?)`,
    ).bind(
      assetId,
      objectId,
      TITLES[assetId] ?? name,
      name,
      type,
      createdAt,
      createdAt,
      createdAt,
    ),
    env.DB.prepare(
      "UPDATE asset_folder_files SET folder_id = ? WHERE asset_id = ?",
    ).bind(folder, assetId),
  ]);
  return objectId;
}

afterEach(async () => {
  for (const table of [
    "pages",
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

it("links the snapshot, folds both chains into versions, drops the fonts and the private rows", async () => {
  await file(NOTION, "www.notion.com-5e1362502e7b.html", "text/html", 100);
  for (let i = 1; i <= 53; i++)
    await file(
      `ast_00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      `font-${String(i).padStart(3, "0")}.woff2`,
      "font/woff2",
      100 + i,
      NOTION,
    );
  for (let i = 54; i <= 65; i++)
    await file(
      `ast_00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      `img-${i}.webp`,
      "image/webp",
      100 + i,
      NOTION,
    );
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO sources (source_id,user_id,kind,title,url,revision,source_agent,source_client,created_at,updated_at)
       VALUES (?, 'local', 'bookmark', 'A new shape for work', 'https://www.notion.com/a-new-shape-for-work', 1, 'chrome', 'oauth', 130, 130)`,
    ).bind(BOOKMARK),
    env.DB.prepare(
      `INSERT INTO source_revisions (revision_id,source_id,revision,kind,title,url,source_agent,source_client,created_at)
       VALUES ('srv_existing', ?, 1, 'bookmark', 'A new shape for work', 'https://www.notion.com/a-new-shape-for-work', 'chrome', 'oauth', 130)`,
    ).bind(BOOKMARK),
  ]);
  const objects: Record<string, string> = {};
  // The head first: the older files join its folder.
  for (const index of [3, 0, 1, 2])
    objects[OPENCODE[index]] = await file(
      OPENCODE[index],
      "opencode-agent-spacing-2026-10-24.html",
      "text/html",
      200 + index,
      OPENCODE[3],
    );
  await file(
    "ast_9f57eb8c-9194-47b4-8d96-790def026576",
    "opencode-agent-spacing-2026-10-24.png",
    "image/png",
    200,
    OPENCODE[3],
  );
  for (const [index, id] of LUTONHOF.entries())
    objects[id] = await file(id, "index.html", "text/html", 300 + index);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO pages (page_id,user_id,asset_id,visibility,slug,created_at,updated_at) VALUES
       ('pg_00000000-0000-4000-8000-000000000001','local',?,'private','slugslugslugslugslug01',1,1),
       ('pg_00000000-0000-4000-8000-000000000002','local',?,'public','slugslugslugslugslug02',1,1),
       ('pg_00000000-0000-4000-8000-000000000003','local',?,'public','slugslugslugslugslug03',1,1),
       ('pg_00000000-0000-4000-8000-000000000004','local',?,'private','slugslugslugslugslug04',1,1)`,
    ).bind(OPENCODE[2], LUTONHOF[1], LUTONHOF[2], NOTION),
  ]);

  await env.DB.batch(statements(migration).map((sql) => env.DB.prepare(sql)));

  // 1. The bookmark's revision 2 links the snapshot; Pages and Documents
  //    leave it out.
  const bookmark = await env.DB.prepare(
    `SELECT s.revision, (SELECT group_concat(asset_id) FROM source_revision_assets r
       WHERE r.source_id = s.source_id AND r.revision = s.revision) AS linked
     FROM sources s WHERE source_id = ?`,
  )
    .bind(BOOKMARK)
    .first<{ revision: number; linked: string }>();
  expect(bookmark).toEqual({ revision: 2, linked: NOTION });

  // 2. Two files remain of the seven, with every version's bytes.
  const html = await listAssetsPage(env.DB, "local", false, {
    contentType: "text/html",
  });
  expect(html.items.map((asset) => asset.assetId).sort()).toEqual(
    [OPENCODE[3], LUTONHOF[2]].sort(),
  );
  const opencode = await listAssetVersions(env.DB, "local", OPENCODE[3]);
  expect(opencode.map((v) => [v.version, v.objectId, v.note])).toEqual([
    [4, objects[OPENCODE[3]], ""],
    [
      3,
      objects[OPENCODE[2]],
      "OpenCode agent spacing page that hid the overview lines on selection",
    ],
    [
      2,
      objects[OPENCODE[1]],
      "OpenCode agent spacing page with per-writer lines over all messages",
    ],
    [
      1,
      objects[OPENCODE[0]],
      "OpenCode agent spacing page with a single pooled trend line",
    ],
  ]);
  const lutonhof = await listAssetVersions(env.DB, "local", LUTONHOF[2]);
  expect(lutonhof.map((v) => [v.version, v.note])).toEqual([
    [3, ""],
    [2, "Lutonhof living room: 3D bookshelf and furniture planner"],
    [1, "Lutonhof living room 3D planner"],
  ]);
  const folder = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM asset_folder_files WHERE folder_id = ?",
  )
    .bind(OPENCODE[3])
    .first<{ n: number }>();
  expect(folder?.n).toBe(2);

  // 3. The Notion folder keeps its HTML and twelve images, no fonts.
  const notion = await env.DB.prepare(
    `SELECT COUNT(*) AS files,
            (SELECT COUNT(*) FROM assets WHERE content_type LIKE 'font/%') AS fonts,
            (SELECT COUNT(*) FROM objects WHERE content_type LIKE 'font/%') AS fontObjects
       FROM asset_folder_files WHERE folder_id = ?`,
  )
    .bind(NOTION)
    .first<{ files: number; fonts: number; fontObjects: number }>();
  expect(notion).toEqual({ files: 13, fonts: 0, fontObjects: 0 });
  expect(
    (await listAssetFolders(env.DB, "local", false)).items.map(
      (row) => row.folderId,
    ),
  ).not.toContain(NOTION);

  // 4. Only the newest Lutonhof link is left, and no private rows.
  const pages = await env.DB.prepare(
    "SELECT asset_id AS assetId, visibility FROM pages",
  ).all<{ assetId: string; visibility: string }>();
  expect(pages.results).toEqual([
    { assetId: LUTONHOF[2], visibility: "public" },
  ]);
});
