import { createExecutionContext, env, SELF } from "cloudflare:test";
import { RouterContextProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { McpScope } from "~/auth/scopes";
import { digest } from "~/concepts/assets";
import { deleteAsset } from "~/concepts/library";
import { pageHostRole, pagesOrigin } from "~/concepts/pages";
import { mintBearerToken } from "~/concepts/tokens";
import { consoleContext } from "~/console/context.server";
import { createSessionCookie } from "~/lib/auth.server";
import { loader as pageRoute } from "~/routes/library-page";

/**
 * Pages, ADR-0026: update_asset's page, the public and signed paths, their
 * fixed headers, the folder files a page may load, and the pages host gate.
 * Amendment of 2026-11-30: every HTML file opens for its owner, a row means
 * a public link, files keep versions, and a bookmark's snapshot is no page.
 */

const ORIGIN = "http://localhost";
const PEPPER = "local-test-token-pepper";
const HTML =
  '<!doctype html><script src="page.js"></script><p id="wren">Wren</p>';

beforeEach(async () => {
  await env.DB.prepare(
    "INSERT OR IGNORE INTO users (user_id, email, display_name, created_at, email_verified) VALUES ('other', 'other@example.test', 'Other', unixepoch(), 1)",
  ).run();
});

afterEach(async () => {
  for (const table of [
    "pages",
    "source_revision_assets",
    "source_revisions",
    "sources",
    "search_docs",
    "asset_folder_files",
    "assets",
    "asset_folders",
    "asset_versions",
    "objects",
    "mcp_calls",
    "bearer_token_grants",
    "bearer_token_scopes",
    "bearer_tokens",
    "sessions",
  ])
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  const listed = await env.BUNDLES.list();
  if (listed.objects.length)
    await env.BUNDLES.delete(listed.objects.map((object) => object.key));
  await env.DB.prepare("DELETE FROM users WHERE user_id = 'other'").run();
});

type Result = {
  isError?: boolean;
  content?: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
};

type PageOut = { visibility: "public" | "private"; url: string } | null;

async function tool(
  name: string,
  args: Record<string, unknown>,
  scopes: McpScope[],
  userId = "local",
): Promise<Result> {
  const minted = await mintBearerToken(
    { DB: env.DB, TOKEN_PEPPER: PEPPER },
    { userId, label: crypto.randomUUID(), scopes },
  );
  const response = await SELF.fetch(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${minted.token}`,
        "content-type": "application/json",
        host: "localhost",
        "mcp-protocol-version": "2025-11-25",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
  );
  const raw = await response.text();
  const payload =
    raw
      .split("\n")
      .find((line) => line.startsWith("data:"))
      ?.slice(5)
      .trim() ?? raw;
  const value = JSON.parse(payload) as { result?: Result; error?: unknown };
  if (!value.result) throw new Error(raw);
  return value.result;
}

function text(result: Result): string {
  return result.content?.map((part) => part.text).join("\n") ?? "";
}

async function upload(
  fileName: string,
  contentType: string,
  body: string,
  options: {
    folder?: string;
    userId?: string;
    versionOf?: string;
    note?: string;
  } = {},
): Promise<string> {
  const bytes = new TextEncoder().encode(body);
  const begun = await tool(
    "upload_asset",
    {
      file_name: fileName,
      content_type: contentType,
      size: bytes.byteLength,
      ...(options.folder ? { folder: options.folder } : {}),
      ...(options.versionOf ? { version_of: options.versionOf } : {}),
      ...(options.note ? { version_note: options.note } : {}),
    },
    ["assets:write"],
    options.userId,
  );
  expect(begun.isError, text(begun)).toBeFalsy();
  const out = begun.structuredContent as {
    id: string;
    upload: { url: string; headers: Record<string, string> };
  };
  const put = await SELF.fetch(out.upload.url, {
    method: "PUT",
    headers: out.upload.headers,
    body: bytes,
  });
  expect(put.status, await put.clone().text()).toBe(200);
  return out.id;
}

async function publish(
  id: string,
  page: "public" | "private" | "off",
  userId = "local",
) {
  return tool("update_asset", { id, page }, ["assets:write"], userId);
}

function pageOf(result: Result): PageOut {
  return (result.structuredContent as { page: PageOut }).page;
}

const bare = (id: string) => id.replace(/^asset:/, "");

async function openPrivately(
  assetId: string,
  userId = "local",
  origin = ORIGIN,
  version?: number,
) {
  const url = `${origin}/library/page/${assetId}${version ? `?version=${version}` : ""}`;
  const cookie = await createSessionCookie(
    { DB: env.DB, SESSION_SECRET: "local-test-session-secret" },
    new Request(url),
    userId,
  );
  const provider = new RouterContextProvider();
  provider.set(consoleContext, { env, ctx: createExecutionContext() });
  try {
    return (await pageRoute({
      context: provider,
      request: new Request(url, { headers: { cookie: cookie.split(";")[0] } }),
      params: { assetId },
      url: new URL(url),
      pattern: "/library/page/:assetId",
    } as unknown as Parameters<typeof pageRoute>[0])) as Response;
  } catch (thrown) {
    if (thrown instanceof Response) return thrown;
    throw thrown;
  }
}

describe("update_asset page", () => {
  it("reports every HTML file's private link before anything is shared", async () => {
    const id = await upload("room.html", "text/html", HTML);
    const fetched = await tool("fetch", { id }, ["search:read"]);
    expect(fetched.isError, text(fetched)).toBeFalsy();
    const document = JSON.parse(fetched.content?.[0]?.text ?? "{}") as {
      metadata: { page: PageOut; version: number; versions: number };
    };
    expect(document.metadata.page).toEqual({
      visibility: "private",
      url: `${ORIGIN}/library/page/${bare(id)}`,
    });
    expect(document.metadata.version).toBe(1);
    expect(document.metadata.versions).toBe(1);
    const result = await publish(id, "private");
    expect(result.isError, text(result)).toBeFalsy();
    expect(pageOf(result)).toEqual(document.metadata.page);
    const rows = await env.DB.prepare("SELECT COUNT(*) AS n FROM pages").first<{
      n: number;
    }>();
    expect(rows?.n).toBe(0);
  });

  it("refuses a file that is not HTML and changes nothing", async () => {
    const id = await upload("notes.txt", "text/plain", "hello");
    const result = await publish(id, "public");
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("Only an HTML file can be a page");
    expect(text(result)).toContain("text/plain");
    const rows = await env.DB.prepare("SELECT COUNT(*) AS n FROM pages").first<{
      n: number;
    }>();
    expect(rows?.n).toBe(0);
  });

  it("refuses another tenant's file", async () => {
    const id = await upload("room.html", "text/html", HTML);
    const result = await publish(id, "public", "other");
    expect(result.isError).toBe(true);
    const rows = await env.DB.prepare("SELECT COUNT(*) AS n FROM pages").first<{
      n: number;
    }>();
    expect(rows?.n).toBe(0);
  });

  it("keeps a shared link while shared, and makes a new one after stopping", async () => {
    const id = await upload("room.html", "text/html", HTML);
    const first = pageOf(await publish(id, "public"));
    // MCP names APP_ORIGIN as its origin, so its links use the pages host.
    expect(first?.url).toMatch(
      /^https:\/\/pages\.valise\.run\/p\/[\w-]{22}\/$/,
    );
    expect((await SELF.fetch(first?.url ?? "")).status).toBe(200);
    expect(pageOf(await publish(id, "public"))?.url).toBe(first?.url);

    const stopped = await publish(id, "private");
    expect(pageOf(stopped)?.visibility).toBe("private");
    expect((await SELF.fetch(first?.url ?? "")).status).toBe(404);

    const again = pageOf(await publish(id, "public"));
    expect(again?.url).not.toBe(first?.url);
    await publish(id, "off");
    expect((await SELF.fetch(again?.url ?? "")).status).toBe(404);
  });

  it("reads a private row from before 2026-11-30 as unshared and replaces its slug", async () => {
    const id = await upload("room.html", "text/html", HTML);
    await env.DB.prepare(
      `INSERT INTO pages (page_id, user_id, asset_id, visibility, slug, created_at, updated_at)
       VALUES ('pg_00000000-0000-4000-8000-000000000001', 'local', ?, 'private', 'oldOldOldOldOldOldOld1', 1, 1)`,
    )
      .bind(bare(id))
      .run();
    expect(
      (await SELF.fetch(`${ORIGIN}/p/oldOldOldOldOldOldOld1/`)).status,
    ).toBe(404);
    const shared = pageOf(await publish(id, "public"));
    expect(shared?.url).not.toContain("oldOldOldOldOldOldOld1");
    expect(
      (await SELF.fetch(`${ORIGIN}/p/oldOldOldOldOldOldOld1/`)).status,
    ).toBe(404);
  });

  it("refuses to share a bookmark's snapshot and names its source", async () => {
    const id = await upload("capture.html", "text/html", HTML);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO sources (source_id, user_id, kind, title, url, revision, source_agent, source_client, created_at, updated_at)
         VALUES ('src_00000000-0000-4000-8000-000000000001', 'local', 'document', 'Captured', 'https://example.test/a', 1, 'test', 'test', 1, 1)`,
      ),
      env.DB.prepare(
        `INSERT INTO source_revisions (revision_id, source_id, revision, kind, title, url, source_agent, source_client, created_at)
         VALUES ('srv_1', 'src_00000000-0000-4000-8000-000000000001', 1, 'document', 'Captured', 'https://example.test/a', 'test', 'test', 1)`,
      ),
      env.DB.prepare(
        `INSERT INTO source_revision_assets (source_id, revision, asset_id, position)
         VALUES ('src_00000000-0000-4000-8000-000000000001', 1, ?, 0)`,
      ).bind(bare(id)),
    ]);
    const result = await publish(id, "public");
    expect(result.isError).toBe(true);
    expect(text(result)).toContain(
      "snapshot of source:src_00000000-0000-4000-8000-000000000001",
    );
    const fetched = await tool("fetch", { id }, ["search:read"]);
    const document = JSON.parse(fetched.content?.[0]?.text ?? "{}") as {
      metadata: { page: PageOut; snapshot_of: string };
    };
    expect(document.metadata.page).toBeNull();
    expect(document.metadata.snapshot_of).toBe(
      "source:src_00000000-0000-4000-8000-000000000001",
    );
    expect((await openPrivately(bare(id))).status).toBe(404);
  });
});

