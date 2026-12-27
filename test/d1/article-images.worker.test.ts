import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
  articleImageUrls,
  MAX_ARTICLE_IMAGES,
  maintainArticleImages,
  readArticleImages,
} from "~/concepts/article-images";
import { PASTE_HTML_EXTRACTOR } from "~/concepts/source-articles";
import { extractPage } from "~/concepts/source-fetch";
import { captureBookmark, pastedArticle } from "~/concepts/source-paste";
import { deleteSource, saveSource } from "~/concepts/sources";
import { withoutRemoteImages } from "~/features/library/presentation";
import { readObject } from "~/r2/objects";

// Real D1, R2 and HTMLRewriter. The image host is a double: no real site
// was asked, so this says nothing about hotlink or bot protection.
const provenance = {
  userId: "local",
  agent: "vitest",
  client: "test",
  session: null,
};
const words = (count: number) =>
  Array.from({ length: count }, (_, at) => `hedgerow${at}`).join(" ");
const base = "https://example.org/2026/hedges.html";
const page = (body: string) =>
  `<html><head><title>Hedges</title></head><body><nav><img src="/logo.png">Menu</nav><article><h1>Hedges</h1><p>${words(160)}</p>${body}</article></body></html>`;

const png = (size: number) =>
  new Response(new Uint8Array(size).fill(7), {
    headers: { "content-type": "image/png" },
  });

function host(answers: Record<string, () => Response>) {
  const calls: string[] = [];
  return {
    calls,
    fetcher: async (url: string) => {
      calls.push(url);
      return answers[url]?.() ?? new Response("gone", { status: 404 });
    },
  };
}

const share = async (body: string, url = `${base}?${crypto.randomUUID()}`) =>
  (
    await captureBookmark(
      env,
      { url, title: "Hedges", pasted: page(body) },
      provenance,
    )
  ).source;

const dueAgain = (sourceId: string) =>
  env.DB.prepare(
    "UPDATE source_article_images SET due_at = 1 WHERE source_id = ?",
  )
    .bind(sourceId)
    .run();

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM source_article_images").run();
});

describe("a page as Markdown", () => {
  const markdown = async (body: string) =>
    (await extractPage(page(body), base)).article.markdown.slice(
      words(160).length + 2,
    );

  it("keeps pictures where they were, with absolute addresses", async () => {
    expect(
      await markdown(
        `<p>Before</p><figure><img src="/a (1).jpg" alt="A [laid] hedge"><figcaption>Winter</figcaption></figure><p>After</p>`,
      ),
    ).toBe(
      "Before\n\n![A \\[laid\\] hedge](https://example.org/a%20%281%29.jpg)\n\nWinter\n\nAfter",
    );
  });

  it("reads a lazy picture's real address and leaves out trackers and icons", async () => {
    expect(
      await markdown(
        `<p><img src="data:image/gif;base64,R0" data-src="b.webp" alt="b"></p><p><img srcset="s.jpg 400w, l.jpg 1600w" alt="c"></p><p>Pixel<img src="https://t.example/p.gif" width="1" height="1"> smile<img src="/e.png" alt="😀" width="16" height="16"></p>`,
      ),
    ).toBe(
      "![b](https://example.org/2026/b.webp)\n\n![c](https://example.org/2026/l.jpg)\n\nPixel smile 😀",
    );
  });

  it("keeps headings, lists, quotes, code, links and line breaks, and joins wrapped lines", async () => {
    expect(
      await markdown(
        `<h2>Laying</h2><p>Cut the\n      stems <strong>low </strong>and <a href="/bend">bend &amp; tie</a>.<br>Then wait.</p><ul><li>Hazel</li><li>Blackthorn<ol><li>March</li></ol></li></ul><blockquote><p>Slow work</p></blockquote><pre><code>if (a &lt; b) {\n  cut();\n}</code></pre><p>2026. A year * of # hedges</p>`,
      ),
    ).toBe(
      [
        "## Laying",
        "Cut the stems **low** and [bend & tie](https://example.org/bend).\\\nThen wait.",
        "-   Hazel\n-   Blackthorn\n    1.  March",
        "> Slow work",
        "```\nif (a < b) {\n  cut();\n}\n```",
        "2026\\. A year \\* of # hedges",
      ].join("\n\n"),
    );
  });

  it("shows a picture that is itself a link as the picture", async () => {
    expect(
      await markdown(
        `<p><a href="/full.jpg"><img src="/small.jpg" alt="x"></a></p>`,
      ),
    ).toBe("![x](https://example.org/small.jpg)");
  });
});

