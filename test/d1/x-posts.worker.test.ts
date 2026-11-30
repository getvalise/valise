import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readSourceArticle } from "~/concepts/source-articles";
import {
  enrichSource,
  readSourceEnrichment,
} from "~/concepts/source-enrichment";
import { saveSource } from "~/concepts/sources";
import {
  fetchXPost,
  syndicationToken,
  X_EXTRACTOR,
  xPostArticle,
  xPostAuthor,
  xPostTitle,
  xStatusOf,
} from "~/concepts/x-posts";

// X's embed endpoints are doubles shaped like the responses read on
// 2026-11-30; no request leaves the test. Handles and text are synthetic.
const db = env.DB;
const bindings = { DB: db, BUNDLES: env.BUNDLES };
const provenance = {
  userId: "local",
  agent: "vitest",
  client: "test",
  session: null,
};
const ID = "2126429712964866271";
const SYNDICATION = `https://cdn.syndication.twimg.com/tweet-result?id=${ID}&token=${syndicationToken(ID)}&lang=en`;
const OEMBED = `https://publish.x.com/oembed?url=https%3A%2F%2Fx.com%2Fpetrel%2Fstatus%2F${ID}&omit_script=1&dnt=true`;

function tweet(extra: Record<string, unknown> = {}) {
  return {
    __typename: "Tweet",
    id_str: ID,
    created_at: "2026-11-27T21:35:25.000Z",
    text: "Petrels at dawn &amp; dusk.\n\nNotes: https://t.co/abc https://t.co/media",
    display_text_range: [0, 52],
    entities: {
      urls: [
        {
          url: "https://t.co/abc",
          expanded_url: "https://petrel.example/notes",
        },
      ],
      media: [{ url: "https://t.co/media" }],
    },
    user: { name: "Pat Petrel", screen_name: "petrel" },
    mediaDetails: [
      {
        type: "photo",
        media_url_https: "https://pbs.twimg.com/media/dawn.jpg",
      },
      { type: "video", media_url_https: "https://pbs.twimg.com/poster.jpg" },
    ],
    ...extra,
  };
}

function x(routes: Record<string, () => Response>) {
  const calls: string[] = [];
  const fetcher = async (input: string) => {
    calls.push(input);
    return (routes[input] ?? (() => new Response("", { status: 404 })))();
  };
  return { calls, fetcher };
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const table of [
    "search_docs",
    "source_enrichments",
    "spend_daily",
    "source_articles",
    "source_revision_assets",
    "source_revisions",
    "sources",
  ])
    await db.prepare(`DELETE FROM ${table}`).run();
});

describe("X status links", () => {
  it("names the post for x.com and twitter.com links, and nothing else", () => {
    expect(xStatusOf(`https://x.com/petrel/status/${ID}?a=1&s=12`)).toEqual({
      id: ID,
      handle: "petrel",
    });
    expect(xStatusOf(`https://mobile.twitter.com/petrel/status/${ID}`)).toEqual(
      { id: ID, handle: "petrel" },
    );
    expect(xStatusOf(`https://x.com/i/web/status/${ID}`)).toEqual({
      id: ID,
      handle: null,
    });
    expect(xStatusOf("https://x.com/petrel")).toBeNull();
    expect(
      xStatusOf(`https://x.com.evil.example/petrel/status/${ID}`),
    ).toBeNull();
    expect(xStatusOf(`https://example.org/petrel/status/${ID}`)).toBeNull();
    expect(xStatusOf(null)).toBeNull();
  });

  it("computes the embed script's syndication token", () => {
    // The value X's embed script sends for this id, read on 2026-11-30.
    expect(syndicationToken(ID)).toBe("55kdj977p3");
  });
});

