import {
  type AssetEnv,
  digest,
  readAsset,
  readAssetObject,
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
  /^\/v\/(pg_[0-9a-f-]{36})\/(\d{1,12})\/([\w-]{43})(?:(\/)([^/]*))?$/;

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

/** The owner's page for an asset, or null. */
export async function readPage(
  db: D1Database,
  userId: string,
  assetId: string,
): Promise<Page | null> {
  return db
    .prepare(`${SELECT_PAGE} WHERE user_id = ? AND asset_id = ?`)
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
      `${SELECT_PAGE} WHERE user_id = ? AND asset_id IN (SELECT value FROM json_each(?))`,
    )
    .bind(userId, JSON.stringify(assetIds))
    .all<Page>();
  return new Map(results.map((page) => [page.assetId, page]));
}

export type SetPageOutcome =
  | { ok: true; page: Page | null }
  | { ok: false; reason: "missing" | "not_html"; contentType?: string };

/**
 * Publish, switch or turn off an asset's page. Only a ready HTML asset of
 * the owner's can carry one. Switching keeps the slug; off deletes the row,
 * so publishing again makes a new link.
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
  if (visibility === "off") {
    await env.DB.prepare("DELETE FROM pages WHERE user_id = ? AND asset_id = ?")
      .bind(userId, assetId)
      .run();
    return { ok: true, page: null };
  }
  const now = nowSeconds();
  await env.DB.prepare(
    `INSERT INTO pages (page_id, user_id, asset_id, visibility, slug, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(asset_id) DO UPDATE SET visibility = excluded.visibility,
       updated_at = excluded.updated_at
     WHERE pages.user_id = excluded.user_id`,
  )
    .bind(
      `pg_${crypto.randomUUID()}`,
      userId,
      assetId,
      visibility,
      randomSlug(),
      now,
      now,
    )
    .run();
  return { ok: true, page: await readPage(env.DB, userId, assetId) };
}

/**
 * The address a person opens: the public link, or for a private page the
 * console route that checks the session and signs a view.
 */
export function pageLink(
  env: PageEnv,
  page: Pick<Page, "visibility" | "slug" | "assetId">,
  appOrigin: string,
): { visibility: PageVisibility; url: string } {
  return {
    visibility: page.visibility,
    url:
      page.visibility === "public"
        ? new URL(`/p/${page.slug}/`, pagesOrigin(env, appOrigin)).href
        : new URL(`/library/page/${page.assetId}`, appOrigin).href,
  };
}

/** A signed view of a page, for its owner's session to redirect to. */
export async function issuePageView(
  env: PageEnv,
  page: Pick<Page, "pageId">,
  appOrigin: string,
): Promise<string> {
  const pepper = env.TOKEN_PEPPER;
  if (!pepper) throw new Error("TOKEN_PEPPER is required to sign page views.");
  const expires = nowSeconds() + PAGE_VIEW_TTL_SECONDS;
  const signature = await digest(pepper, viewMessage(page.pageId, expires));
  return new URL(
    `/v/${page.pageId}/${expires}/${signature}/`,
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
  const { page, prefix, name, visibility } = route;
  if (name === null)
    return new Response(null, {
      status: 301,
      headers: { location: prefix, "cache-control": "no-store" },
    });
  const file =
    name === ""
      ? await readEntry(env, page)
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
      page: Pick<Page, "pageId" | "userId" | "assetId">;
      prefix: string;
      /** null: the prefix without its slash; "": the page itself. */
      name: string | null;
      visibility: PageVisibility;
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
    const [, pageId, expiresText, signature, slash, encoded] = viewMatch;
    const pepper = env.TOKEN_PEPPER;
    const now = nowSeconds();
    const expires = Number(expiresText);
    if (
      !pepper ||
      expires <= now ||
      expires > now + PAGE_VIEW_TTL_SECONDS ||
      !sameDigest(signature, await digest(pepper, viewMessage(pageId, expires)))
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
      `SELECT page_id AS pageId, user_id AS userId, asset_id AS assetId
         FROM pages WHERE page_id = ?`,
    )
      .bind(pageId)
      .first<Pick<Page, "pageId" | "userId" | "assetId">>();
    if (page === null) return { response: notFound() };
    const name = slash ? decodeName(encoded ?? "") : null;
    if (name === undefined) return { response: notFound() };
    return {
      page,
      prefix: `${url.origin}/v/${pageId}/${expires}/${signature}/`,
      name,
      visibility: "private",
    };
  }
  return { response: notFound() };
}

/** The page's own HTML, while its asset is ready, unexpired and HTML. */
async function readEntry(env: PageEnv, page: Pick<Page, "userId" | "assetId">) {
  const asset = await readAsset(env.DB, page.userId, page.assetId);
  if (asset === null || asset.contentType !== "text/html") return null;
  return readAssetObject(env, asset);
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

function viewMessage(pageId: string, expires: number): string {
  return `page-view:${pageId}:${expires}`;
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
