import {
  type AssetEnv,
  digest,
  readAsset,
  readAssetObject,
  SNAPSHOT_SQL,
  sameDigest,
} from "~/concepts/assets";
import { nowSeconds } from "~/r2/objects";

/**
 * Pages: a stored HTML file published, public or private, ADR-0026. The asset
 * keeps the bytes and everything else about the file; a page row says only
 * who may open it and at which address. Every response is built here from
 * constants, never from stored metadata, and runs under a CSP sandbox without
 * `allow-same-origin`, so what a page runs has an opaque origin and cannot act
 * as its viewer on Valise.
 */

export type PageVisibility = "public" | "private";

export type Page = {
  pageId: string;
  userId: string;
  assetId: string;
  visibility: PageVisibility;
  slug: string;
  createdAt: number;
  updatedAt: number;
};

export type PageEnv = AssetEnv & { PAGES_ORIGIN?: string; APP_ORIGIN?: string };

/** How long a private page's signed view link lives. */
export const PAGE_VIEW_TTL_SECONDS = 60 * 60;

/** The CDNs a page may load scripts, styles and images from. */
export const PAGE_CDNS = [
  "https://cdn.jsdelivr.net",
  "https://unpkg.com",
  "https://cdnjs.cloudflare.com",
  "https://esm.sh",
] as const;

/** What a page may load from its own folder. Anything else is 404. */
const PAGE_TYPES = new Set([
  "text/html",
  "text/css",
  "text/javascript",
  "application/javascript",
  "application/json",
  "text/csv",
  "text/plain",
  "application/wasm",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/svg+xml",
  "image/x-icon",
  "font/woff2",
  "font/woff",
  "font/ttf",
  "font/otf",
]);

const TEXT_TYPES = new Set([
  "text/html",
  "text/css",
  "text/javascript",
  "application/javascript",
  "application/json",
  "text/csv",
  "text/plain",
  "image/svg+xml",
]);

const PUBLIC_PATH = /^\/p\/([\w-]{22})(?:(\/)([^/]*))?$/;
const VIEW_PATH =
  /^\/v\/(ast_[0-9a-f-]{36})\/(\d{1,6})\/(\d{1,12})\/([\w-]{43})(?:(\/)([^/]*))?$/;

const SELECT_PAGE = `SELECT page_id AS pageId, user_id AS userId, asset_id AS assetId,
       visibility, slug, created_at AS createdAt, updated_at AS updatedAt
  FROM pages`;

/**
 * `PAGES_ORIGIN` pairs with `APP_ORIGIN`: it applies to requests for the
 * configured app host and to its own host, and nowhere else, so a local dev
 * server or a test reading the production vars serves pages on its own
 * origin rather than linking to production.
 */
function configuredHosts(env: PageEnv): { pages: string; app: string } | null {
  try {
    const pages = env.PAGES_ORIGIN?.trim();
    const app = env.APP_ORIGIN?.trim();
    if (!pages || !app) return null;
    const hosts = { pages: new URL(pages).origin, app: new URL(app).origin };
    return hosts.pages === hosts.app ? null : hosts;
  } catch {
    return null;
  }
}

/** Where pages are served for a request on `appOrigin`. */
export function pagesOrigin(env: PageEnv, appOrigin: string): string {
  const origin = new URL(appOrigin).origin;
  const hosts = configuredHosts(env);
  return hosts && hosts.app === origin ? hosts.pages : origin;
}

/**
 * Which paths a request's host answers. The separate pages host answers page
 * paths and `/health` only; the configured app host never answers page paths;
 * any other host (no separate host, local dev, tests) answers both.
 */
export function pageHostRole(env: PageEnv, url: URL): "pages" | "app" | "both" {
  const hosts = configuredHosts(env);
  if (hosts === null) return "both";
  if (url.origin === hosts.pages) return "pages";
  if (url.origin === hosts.app) return "app";
  return "both";
}

export function isPagePath(pathname: string): boolean {
  return pathname.startsWith("/p/") || pathname.startsWith("/v/");
}

/**
 * The owner's shared page for an asset, or null. A row means a public link;
 * a `private` row, which only the control before 2026-11-30 wrote, reads as
 * not shared. ADR-0026, amendment of 2026-11-30.
 */
export async function readPage(
  db: D1Database,
  userId: string,
  assetId: string,
): Promise<Page | null> {
  return db
    .prepare(
      `${SELECT_PAGE} WHERE user_id = ? AND asset_id = ? AND visibility = 'public'`,
    )
    .bind(userId, assetId)
    .first<Page>();
}

