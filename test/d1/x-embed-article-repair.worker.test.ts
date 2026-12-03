import { env } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import { readSourceArticle } from "~/concepts/source-articles";
import { enrichSource } from "~/concepts/source-enrichment";
import migration from "../../drizzle/0090_x_embed_article_repair.sql?raw";

/**
 * The by-hand repair of ADR-0015's amendment of 2026-12-03, run on rows
 * shaped like production's that day: an X bookmark whose notes hold the post
 * and an X Article, and one whose notes hold the post, each with the drain's
 * 30-word embed article at revision 1. The migration already ran, as a
 * no-op, when this file's database was migrated; here it runs again after
 * the rows exist, then a second time to show it changes nothing more.
 */

const ARTICLE_SOURCE = "src_9df89ca2-a356-4e73-ab8a-76a8365e7223";
const POST_SOURCE = "src_b1aae030-9a4d-429c-a0fb-7c7134dbdf82";
const OTHER_SOURCE = "src_00000000-0000-4000-8000-0000000000aa";
const POST = `Saved from X bookmarks. Posted 2026-11-21 by Harrison Chase (@hwchase17).

> all our agents at langchain (internal GTM & content agents, LangSmith Engine) have a learning loop with similar pieces
>
> wrote about what we think makes up a "knowledge factory"`;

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

afterEach(async () => {
  for (const table of [
    "source_enrichments",
    "source_articles",
    "source_revision_assets",
    "source_revisions",
    "sources",
    "search_docs",
    "assets",
    "objects",
  ])
    await env.DB.prepare(`DELETE FROM ${table}`).run();
});