describe("a saved article's images", () => {
  it("copies the pictures a shared page names, and never reads the page", async () => {
    const source = await share(
      `<p><img src="/one.png" alt="One"></p><p>and</p><p><img src="/two.svg" alt="Two"></p>`,
    );
    const { calls, fetcher } = host({
      "https://example.org/one.png": () => png(2000),
      "https://example.org/two.svg": () =>
        new Response("<svg/>", {
          headers: { "content-type": "image/svg+xml" },
        }),
    });
    expect(await maintainArticleImages(env, fetcher)).toEqual({
      sourceId: source.sourceId,
      kept: 1,
      refused: 1,
      waiting: 0,
    });
    expect(calls.sort()).toEqual([
      "https://example.org/one.png",
      "https://example.org/two.svg",
    ]);
    const { images, pending } = await readArticleImages(
      env.DB,
      "local",
      source.sourceId,
    );
    expect(pending).toBe(false);
    const [one, two] = images;
    expect(two).toEqual({
      url: "https://example.org/two.svg",
      refused: expect.stringContaining("image/svg+xml"),
    });
    if (!("objectId" in one)) throw new Error("not kept");
    const served = await readObject(env, "local", one.objectId);
    expect(served?.metadata).toMatchObject({
      contentType: "image/png",
      size: 2000,
    });
    expect(await readObject(env, "someone-else", one.objectId)).toBeNull();
    expect(
      withoutRemoteImages(
        "![One](https://example.org/one.png) ![Two](https://example.org/two.svg)",
        images,
      ),
    ).toBe(
      `![One](/files/${one.objectId}) [Image: Two](https://example.org/two.svg)`,
    );
    // Not a file of the owner's: no asset row, so no list or search shows it.
    expect(
      await env.DB.prepare("SELECT 1 FROM assets WHERE object_id = ?")
        .bind(one.objectId)
        .first(),
    ).toBeNull();
    // Nothing is due, so the next tick asks nobody.
    expect((await maintainArticleImages(env, fetcher)).sourceId).toBeNull();
    expect(calls).toHaveLength(2);
  });

  it("keeps an AVIF picture, which some sites send whatever is asked for", async () => {
    const source = await share(`<img src="/new.webp">`);
    await maintainArticleImages(
      env,
      async () =>
        new Response(new Uint8Array(50), {
          headers: { "content-type": "image/avif" },
        }),
    );
    const [image] = (await readArticleImages(env.DB, "local", source.sourceId))
      .images;
    if (!("objectId" in image)) throw new Error("not kept");
    expect(
      (await readObject(env, "local", image.objectId))?.metadata,
    ).toMatchObject({ contentType: "image/avif", name: "new.avif" });
  });

  it("settles a long article over several ticks, and stops at the limit", async () => {
    const count = MAX_ARTICLE_IMAGES + 2;
    const source = await share(
      Array.from({ length: count }, (_, i) => `<img src="/n${i}.png">`).join(
        "",
      ),
    );
    const fetcher = async () => png(100);
    let ticks = 0;
    while ((await maintainArticleImages(env, fetcher)).sourceId) ticks++;
    expect(ticks).toBe(Math.ceil(MAX_ARTICLE_IMAGES / 16));
    const { images } = await readArticleImages(
      env.DB,
      "local",
      source.sourceId,
    );
    expect(images.filter((image) => "objectId" in image)).toHaveLength(
      MAX_ARTICLE_IMAGES,
    );
    expect(images).toHaveLength(count);
  });

  it("holds an article to the account's allowance", async () => {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO users (user_id, email, role, created_at) VALUES ('small', 'small@example.org', 'member', 0)",
    ).run();
    const { article } = await pastedArticle(
      page(["a", "b", "c", "d"].map((n) => `<img src="/${n}.png">`).join("")),
      base,
    );
    if (!article) throw new Error("no article");
    const source = await saveSource(
      env,
      { kind: "bookmark", title: "Hedges", url: base, article },
      { ...provenance, userId: "small" },
    );
    const size = 900 * 1024;
    const { fetcher } = host({
      "https://example.org/a.png": () => png(size),
      "https://example.org/b.png": () => png(1024 * 1024 + 1),
      "https://example.org/c.png": () => png(size),
      "https://example.org/d.png": () => png(size),
    });
    // 2 MiB a bookmark and 1 MiB an image: a and c fit, d has no room.
    expect(await maintainArticleImages(env, fetcher)).toMatchObject({
      kept: 2,
      refused: 2,
      waiting: 0,
    });
    expect(
      (await readArticleImages(env.DB, "small", source.sourceId)).images.map(
        (image) => "objectId" in image,
      ),
    ).toEqual([true, false, true, false]);
  });

  it("tries a silent site three times, an hour apart, then leaves a link", async () => {
    const source = await share(`<img src="/late.png">`);
    let up = false;
    const fetcher = async () => {
      if (!up) throw new Error("connection reset");
      return png(10);
    };
    for (let attempt = 1; attempt <= 3; attempt++) {
      const report = await maintainArticleImages(env, fetcher);
      expect(report).toMatchObject(
        attempt < 3 ? { waiting: 1, refused: 0 } : { waiting: 0, refused: 1 },
      );
      expect((await maintainArticleImages(env, fetcher)).sourceId).toBeNull();
      if (attempt < 3) await dueAgain(source.sourceId);
    }
    // Sharing the page again with new text asks once more.
    up = true;
    await share(`<img src="/late.png"><p>More</p>`, source.url ?? "");
    await env.DB.prepare(
      "UPDATE source_article_images SET images_json = '[]'",
    ).run();
    expect(await maintainArticleImages(env, fetcher)).toMatchObject({
      kept: 1,
    });
  });

  it("keeps copies a new version still shows, drops the rest, and deletes with the bookmark", async () => {
    const url = `${base}?${crypto.randomUUID()}`;
    const source = await share(`<img src="/a.png"><img src="/b.png">`, url);
    const { calls, fetcher } = host({
      "https://example.org/a.png": () => png(10),
      "https://example.org/b.png": () => png(20),
    });
    const held = async () =>
      (
        await readArticleImages(env.DB, "local", source.sourceId)
      ).images.flatMap((image) =>
        "objectId" in image ? [image.objectId] : [],
      );
    await maintainArticleImages(env, fetcher);
    const [a, b] = await held();
    await share(`<p>Shorter</p><img src="/a.png">`, url);
    await maintainArticleImages(env, fetcher);
    expect(await held()).toEqual([a]);
    expect(calls).toHaveLength(2);
    expect(await readObject(env, "local", b)).toBeNull();

    expect(await deleteSource(env.DB, "local", source.sourceId)).toBe(true);
    expect(await readObject(env, "local", a)).toBeNull();
    expect(
      await env.DB.prepare(
        "SELECT 1 FROM source_article_images WHERE source_id = ?",
      )
        .bind(source.sourceId)
        .first(),
    ).toBeNull();
  });

  it("queues articles from any client that name images, and only those", async () => {
    const save = async (markdown: string) => {
      const { article } = await pastedArticle(words(200));
      if (!article) throw new Error("no article");
      return saveSource(
        env,
        {
          kind: "bookmark",
          title: "Extension",
          url: `${base}?${crypto.randomUUID()}`,
          article: { ...article, markdown, extractor: "defuddle-0.19" },
        },
        provenance,
      );
    };
    await save("No pictures, one [link](https://example.org/a)");
    const pictured = await save('![x](https://example.org/x.png "Title") text');
    const { results } = await env.DB.prepare(
      "SELECT source_id AS id FROM source_article_images",
    ).all<{ id: string }>();
    expect(results).toEqual([{ id: pictured.sourceId }]);
  });

  it("names a shared page's extractor, and reads image addresses once each", async () => {
    const pasted = await pastedArticle(page(`<img src="/a.png">`), base);
    expect(pasted.article?.extractor).toBe(PASTE_HTML_EXTRACTOR);
    expect(
      articleImageUrls(
        "![a](https://e.org/a.png) ![b](/files/obj_1) ![a](https://e.org/a.png)",
      ),
    ).toEqual(["https://e.org/a.png"]);
  });
});