describe("versions", () => {
  it("stores new bytes under the same id, keeps the shared link, and opens any version", async () => {
    const id = await upload("room.html", "text/html", HTML);
    const shared = pageOf(await publish(id, "public"))?.url ?? "";
    const second = "<!doctype html><p id=wren>Wren, second</p>";
    const begun = await tool(
      "upload_asset",
      {
        file_name: "room-v2.html",
        content_type: "text/html",
        size: new TextEncoder().encode(second).byteLength,
        version_of: id,
        version_note: "A second sentence.",
      },
      ["assets:write"],
    );
    expect(begun.isError, text(begun)).toBeFalsy();
    const out = begun.structuredContent as {
      id: string;
      version: number;
      page_url: string;
      upload: { url: string; headers: Record<string, string> };
    };
    expect(out.id).toBe(id);
    expect(out.version).toBe(2);
    expect(out.page_url).toBe(`${ORIGIN}/library/page/${bare(id)}`);
    const put = await SELF.fetch(out.upload.url, {
      method: "PUT",
      headers: out.upload.headers,
      body: second,
    });
    expect(put.status, await put.clone().text()).toBe(200);
    expect((await put.json()) as { id: string; version: number }).toMatchObject(
      { id, version: 2 },
    );

    // One asset, two versions; the pending row is gone.
    const counts = await env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM assets WHERE user_id = 'local') AS assets,
              (SELECT COUNT(*) FROM asset_versions WHERE asset_id = ?) AS versions,
              (SELECT note FROM asset_versions WHERE asset_id = ? AND version = 2) AS note`,
    )
      .bind(bare(id), bare(id))
      .first<{ assets: number; versions: number; note: string }>();
    expect(counts).toEqual({
      assets: 1,
      versions: 2,
      note: "A second sentence.",
    });
    const served = await SELF.fetch(shared);
    expect(await served.text()).toBe(second);

    const fetched = await tool("fetch", { id }, ["search:read"]);
    const document = JSON.parse(fetched.content?.[0]?.text ?? "{}") as {
      metadata: { version: number; file_name: string; page: PageOut };
    };
    expect(document.metadata.version).toBe(2);
    expect(document.metadata.file_name).toBe("room-v2.html");
    expect(document.metadata.page?.url).toBe(shared);

    const first = await openPrivately(bare(id), "local", ORIGIN, 1);
    expect(first.status).toBe(303);
    const location = first.headers.get("location") ?? "";
    expect(location).toMatch(/\/v\/ast_[0-9a-f-]{36}\/1\/\d+\/[\w-]{43}\/$/);
    expect(await (await SELF.fetch(location)).text()).toBe(HTML);
    expect((await openPrivately(bare(id), "local", ORIGIN, 3)).status).toBe(
      404,
    );
  });

  it("refuses a different type, a folder or an expiry, and a file that is gone", async () => {
    const id = await upload("room.html", "text/html", HTML);
    const refused = async (args: Record<string, unknown>, says: string) => {
      const result = await tool(
        "upload_asset",
        { file_name: "x", size: 3, version_of: id, ...args },
        ["assets:write"],
      );
      expect(result.isError, JSON.stringify(args)).toBe(true);
      expect(text(result)).toContain(says);
    };
    await refused(
      { content_type: "text/plain" },
      "a version must be the same type",
    );
    await refused({ content_type: "text/html", folder: id }, "without folder");
    await refused(
      { content_type: "text/html", expires_in_seconds: 3600 },
      "without folder or expires_in_seconds",
    );
    await refused(
      {
        content_type: "text/html",
        version_of: "asset:ast_00000000-0000-4000-8000-000000000000",
      },
      "No ready file exists",
    );
    const pending = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM assets WHERE state = 'pending'",
    ).first<{ n: number }>();
    expect(pending?.n).toBe(0);
  });

  it("commits nothing when the file was deleted before the bytes arrived", async () => {
    const id = await upload("room.html", "text/html", HTML);
    const begun = await tool(
      "upload_asset",
      {
        file_name: "room.html",
        content_type: "text/html",
        size: 4,
        version_of: id,
      },
      ["assets:write"],
    );
    const out = begun.structuredContent as {
      upload: { url: string; headers: Record<string, string> };
    };
    expect(await deleteAsset(env, "local", bare(id))).toEqual({
      deleted: true,
    });
    const put = await SELF.fetch(out.upload.url, {
      method: "PUT",
      headers: out.upload.headers,
      body: "late",
    });
    expect(put.status).toBe(503);
    const objects = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM objects",
    ).first<{ n: number }>();
    expect(objects?.n).toBe(0);
  });

  it("deletes every version's bytes with the file", async () => {
    const id = await upload("room.html", "text/html", HTML);
    await upload("room.html", "text/html", "<p>two</p>", { versionOf: id });
    await upload("room.html", "text/html", "<p>three</p>", { versionOf: id });
    const before = await env.BUNDLES.list({ prefix: "" });
    expect(before.objects.length).toBe(3);
    expect(await deleteAsset(env, "local", bare(id))).toEqual({
      deleted: true,
    });
    const rows = await env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM objects) AS objects,
              (SELECT COUNT(*) FROM asset_versions) AS versions`,
    ).first<{ objects: number; versions: number }>();
    expect(rows).toEqual({ objects: 0, versions: 0 });
    expect((await env.BUNDLES.list()).objects.length).toBe(0);
  });
});