/** Pages for a list of the owner's assets, one query, keyed by asset id. */
export async function readPagesFor(
  db: D1Database,
  userId: string,
  assetIds: readonly string[],
): Promise<Map<string, Page>> {
  if (assetIds.length === 0) return new Map();
  const { results } = await db
    .prepare(
      `${SELECT_PAGE} WHERE user_id = ? AND visibility = 'public' AND asset_id IN (SELECT value FROM json_each(?))`,
    )
    .bind(userId, JSON.stringify(assetIds))
    .all<Page>();
  return new Map(results.map((page) => [page.assetId, page]));
}

export type SetPageOutcome =
  | { ok: true; page: Page | null }
  | {
      ok: false;
      reason: "missing" | "not_html" | "snapshot";
      contentType?: string;
      sourceId?: string;
    };

/** The source each of these HTML files is a snapshot of, keyed by asset id. */
export async function snapshotSources(
  db: D1Database,
  userId: string,
  assetIds: readonly string[],
): Promise<Map<string, string>> {
  if (assetIds.length === 0) return new Map();
  const { results } = await db
    .prepare(
      `SELECT sra.asset_id AS assetId, MAX(sra.source_id) AS sourceId
         FROM source_revision_assets sra
         JOIN sources src ON src.source_id = sra.source_id AND src.user_id = ?
         JOIN assets a ON a.asset_id = sra.asset_id AND a.content_type = 'text/html'
        WHERE sra.asset_id IN (SELECT value FROM json_each(?))
        GROUP BY sra.asset_id`,
    )
    .bind(userId, JSON.stringify(assetIds))
    .all<{ assetId: string; sourceId: string }>();
  return new Map(results.map((row) => [row.assetId, row.sourceId]));
}

/**
 * Share an HTML file at a public link, or stop sharing it. Every HTML file
 * opens for its owner without this; a row means a public link. Sharing a
 * file that is already shared keeps its link. Sharing anew always makes a
 * new slug, so a link once stopped cannot come back. `private` and `off`
 * both stop sharing.
 */
export async function setPage(
  env: PageEnv,
  userId: string,
  assetId: string,
  visibility: PageVisibility | "off",
): Promise<SetPageOutcome> {
  const asset = await readAsset(env.DB, userId, assetId);
  if (asset === null || asset.state !== "ready")
    return { ok: false, reason: "missing" };
  if (asset.contentType !== "text/html")
    return { ok: false, reason: "not_html", contentType: asset.contentType };
  const snapshotOf = (await snapshotSources(env.DB, userId, [assetId])).get(
    assetId,
  );
  if (snapshotOf !== undefined)
    return { ok: false, reason: "snapshot", sourceId: snapshotOf };
  if (visibility !== "public") {
    await env.DB.prepare("DELETE FROM pages WHERE user_id = ? AND asset_id = ?")
      .bind(userId, assetId)
      .run();
    return { ok: true, page: null };
  }
  const shared = await readPage(env.DB, userId, assetId);
  if (shared !== null) return { ok: true, page: shared };
  const now = nowSeconds();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM pages WHERE user_id = ? AND asset_id = ?").bind(
      userId,
      assetId,
    ),
    env.DB.prepare(
      `INSERT INTO pages (page_id, user_id, asset_id, visibility, slug, created_at, updated_at)
       VALUES (?, ?, ?, 'public', ?, ?, ?)`,
    ).bind(
      `pg_${crypto.randomUUID()}`,
      userId,
      assetId,
      randomSlug(),
      now,
      now,
    ),
  ]);
  return { ok: true, page: await readPage(env.DB, userId, assetId) };
}

/**
 * The address a person opens: the public link of a shared page, or the
 * console route that checks the session and signs a view.
 */
export function pageLink(
  env: PageEnv,
  page: Pick<Page, "visibility" | "slug" | "assetId">,
  appOrigin: string,
): { visibility: PageVisibility; url: string } {
  return page.visibility === "public"
    ? {
        visibility: "public",
        url: new URL(`/p/${page.slug}/`, pagesOrigin(env, appOrigin)).href,
      }
    : privatePageLink(page.assetId, appOrigin);
}

/** Where the owner opens any HTML file of theirs as a page. */
export function privatePageLink(
  assetId: string,
  appOrigin: string,
  version?: number,
): { visibility: "private"; url: string } {
  const url = new URL(`/library/page/${assetId}`, appOrigin);
  if (version !== undefined) url.searchParams.set("version", String(version));
  return { visibility: "private", url: url.href };
}