async function xBookmark(sourceId: string, url: string, notes: string) {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO sources (source_id,user_id,kind,title,url,notes,project,tags_json,revision,source_agent,source_client,published_at,created_at,updated_at,enrichment_due_at)
       VALUES (?, 'local', 'bookmark', '@someone: a post', ?, ?, 'x-bookmarks', '["x-bookmark"]', 1, 'claude-code', 'oauth', 1795279242, 100, 100, NULL)`,
    ).bind(sourceId, url, notes),
    env.DB.prepare(
      `INSERT INTO source_revisions (revision_id,source_id,revision,kind,title,url,notes,project,tags_json,source_agent,source_client,created_at)
       VALUES (?, ?, 1, 'bookmark', '@someone: a post', ?, ?, 'x-bookmarks', '["x-bookmark"]', 'claude-code', 'oauth', 100)`,
    ).bind(`srv_${sourceId.slice(4)}`, sourceId, url, notes),
    env.DB.prepare(
      `INSERT INTO search_docs (doc_key,user_id,concept,concept_id,project,title,body,tags,updated_at)
       VALUES ('source:' || ?1, 'local', 'source', ?1, 'x-bookmarks', '@someone: a post', 'the first 280 characters', 'x-bookmark', 100)`,
    ).bind(sourceId),
    env.DB.prepare(
      `INSERT INTO source_articles (source_id,revision,user_id,detected,markdown,text,word_count,page_word_count,extractor,created_at)
       VALUES (?, 1, 'local', 1, 'the first 280 characters', 'the first 280 characters', 30, 30, 'valise-x-embed-1', 139)`,
    ).bind(sourceId),
  ]);
}

it("moves the X Article out of notes, drops the embed stand-in, and leaves other sources alone", async () => {
  await xBookmark(
    ARTICLE_SOURCE,
    "https://x.com/hwchase17/status/1991943962112426099",
    `${POST}\n\nX Article:\n\n> **How to build a knowledge factory**\n>\n> In order to make AI work...`,
  );
  await xBookmark(
    POST_SOURCE,
    "https://x.com/ctatedev/status/1992478003410948469",
    "Weekend project: https://ui-feed.dev",
  );
  await xBookmark(
    OTHER_SOURCE,
    "https://x.com/someone/status/1",
    "A post that is not one of the ten.",
  );
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO objects (object_id,user_id,r2_key,name,content_type,size,sha256,created_at)
       VALUES ('obj_photo','local','k/photo','photo.jpg','image/jpeg',10,'x',100)`,
    ),
    env.DB.prepare(
      `INSERT INTO assets (asset_id,user_id,state,object_id,title,description,file_name,content_type,declared_size,source_agent,source_client,created_at,updated_at,finalized_at)
       VALUES ('ast_photo','local','ready','obj_photo','Photo','','photo.jpg','image/jpeg',10,'t','t',100,100,100)`,
    ),
    env.DB.prepare(
      `INSERT INTO source_revision_assets (source_id,revision,asset_id,position) VALUES (?, 1, 'ast_photo', 0)`,
    ).bind(ARTICLE_SOURCE),
  ]);

  // As in production: the drain had cleared every one of them.
  await env.DB.prepare("UPDATE sources SET enrichment_due_at = NULL").run();

  for (let run = 0; run < 2; run++)
    await env.DB.batch(statements(migration).map((sql) => env.DB.prepare(sql)));

  // The X Article's bookmark: revision 2, the post in notes, its photo kept,
  // and the Article as its newest article.
  const head = await env.DB.prepare(
    `SELECT revision, notes, enrichment_due_at AS due,
       (SELECT notes FROM source_revisions r WHERE r.source_id = s.source_id AND r.revision = 2) AS revised,
       (SELECT group_concat(asset_id) FROM source_revision_assets r WHERE r.source_id = s.source_id AND r.revision = 2) AS linked
     FROM sources s WHERE source_id = ?`,
  )
    .bind(ARTICLE_SOURCE)
    .first();
  expect(head).toEqual({
    revision: 2,
    notes: POST,
    due: 0,
    revised: POST,
    linked: "ast_photo",
  });
  const article = await readSourceArticle(env.DB, "local", ARTICLE_SOURCE);
  expect(article).toMatchObject({
    revision: 2,
    detected: true,
    extractor: "x-bookmarks-recipe",
    published: "2026-11-21T16:40:42.000Z",
  });
  expect(article?.markdown).toMatch(/^# How to build a knowledge factory\n\n/);
  expect(article?.text).not.toContain("**");
  expect(article?.wordCount).toBeGreaterThan(1000);

  // The post's bookmark: no article left, due again, notes untouched.
  expect(await readSourceArticle(env.DB, "local", POST_SOURCE)).toBeNull();
  expect(
    await env.DB.prepare(
      "SELECT revision, notes, enrichment_due_at AS due FROM sources WHERE source_id = ?",
    )
      .bind(POST_SOURCE)
      .first(),
  ).toEqual({
    revision: 1,
    notes: "Weekend project: https://ui-feed.dev",
    due: 0,
  });

  // Not one of the ten: as it was.
  expect(await readSourceArticle(env.DB, "local", OTHER_SOURCE)).toMatchObject({
    extractor: "valise-x-embed-1",
  });
  expect(
    await env.DB.prepare(
      "SELECT enrichment_due_at AS due FROM sources WHERE source_id = ?",
    )
      .bind(OTHER_SOURCE)
      .first(),
  ).toEqual({ due: null });

  // The drain then asks X for neither: one has notes, the other an article.
  const fetcher = vi.fn(async () => new Response("", { status: 500 }));
  const ai = {
    run: vi.fn(async () => ({ response: "{}" })),
  } as unknown as Pick<Ai, "run">;
  for (const sourceId of [ARTICLE_SOURCE, POST_SOURCE])
    await enrichSource({ DB: env.DB, AI: ai }, "local", sourceId, fetcher);
  expect(fetcher).not.toHaveBeenCalled();
  const indexed = await env.DB.prepare(
    "SELECT body FROM search_docs WHERE doc_key = ?",
  )
    .bind(`source:${ARTICLE_SOURCE}`)
    .first<{ body: string }>();
  expect(indexed?.body).toContain("In order to make AI work for your company");
});