describe("serving a public page", () => {
  it("runs scripts in an opaque-origin sandbox with fixed headers", async () => {
    const id = await upload("room.html", "text/html", HTML);
    const url = pageOf(await publish(id, "public"))?.url ?? "";
    const response = await SELF.fetch(url);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(HTML);
    expect(response.headers.get("content-type")).toBe(
      "text/html; charset=utf-8",
    );
    const csp = response.headers.get("content-security-policy") ?? "";
    expect(csp).toMatch(/^sandbox allow-scripts /);
    expect(csp).not.toContain("allow-same-origin");
    expect(csp).toContain(`script-src ${url} 'unsafe-inline'`);
    expect(csp).toContain("https://cdn.jsdelivr.net");
    expect(csp).toContain("https://fonts.gstatic.com");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("permissions-policy")).toContain("camera=()");
    expect(response.headers.get("cache-control")).toBe("no-cache");
  });

  it("serves the page's folder files of allowed types only", async () => {
    const id = await upload("room.html", "text/html", HTML);
    await upload("page.js", "text/javascript", "document.title='ok'", {
      folder: id,
    });
    await upload("data.pdf", "application/pdf", "%PDF-1.4", { folder: id });
    const url = pageOf(await publish(id, "public"))?.url ?? "";
    const script = await SELF.fetch(`${url}page.js`);
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toBe(
      "text/javascript; charset=utf-8",
    );
    expect(script.headers.get("cross-origin-resource-policy")).toBe(
      "cross-origin",
    );
    expect(await script.text()).toBe("document.title='ok'");
    expect((await SELF.fetch(`${url}data.pdf`)).status).toBe(404);
    expect((await SELF.fetch(`${url}missing.js`)).status).toBe(404);
  });

  it("redirects the bare prefix to its slash so relative URLs resolve", async () => {
    const id = await upload("room.html", "text/html", HTML);
    const url = pageOf(await publish(id, "public"))?.url ?? "";
    const response = await SELF.fetch(url.slice(0, -1), {
      redirect: "manual",
    });
    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toBe(url);
  });

  it("answers 404 for an unknown slug", async () => {
    const response = await SELF.fetch(`${ORIGIN}/p/AAAAAAAAAAAAAAAAAAAAAA/`);
    expect(response.status).toBe(404);
  });

  it("goes away with its file", async () => {
    const id = await upload("room.html", "text/html", HTML);
    const url = pageOf(await publish(id, "public"))?.url ?? "";
    const outcome = await deleteAsset(env, "local", bare(id));
    expect(outcome).toEqual({ deleted: true });
    expect((await SELF.fetch(url)).status).toBe(404);
    const rows = await env.DB.prepare("SELECT COUNT(*) AS n FROM pages").first<{
      n: number;
    }>();
    expect(rows?.n).toBe(0);
  });
});