/**
 * A signed view of one version of an HTML file, for its owner's session to
 * redirect to. It names the asset, not a page row: every HTML file opens
 * for its owner, shared or not.
 */
export async function issuePageView(
  env: PageEnv,
  view: { assetId: string; version: number },
  appOrigin: string,
): Promise<string> {
  const pepper = env.TOKEN_PEPPER;
  if (!pepper) throw new Error("TOKEN_PEPPER is required to sign page views.");
  const expires = nowSeconds() + PAGE_VIEW_TTL_SECONDS;
  const signature = await digest(
    pepper,
    viewMessage(view.assetId, view.version, expires),
  );
  return new URL(
    `/v/${view.assetId}/${view.version}/${expires}/${signature}/`,
    pagesOrigin(env, appOrigin),
  ).href;
}

/**
 * `GET /p/{slug}/…` and `GET /v/{page}/{expires}/{signature}/…`. A page that
 * is missing, private on its public path, or whose asset has gone answers
 * 404, never 403, so a slug cannot be probed.
 */
export async function servePage(env: PageEnv, url: URL): Promise<Response> {
  const route = await resolvePageRoute(env, url);
  if ("response" in route) return route.response;
  const { page, prefix, name, visibility, version } = route;
  if (name === null)
    return new Response(null, {
      status: 301,
      headers: { location: prefix, "cache-control": "no-store" },
    });
  const file =
    name === ""
      ? await readEntry(env, page, version)
      : await readFolderFile(env, page, name);
  if (file === null) return notFound();
  const type = file.metadata.contentType;
  return new Response(file.object.body, {
    headers: {
      ...pageHeaders(prefix, type, visibility),
      "Content-Length": String(file.object.size),
    },
  });
}

/** The fixed headers of every page response, ADR-0026. */
export function pageHeaders(
  prefix: string,
  type: string,
  visibility: PageVisibility,
): Record<string, string> {
  const cdns = PAGE_CDNS.join(" ");
  return {
    "Content-Type": TEXT_TYPES.has(type) ? `${type}; charset=utf-8` : type,
    "Content-Security-Policy": [
      "sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads",
      "default-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
      "frame-src 'none'",
      "object-src 'none'",
      `script-src ${prefix} 'unsafe-inline' 'wasm-unsafe-eval' ${cdns}`,
      `style-src ${prefix} 'unsafe-inline' ${cdns} https://fonts.googleapis.com`,
      `font-src ${prefix} data: ${cdns} https://fonts.gstatic.com`,
      `img-src ${prefix} data: blob: ${cdns}`,
      `media-src ${prefix} data: blob:`,
      `connect-src ${prefix} ${cdns}`,
      "worker-src blob:",
    ].join("; "),
    "Permissions-Policy": [
      "accelerometer=()",
      "ambient-light-sensor=()",
      "bluetooth=()",
      "camera=()",
      "clipboard-read=()",
      "display-capture=()",
      "geolocation=()",
      "gyroscope=()",
      "hid=()",
      "magnetometer=()",
      "microphone=()",
      "midi=()",
      "payment=()",
      "serial=()",
      "usb=()",
    ].join(", "),
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow",
    "X-Content-Type-Options": "nosniff",
    // The document's origin is opaque, so its own files are cross-origin
    // loads to it (memory:mem_5caa2a03-556c-4a55-97b0-3addfbfe9d68).
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Cache-Control": visibility === "public" ? "no-cache" : "private, no-store",
    ...(type.startsWith("font/") ? { "Access-Control-Allow-Origin": "*" } : {}),
  };
}

type PageRoute =
  | { response: Response }
  | {
      page: Pick<Page, "userId" | "assetId">;
      prefix: string;
      /** null: the prefix without its slash; "": the page itself. */
      name: string | null;
      visibility: PageVisibility;
      /** The version a private view names; a public link serves the current one. */
      version?: number;
    };

