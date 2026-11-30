# 0026. Pages: a stored HTML file published, public or private, from its own host

Date: 2026-11-29
Status: accepted
Amends: ADR-0003 (`update_asset` gains `page`), ADR-0015 (an HTML asset can
carry a page; deleting the asset removes it).

## Context

The owner wants Valise to host static HTML the way vibegarden hosted
artifacts: a page made in a chat (a Claude artifact, a D3 view, a report) kept
where every client can find it, and opened as a working page rather than
downloaded. The first is "Lutonhof living room", a 103 KB single file whose
three.js scene loads its scripts from `cdn.jsdelivr.net` and its font from
Google Fonts; it is stored as asset:ast_a3d25a90-d64f-4dcf-ae28-e2fab1e428ed.

Valise already stores HTML files (ADR-0015) and already opens an archived web
page through `serveArchiveFile`: a signed path prefix and `Content-Security-Policy:
sandbox` with no `allow-scripts`, so a captured page renders but runs nothing.
An artifact is nothing without its scripts.

Owner decisions of 2026-11-29, recorded on
todo:tdo_6c3fb649-fb27-4353-b8a7-c471d7c0ac60:

- The first choice a page offers is public or private.
- Public means anyone holding the unguessable link, with no sign-in and no
  listing. Private means the owner only, signed in to the console.
- Pages are served from a subdomain, `pages.valise.run`, a second custom
  domain on the same Worker, named by one `PAGES_ORIGIN` var.

## Decision

### A page is a row that points at an HTML asset

`pages` holds `page_id`, `user_id`, `asset_id` (unique), `visibility`
(`public` or `private`), `slug`, `created_at` and `updated_at`. The asset
stays the authority for the bytes, title, project, tags, retention and backup;
a page adds only who may open it and at which address. The page's other files
are the asset's folder (ADR-0015, amendment of 2026-11-02): a stylesheet or
script uploaded with `folder` set to the page's asset is served beside it.

`slug` is 22 base64url characters from 16 random bytes, made when the page is
made. Switching between private and public keeps it, so a link shared earlier
works again when a page goes back to public. Turning a page off deletes the
row, and publishing again makes a new slug: off is how a leaked link is
killed. The slug is stored in clear because the console shows it on every
visit; it grants reading one page the owner chose to make public, which is the
same thing the link does.

Only `text/html` assets that are ready can be published. Deleting the asset
deletes its page in the same batch. An expiring asset can carry a page; the
page stops answering when the asset expires, as every other delivery path
does.

### Serving

Two path shapes, both on the pages origin:

- Public: `GET /p/{slug}/` serves the page's HTML and `/p/{slug}/{name}` a file
  in its folder. `/p/{slug}` redirects to `/p/{slug}/` so relative URLs resolve
  under the prefix. A private or missing page answers 404, never 403, so a
  slug cannot be probed for existence.
- Private: `GET /v/{page_id}/{expires}/{signature}/` and
  `/v/{page_id}/{expires}/{signature}/{name}`. The signature is an HMAC with
  `TOKEN_PEPPER` over `page-view:{page_id}:{expires}`, valid for an hour, the
  archive viewer's scheme. The console route `/library/page/{asset_id}` checks
  the owner's session and answers 303 to a fresh one. A cookie cannot do this
  job: the page's origin is opaque, so it sends none.

Every response is built from server constants, never from stored metadata:

```
Content-Security-Policy: sandbox allow-scripts allow-forms allow-modals
  allow-popups allow-popups-to-escape-sandbox allow-downloads;
  default-src 'none'; base-uri 'none'; form-action 'none';
  frame-ancestors 'none'; frame-src 'none'; object-src 'none';
  script-src {prefix} 'unsafe-inline' 'wasm-unsafe-eval' {CDNS};
  style-src {prefix} 'unsafe-inline' {CDNS} https://fonts.googleapis.com;
  font-src {prefix} data: {CDNS} https://fonts.gstatic.com;
  img-src {prefix} data: blob: {CDNS}; media-src {prefix} data: blob:;
  connect-src {prefix} {CDNS}; worker-src blob:
Permissions-Policy: camera=(), microphone=(), geolocation=(), … (every device)
Referrer-Policy: no-referrer
X-Robots-Tag: noindex, nofollow
X-Content-Type-Options: nosniff
Cross-Origin-Resource-Policy: cross-origin
Cache-Control: no-cache            (public)   private, no-store   (private)
```

`{CDNS}` is `https://cdn.jsdelivr.net https://unpkg.com
https://cdnjs.cloudflare.com https://esm.sh`, vibegarden's list and the hosts
Claude artifacts are written against. `{prefix}` is the page's own path
prefix. `sandbox` without `allow-same-origin` gives the document an opaque
origin, so whatever the page runs cannot read a Valise cookie, call the
console or MCP as the owner, or use `localStorage`; a page that needs storage
must survive without it, as artifacts are already written to.
`Cross-Origin-Resource-Policy: cross-origin` and, for fonts,
`Access-Control-Allow-Origin: *` are what let the opaque document load its own
files (memory:mem_5caa2a03-556c-4a55-97b0-3addfbfe9d68).

A folder file is served only if its type is HTML, CSS, JavaScript, JSON, CSV,
plain text, WebAssembly, an image type, or a font. Anything else is 404.

### The pages host

When `PAGES_ORIGIN` is set and differs from the request's app origin, the
Worker answers on the pages host with `/health`, `/p/` and `/v/` only, and 404
for everything else, so the console, MCP and OAuth are not reachable there. On
the app host, `/p/` and `/v/` are then 404. The separate host is not the
security boundary, the sandbox is; it keeps a public page's reputation (a
Safe Browsing flag, a phishing report) off `app.valise.run`.