describe("opening a private page", () => {
  it("signs a view of any HTML file for the owner's session, unshared, uncached", async () => {
    const id = await upload("room.html", "text/html", HTML);
    const redirect = await openPrivately(bare(id));
    expect(redirect.status).toBe(303);
    const location = redirect.headers.get("location") ?? "";
    expect(location).toMatch(
      /^http:\/\/localhost\/v\/ast_[0-9a-f-]{36}\/1\/\d+\/[\w-]{43}\/$/,
    );
    const response = await SELF.fetch(location);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(HTML);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-security-policy")).toContain(
      `script-src ${location} `,
    );
  });

  it("refuses another user's session", async () => {
    const id = await upload("room.html", "text/html", HTML);
    const response = await openPrivately(bare(id), "other");
    expect(response.status).toBe(404);
  });

  it("refuses a tampered or expired signature", async () => {
    const id = await upload("room.html", "text/html", HTML);
    const location =
      (await openPrivately(bare(id))).headers.get("location") ?? "";
    const tampered = location.replace(/\/([\w-]{43})\/$/, (_m, sig: string) =>
      sig.startsWith("A") ? `/B${sig.slice(1)}/` : `/A${sig.slice(1)}/`,
    );
    expect((await SELF.fetch(tampered)).status).toBe(403);
    const assetId = /\/v\/(ast_[0-9a-f-]{36})\//.exec(location)?.[1] ?? "";
    const past = Math.floor(Date.now() / 1000) - 10;
    const signature = await digest(PEPPER, `page-view:${assetId}:1:${past}`);
    const expired = await SELF.fetch(
      `${ORIGIN}/v/${assetId}/1/${past}/${signature}/`,
    );
    expect(expired.status).toBe(403);
    expect(await expired.text()).toContain("Open the page from Library again");
  });
});