async function resolvePageRoute(env: PageEnv, url: URL): Promise<PageRoute> {
  const publicMatch = PUBLIC_PATH.exec(url.pathname);
  if (publicMatch) {
    const [, slug, slash, encoded] = publicMatch;
    const page = await env.DB.prepare(
      `SELECT page_id AS pageId, user_id AS userId, asset_id AS assetId
         FROM pages WHERE slug = ? AND visibility = 'public'`,
    )
      .bind(slug)
      .first<Pick<Page, "pageId" | "userId" | "assetId">>();
    if (page === null) return { response: notFound() };
    const name = slash ? decodeName(encoded ?? "") : null;
    if (name === undefined) return { response: notFound() };
    return {
      page,
      prefix: `${url.origin}/p/${slug}/`,
      name,
      visibility: "public",
    };
  }
  const viewMatch = VIEW_PATH.exec(url.pathname);
  if (viewMatch) {
    const [, assetId, versionText, expiresText, signature, slash, encoded] =
      viewMatch;
    const version = Number(versionText);
    const pepper = env.TOKEN_PEPPER;
    const now = nowSeconds();
    const expires = Number(expiresText);
    if (
      !pepper ||
      expires <= now ||
      expires > now + PAGE_VIEW_TTL_SECONDS ||
      !sameDigest(
        signature,
        await digest(pepper, viewMessage(assetId, version, expires)),
      )
    ) {
      return {
        response: Response.json(
          {
            error: "invalid_signature",
            message: "Open the page from Library again.",
          },
          { status: 403, headers: { "cache-control": "no-store" } },
        ),
      };
    }
    const page = await env.DB.prepare(
      "SELECT user_id AS userId, asset_id AS assetId FROM assets WHERE asset_id = ?",
    )
      .bind(assetId)
      .first<Pick<Page, "userId" | "assetId">>();
    if (page === null) return { response: notFound() };
    const name = slash ? decodeName(encoded ?? "") : null;
    if (name === undefined) return { response: notFound() };
    return {
      page,
      prefix: `${url.origin}/v/${assetId}/${version}/${expires}/${signature}/`,
      name,
      visibility: "private",
      version,
    };
  }
  return { response: notFound() };
}

/**
 * The page's own HTML, while its asset is ready, unexpired and HTML: the
 * current version, or the one a private view names.
 */
async function readEntry(
  env: PageEnv,
  page: Pick<Page, "userId" | "assetId">,
  version?: number,
) {
  const asset = await readAsset(env.DB, page.userId, page.assetId);
  if (asset === null || asset.contentType !== "text/html") return null;
  if (version === undefined || version === asset.version)
    return readAssetObject(env, asset);
  const named = await env.DB.prepare(
    "SELECT object_id AS objectId FROM asset_versions WHERE asset_id = ? AND version = ?",
  )
    .bind(page.assetId, version)
    .first<{ objectId: string }>();
  return named === null
    ? null
    : readAssetObject(env, { ...asset, objectId: named.objectId });
}

/** A file in the page asset's folder, by name, of a type a page may load. */
async function readFolderFile(
  env: PageEnv,
  page: Pick<Page, "userId" | "assetId">,
  name: string,
) {
  const member = await env.DB.prepare(
    `SELECT a.asset_id AS assetId
       FROM asset_folder_files home
       JOIN asset_folder_files m ON m.folder_id = home.folder_id AND m.user_id = home.user_id
       JOIN assets a ON a.asset_id = m.asset_id AND a.user_id = m.user_id
      WHERE home.asset_id = ? AND home.user_id = ?
        AND a.file_name = ? AND a.state = 'ready'
        AND (a.expires_at IS NULL OR a.expires_at > ?)
      ORDER BY a.created_at DESC, a.asset_id DESC LIMIT 1`,
  )
    .bind(page.assetId, page.userId, name, nowSeconds())
    .first<{ assetId: string }>();
  if (member === null) return null;
  // The page's own file must still be live for any sibling to be served.
  const [entry, asset] = await Promise.all([
    readAsset(env.DB, page.userId, page.assetId),
    readAsset(env.DB, page.userId, member.assetId),
  ]);
  if (entry === null || asset === null) return null;
  const stored = await readAssetObject(env, asset);
  if (stored === null || !PAGE_TYPES.has(stored.metadata.contentType))
    return null;
  return stored;
}

function viewMessage(
  assetId: string,
  version: number,
  expires: number,
): string {
  return `page-view:${assetId}:${version}:${expires}`;
}

function decodeName(encoded: string): string | undefined {
  try {
    return decodeURIComponent(encoded);
  } catch {
    return undefined;
  }
}

function notFound(): Response {
  return Response.json(
    { error: "not_found" },
    {
      status: 404,
      headers: { "cache-control": "no-store", "x-robots-tag": "noindex" },
    },
  );
}

function randomSlug(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