When `PAGES_ORIGIN` is unset, both path shapes answer on the app origin under
the same sandbox. That is the self-host default and what tests and staging
use. A self-hoster who opens public pages sets the var and adds the domain.

### MCP

`update_asset` gains `page`: `public`, `private` or `off`. Publishing is not a
new intent a model has to pick a tool for; it is changing a stored file's
state, which `update_asset` already owns, and its scope is `assets:write`.
The result gains `page`, `{ visibility, url }`, where `url` is the public link
or, for a private page, the console URL that opens it for the signed-in
owner. `fetch` of an asset carries the same `page` in its metadata. A call
with `page` on a file that is not HTML is a tool error naming the content
type, and changes nothing.

### Interaction contract

User job. Turn an HTML file already in Valise into a page that opens and runs:
for the owner alone, or for anyone sent the link.

Default populated view. In Library, an HTML file's detail pane has a Page
section above the file's description: a three-way segmented control, Off,
Private, Public, with Off selected. With a page, the selected value is shown,
and under it one line: for Private, "Only you, signed in." and an Open page
link; for Public, the full link as text, a Copy button, and an Open page
link. The file's row in the list shows a "Public page" or "Private page"
badge.

Primary action. Choosing Private or Public. One click publishes; there is no
separate Publish button and no confirmation (P7, P12). The control is one form
posting one field (P2); without scripting each segment is a submit button.

Secondary details. The link text and Copy appear only for Public. The
sandbox's limits (no storage, CDN list) are not on the screen; the ADR and the
tool description carry them.

Reversal. The same control (P12). Off deletes the page and its link; the line
under the control says so before the click, "Off removes the link; publishing
again makes a new one."

Failure states. A file that is not HTML has no Page section. A publish of an
asset that went away answers 404 in the pane's alert line. A private page
opened after the owner's session ended goes through sign-in and back. A
signed private link used after its hour answers 403 with "Open the page from
Library again." A public link to a page turned off or private answers 404.

Loading budget. Publishing is one D1 batch, under 100 ms server time. Opening
a page is one D1 read for the page and asset and one R2 read per file.

Evidence boundary. Data integrity: the d1 suite (one page per asset, cascade
on delete, slug kept across visibility, new slug after off). Serving: worker
tests for headers, host gate, 404 on private and missing, signed-link expiry,
folder files and refused types. Browser usability: a Playwright spec that
publishes an HTML file privately, opens it, sees a script-made element, turns
it public, copies the link, opens it signed out, and turns it off. Production:
the Lutonhof page opening privately from `pages.valise.run`.

## Consequences

- A page is reachable without a session for as long as it is public. The
  console makes the state visible on the file's row.
- Page views are not logged. If public pages need view counts, that is a new
  table and a decision about retaining visitor data.
- Backups carry `pages` (`scripts/recovery-policy.mjs`). A restore keeps slugs,
  so public links survive a restore to the same domain.
- The portable library export (`/library/export`) does not carry pages; a page
  is one click to remake.

## Open questions

- **Replacing a page's file in place.** Forced by: a page whose content
  changes (a new artifact version) where the link must stay. The candidate is
  `update_asset` with `page` on the new file and a `replaces` naming the old
  one, moving the row. Kept open by: today a new version is a new upload and a
  new page, and the first page does not change.
- **`connect-src` beyond the CDNs.** Forced by: a page that has to call an
  API (a weather feed, a public dataset). Kept open by: no page so far fetches
  anything, and a page that can reach any host can beacon whatever its viewer
  types.
- **A listing of public pages.** The owner chose unlisted links on
  2026-11-29. Forced by: wanting a gallery or a profile page.

## Amendments

### 2026-11-30: a Pages tab in Library

The owner found pages hard to find: an HTML file sat among every other
document, and its page state showed only as a badge on its row. Library now
has a third tab, Pages, beside Bookmarks and Documents, at
`/library?view=pages`.

User job. See every HTML file in one place, which of them are published, and
open one.

Default populated view. Every ready HTML file of the owner's, published or
not, one card per file, newest first, thirty per page with the Documents
tab's keyset paging (`pagesAfter`). The tab label counts them like the other
two, "Pages (n)", with "+" when there is a next page. The search, project and
tag filters apply. A published file's card shows its "Public page" or
"Private page" badge and an Open page link; an unpublished one shows neither.
The file kind on every document card reads "HTML", no longer "Saved page",
so the word page means a published page only.

Primary action. Open page on the card, which opens the page in a new tab:
the public link, or for a private page `/library/page/:assetId`, which
signs a view. Publishing stays where it was: the Page control in the file's
details, which now opens on this tab and returns to it after a change.

Secondary details. The card's details pane, as on Documents: folder, Page
control, processing. Folder grouping is a Documents action, so cards on this
tab have no selection box.

Failure states. No HTML files: "No HTML files in this view. Upload one, then
publish it as a page from its details." A details link to an HTML file not
on the current page opens the fallback pane, which now carries the Page
control too, so a file that is not its folder's first file can be published.

Loading budget. One more D1 query per Library load, the same
`listAssetsPage` the attach picker uses, filtered by `content_type =
'text/html'`, plus the page rows for its thirty ids in the existing
`readPagesFor` read.

Evidence boundary. Browser usability: a Playwright spec that uploads an HTML
file and a text file, finds only the HTML file on the Pages tab, publishes it
privately from there, opens it from its card, and turns it off; screenshots at
1280 and 390. Data integrity and serving are unchanged from the decision.