describe("the pages host", () => {
  const hosts = {
    PAGES_ORIGIN: "https://pages.valise.run",
    APP_ORIGIN: "https://app.valise.run",
  };

  it("pairs PAGES_ORIGIN with APP_ORIGIN and leaves other origins alone", () => {
    const pageEnv = { ...env, ...hosts };
    expect(pagesOrigin(pageEnv, "https://app.valise.run")).toBe(
      "https://pages.valise.run",
    );
    expect(pagesOrigin(pageEnv, "http://localhost:5173")).toBe(
      "http://localhost:5173",
    );
    expect(
      pagesOrigin({ ...env, PAGES_ORIGIN: "" }, "https://app.valise.run"),
    ).toBe("https://app.valise.run");
    expect(
      pageHostRole(pageEnv, new URL("https://pages.valise.run/p/x/")),
    ).toBe("pages");
    expect(pageHostRole(pageEnv, new URL("https://app.valise.run/p/x/"))).toBe(
      "app",
    );
    expect(pageHostRole(pageEnv, new URL("http://localhost/p/x/"))).toBe(
      "both",
    );
  });

  it("sends the app host's private view to the pages host, where it opens", async () => {
    // The production shape: a console request on APP_ORIGIN. The console's
    // store must carry PAGES_ORIGIN, or the view lands on the app host,
    // which refuses page paths (the 404 seen on production, 2026-11-29).
    expect(env.APP_ORIGIN).toBe(hosts.APP_ORIGIN);
    const id = await upload("room.html", "text/html", HTML);
    const redirect = await openPrivately(bare(id), "local", hosts.APP_ORIGIN);
    expect(redirect.status).toBe(303);
    const location = redirect.headers.get("location") ?? "";
    expect(location).toMatch(
      /^https:\/\/pages\.valise\.run\/v\/ast_[0-9a-f-]{36}\/1\/\d+\/[\w-]{43}\/$/,
    );
    const response = await SELF.fetch(location);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(HTML);
  });

  it("answers only page paths and health on the configured pages host", async () => {
    expect(env.PAGES_ORIGIN).toBe(hosts.PAGES_ORIGIN);
    const id = await upload("room.html", "text/html", HTML);
    const local = pageOf(await publish(id, "public"))?.url ?? "";
    const slugPath = new URL(local).pathname;
    const onPages = await SELF.fetch(`${hosts.PAGES_ORIGIN}${slugPath}`);
    expect(onPages.status).toBe(200);
    expect((await SELF.fetch(`${hosts.PAGES_ORIGIN}/health`)).status).toBe(200);
    for (const path of ["/mcp", "/library", "/authorize", "/"]) {
      const response = await SELF.fetch(`${hosts.PAGES_ORIGIN}${path}`, {
        redirect: "manual",
      });
      expect(response.status, path).toBe(404);
    }
    // On the app host a page path falls through to the console, which this
    // suite does not build; pageHostRole's "app" answer above is the check.
  });
});