describe("fetchXPost", () => {
  it("reads the syndication JSON: text with links expanded, author, date and photos", async () => {
    const { calls, fetcher } = x({
      [SYNDICATION]: () => Response.json(tweet()),
    });
    const post = await fetchXPost({ id: ID, handle: "petrel" }, fetcher);
    expect(post).toEqual({
      id: ID,
      handle: "petrel",
      name: "Pat Petrel",
      text: "Petrels at dawn & dusk.\n\nNotes: https://petrel.example/notes",
      quoted: null,
      published: "2026-11-27T21:35:25.000Z",
      truncated: false,
      images: ["https://pbs.twimg.com/media/dawn.jpg?name=large"],
      via: "syndication",
    });
    // Never x.com, and never a robots.txt: the owner's decision of 2026-11-30.
    expect(calls).toEqual([SYNDICATION]);
    expect(xPostTitle(post!)).toBe("@petrel: Petrels at dawn & dusk.");
    expect(xPostAuthor(post!)).toBe("Pat Petrel (@petrel)");
  });

  it("marks a long post as cut and takes the card image when there are no photos", async () => {
    const { fetcher } = x({
      [SYNDICATION]: () =>
        Response.json(
          tweet({
            note_tweet: { id: "Tm90ZQ==" },
            mediaDetails: [],
            card: {
              binding_values: {
                photo_image_full_size_large: {
                  image_value: { url: "https://pbs.twimg.com/card_img/1/a" },
                },
              },
            },
            quoted_tweet: {
              text: "Shearwaters too.",
              user: { screen_name: "shearwater" },
            },
          }),
        ),
    });
    const post = await fetchXPost({ id: ID, handle: "petrel" }, fetcher);
    expect(post).toMatchObject({
      truncated: true,
      images: ["https://pbs.twimg.com/card_img/1/a"],
      quoted: { handle: "shearwater", text: "Shearwaters too." },
    });
    const article = xPostArticle(post!);
    expect(article).toMatchObject({
      detected: true,
      truncated: true,
      extractor: X_EXTRACTOR,
      published: "2026-11-27T21:35:25.000Z",
      siteName: "X",
      canonicalUrl: `https://x.com/petrel/status/${ID}`,
    });
    expect(article.text).toContain("Quoting @shearwater:\nShearwaters too.");
    expect(article.markdown).toContain("> Quoting @shearwater:");
  });

  it("falls back to oEmbed when syndication has no post", async () => {
    const { calls, fetcher } = x({
      [SYNDICATION]: () => Response.json({ __typename: "TweetTombstone" }),
      [OEMBED]: () =>
        Response.json({
          author_name: "Pat Petrel",
          author_url: "https://x.com/petrel",
          html: '<blockquote class="twitter-tweet"><p lang="en" dir="ltr">Petrels at dawn.<br><br>Long story <a href="https://x.com/hashtag/birds">#birds</a> powered by…</p>&mdash; Pat Petrel (@petrel) <a href="https://x.com/petrel/status/1">November 27, 2026</a></blockquote>\n',
        }),
    });
    const post = await fetchXPost({ id: ID, handle: "petrel" }, fetcher);
    expect(calls).toEqual([SYNDICATION, OEMBED]);
    expect(post).toEqual({
      id: ID,
      handle: "petrel",
      name: "Pat Petrel",
      text: "Petrels at dawn.\n\nLong story #birds powered by",
      quoted: null,
      published: "2026-11-27T00:00:00.000Z",
      truncated: true,
      images: [],
      via: "oembed",
    });
  });

  it("gives null for a deleted or protected post", async () => {
    const { fetcher } = x({});
    expect(await fetchXPost({ id: ID, handle: "petrel" }, fetcher)).toBeNull();
  });
});

describe("the enrichment drain", () => {
  it("reads an X bookmark saved without text from the embed, once", async () => {
    const source = await saveSource(
      { DB: db },
      {
        kind: "bookmark",
        title: `x.com/petrel/status/${ID}`,
        url: `https://x.com/petrel/status/${ID}?s=12`,
        notes: "",
        tags: [],
      },
      provenance,
    );
    const { calls, fetcher } = x({
      [SYNDICATION]: () => Response.json(tweet()),
    });
    await enrichSource(bindings, "local", source.sourceId, fetcher);
    expect(calls).toEqual([SYNDICATION]);
    expect(await readSourceArticle(db, "local", source.sourceId)).toMatchObject(
      {
        detected: true,
        extractor: X_EXTRACTOR,
        text: "Petrels at dawn & dusk.\n\nNotes: https://petrel.example/notes",
        published: "2026-11-27T21:35:25.000Z",
      },
    );
    expect(
      await readSourceEnrichment(db, "local", source.sourceId),
    ).toMatchObject({ fetchStatus: "fetched" });
    // A source fetched once is not fetched again.
    await enrichSource(bindings, "local", source.sourceId, fetcher);
    expect(calls).toEqual([SYNDICATION]);
  });

  it("records a failed fetch when neither endpoint has the post", async () => {
    const source = await saveSource(
      { DB: db },
      {
        kind: "bookmark",
        title: "gone",
        url: `https://twitter.com/petrel/status/${ID}`,
        notes: "",
        tags: [],
      },
      provenance,
    );
    const { fetcher } = x({});
    await enrichSource(bindings, "local", source.sourceId, fetcher);
    expect(await readSourceArticle(db, "local", source.sourceId)).toBeNull();
    expect(
      await readSourceEnrichment(db, "local", source.sourceId),
    ).toMatchObject({ fetchStatus: "fetch_failed" });
  });
});
