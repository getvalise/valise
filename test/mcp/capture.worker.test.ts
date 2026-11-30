import { env, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { McpScope } from "~/auth/scopes";
import { readSourceArticle } from "~/concepts/source-articles";
import { enrichSource } from "~/concepts/source-enrichment";
import { PASTE_EXTRACTOR } from "~/concepts/source-paste";
import { readSource, sourceIdOf } from "~/concepts/sources";
import { mintBearerToken, revokeBearerToken } from "~/concepts/tokens";
import { syndicationToken, X_EXTRACTOR } from "~/concepts/x-posts";
import { handleCapture } from "../../workers/capture";

/**
 * `POST /capture`, the iPhone Shortcut's save, through the Worker's own
 * routing on a real D1. Whether Shortcuts sends this request is
 * docs/operations/ios-capture.md and unverified on a device.
 */

const PEPPER = "local-test-token-pepper";
const words = (count: number) =>
  Array.from({ length: count }, (_, at) => `hedgerow${at}`).join(" ");

afterEach(async () => {
  vi.restoreAllMocks();
  for (const table of [
    "search_docs",
    "source_articles",
    "source_enrichments",
    "source_revision_assets",
    "source_revisions",
    "sources",
    "assets",
    "objects",
    "mcp_calls",
    "bearer_token_grants",
    "bearer_token_scopes",
    "bearer_tokens",
  ])
    await env.DB.prepare(`DELETE FROM ${table}`).run();
});

async function mint(scopes: McpScope[] = ["sources:write"]) {
  return mintBearerToken(
    { DB: env.DB, TOKEN_PEPPER: PEPPER },
    { userId: "local", label: "iPhone Shortcut", scopes },
  );
}

function capture(body: unknown, bearer?: string, init: RequestInit = {}) {
  return SELF.fetch("http://localhost/capture", {
    method: "POST",
    ...init,
    headers: {
      "content-type": "application/json",
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      ...init.headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const url = () => `https://example.org/gated/${crypto.randomUUID()}`;

describe("POST /capture", () => {
  it("saves the article the Shortcut sent, so Valise never fetches the page", async () => {
    const { token } = await mint();
    const response = await capture(
      { url: url(), title: "Gated hedgerows", text: words(300), tags: "a, b" },
      token,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      title: "Gated hedgerows",
      article: true,
      words: 300,
      message: 'Saved "Gated hedgerows" with the article, 300 words.',
      link: expect.stringMatching(
        /^http:\/\/localhost\/library\/read\/src_[0-9a-f-]{36}$/,
      ),
    });
    const sourceId = sourceIdOf(String(body.id)) ?? "";
    expect(await readSource(env.DB, "local", sourceId)).toMatchObject({
      kind: "bookmark",
      tags: ["a", "b"],
    });
    expect(await readSourceArticle(env.DB, "local", sourceId)).toMatchObject({
      extractor: PASTE_EXTRACTOR,
      wordCount: 300,
    });

    const fetcher = vi.fn(async () => new Response("", { status: 500 }));
    const ai = {
      run: vi.fn(async () => ({ response: "{}" })),
    } as unknown as Pick<Ai, "run">;
    await enrichSource(
      { DB: env.DB, AI: ai },
      "local",
      sourceId,
      fetcher,
    ).catch(() => null);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("cuts page HTML like a fetched page", async () => {
    const { token } = await mint();
    const response = await capture(
      {
        url: url(),
        text: `<html><head><title>Hedgerows</title></head><body><nav>Subscribe</nav><article>${words(160)}</article></body></html>`,
      },
      token,
    );
    expect(await response.json()).toMatchObject({
      title: "Hedgerows",
      article: true,
      words: 160,
    });
  });

  it("saves a link with no article and leaves the page to Valise's fetch", async () => {
    const { token } = await mint();
    const page = url();
    const response = await capture({ url: page }, token);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ article: false, words: 0 });
    expect(body.title).toMatch(/^example\.org\/gated\//);
    const sourceId = sourceIdOf(String(body.id)) ?? "";
    expect(await readSourceArticle(env.DB, "local", sourceId)).toBeNull();

    const fetcher = vi.fn(async () => new Response("", { status: 500 }));
    const ai = {
      run: vi.fn(async () => ({ response: "{}" })),
    } as unknown as Pick<Ai, "run">;
    await enrichSource(
      { DB: env.DB, AI: ai },
      "local",
      sourceId,
      fetcher,
    ).catch(() => null);
    expect(fetcher).toHaveBeenCalled();
  });

  it("reads an X post from X's embed at save time, with its photo", async () => {
    const id = "2126429712964866271";
    const syndication = `https://cdn.syndication.twimg.com/tweet-result?id=${id}&token=${syndicationToken(id)}&lang=en`;
    const photo = "https://pbs.twimg.com/media/dawn.jpg?name=large";
    const routes: Record<string, () => Response> = {
      [syndication]: () =>
        Response.json({
          __typename: "Tweet",
          created_at: "2026-11-27T21:35:25.000Z",
          text: "Petrels at dawn, counted from the ferry.",
          display_text_range: [0, 40],
          entities: {},
          user: { name: "Pat Petrel", screen_name: "petrel" },
          mediaDetails: [
            {
              type: "photo",
              media_url_https: "https://pbs.twimg.com/media/dawn.jpg",
            },
          ],
        }),
      "https://pbs.twimg.com/robots.txt": () =>
        new Response("User-agent: *\nDisallow:"),
      [photo]: () =>
        new Response(new Uint8Array(2048).fill(7), {
          headers: { "content-type": "image/jpeg" },
        }),
    };
    const http = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) =>
        (routes[String(input)] ?? (() => new Response("", { status: 404 })))(),
      );
    const { token } = await mint();
    const link = `https://x.com/petrel/status/${id}?a=1&s=12`;
    const response = await capture({ url: link }, token);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      title: "@petrel: Petrels at dawn, counted from the ferry.",
      article: true,
      message:
        'Saved "@petrel: Petrels at dawn, counted from the ferry." with the post from X.',
    });
    const sourceId = sourceIdOf(String(body.id)) ?? "";
    const source = await readSource(env.DB, "local", sourceId);
    expect(source).toMatchObject({
      authors: ["Pat Petrel (@petrel)"],
      published: Date.parse("2026-11-27T21:35:25.000Z") / 1000,
    });
    expect(source?.assets).toHaveLength(1);
    expect(await readSourceArticle(env.DB, "local", sourceId)).toMatchObject({
      detected: true,
      extractor: X_EXTRACTOR,
      text: "Petrels at dawn, counted from the ferry.",
    });
    // x.com itself is never asked, nor the embed host's robots.txt.
    const asked = http.mock.calls.map(([input]) => String(input));
    expect(asked.some((url) => url.startsWith("https://x.com/"))).toBe(false);
    expect(asked).not.toContain("https://cdn.syndication.twimg.com/robots.txt");

    // Shared again: the same photo bytes are linked already, nothing new.
    const again = await capture({ url: link }, token);
    expect(again.status).toBe(200);
    expect((await readSource(env.DB, "local", sourceId))?.assets).toHaveLength(
      1,
    );
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM assets").first("n"),
    ).toBe(1);
  });

  it("revises the bookmark when the same URL is saved again", async () => {
    const { token } = await mint();
    const page = url();
    const first = (await (await capture({ url: page }, token)).json()) as {
      id: string;
    };
    const second = (await (
      await capture({ url: page, text: words(200) }, token)
    ).json()) as { id: string; article: boolean };
    expect(second).toMatchObject({ id: first.id, article: true });
  });

  it("refuses a missing, unknown or revoked token, and says so", async () => {
    expect((await capture({ url: url() })).status).toBe(401);
    expect(
      (await capture({ url: url() }, `vls_${"x".repeat(43)}`)).status,
    ).toBe(401);
    const { token, record } = await mint();
    await revokeBearerToken(env, { userId: "local", tokenId: record.tokenId });
    const revoked = await capture({ url: url() }, token);
    expect(revoked.status).toBe(401);
    expect(await revoked.json()).toMatchObject({
      error: "invalid_token",
      message: expect.stringContaining("Create a new one on Connections"),
    });
  });

  it("needs sources:write, and the capture token reaches nothing else", async () => {
    const { token: reader } = await mint(["sources:read"]);
    expect((await capture({ url: url() }, reader)).status).toBe(403);
    const { token } = await mint();
    const exported = await SELF.fetch("http://localhost/library/export", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(exported.status).toBe(403);
    const mcp = await SELF.fetch("http://localhost/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(mcp.status).toBe(403);
  });

  it("refuses what is not a savable JSON capture", async () => {
    const { token } = await mint();
    const get = await SELF.fetch("http://localhost/capture");
    expect(get.status).toBe(405);
    expect(get.headers.get("allow")).toBe("POST");
    expect((await capture("url=x", token)).status).toBe(400);
    expect((await capture({ url: "javascript:alert(1)" }, token)).status).toBe(
      400,
    );
    const large = await capture(
      { url: url(), text: "a".repeat(3 * 1024 * 1024 + 70_000) },
      token,
    );
    expect(large.status).toBe(413);
  });

  it("rate-limits per token", async () => {
    const { token, record } = await mint();
    const keys: string[] = [];
    const limiter = {
      limit: vi.fn(async ({ key }: { key: string }) => {
        keys.push(key);
        return { success: false };
      }),
    } as unknown as RateLimit;
    const response = await handleCapture(
      new Request("https://valise.test/capture", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify({ url: url() }),
      }),
      { ...env, TOKEN_PEPPER: PEPPER, CAPTURE_LIMITER: limiter },
    );
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("60");
    expect(keys).toEqual([record.tokenId]);
    expect(
      (
        await env.DB.prepare("SELECT COUNT(*) AS n FROM sources").first<{
          n: number;
        }>()
      )?.n,
    ).toBe(0);
  });

  it("is held by the deployed binding after 20 saves a minute", async () => {
    // The local limiter counts in fixed windows on the wall clock,
    // floor(now / 60 s), and starts every count again at a boundary. A burst
    // that crosses one admits a 21st save: the Workers Build's two vCPUs did
    // on 2026-11-29 (build 01c76e02). Such a burst proves nothing either way,
    // so it runs again on a fresh token, the limiter's key. Date.now() before
    // the first save and after the last bounds every limiter call.
    const minute = () => Math.floor(Date.now() / 60_000);
    for (let attempt = 1; ; attempt++) {
      const { token } = await mint();
      const statuses: number[] = [];
      const started = minute();
      // An empty body answers 400 after admission, so no source is written.
      for (let at = 0; at < 21; at++)
        statuses.push((await capture("", token)).status);
      if (minute() !== started && attempt < 2) continue;
      expect(minute()).toBe(started);
      expect(statuses.slice(0, 20).every((status) => status === 400)).toBe(
        true,
      );
      expect(statuses[20]).toBe(429);
      return;
    }
  });
});
