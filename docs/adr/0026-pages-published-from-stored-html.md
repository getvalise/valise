# 0026. Pages: a stored HTML file published, public or private, from its own host

Date: 2026-11-29
Status: accepted
Amends: ADR-0003 (`update_asset` gains `page`; 2026-11-30, `upload_asset`
gains `version_of`), ADR-0015 (an HTML asset can carry a page; deleting the
asset removes it; 2026-11-30, an asset keeps versions).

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

- Replacing a page's file in place was closed by the amendment of
  2026-11-30: a file keeps versions, and a new one is `upload_asset` with
  `version_of`.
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
tab's keyset paging (`pagesAfter`). The tab reads "Pages", with no count
(2026-12-26; it was "Pages (n)", the loaded page's rows, so 36 and 895 both
read "30+"). The search, project and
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

### 2026-11-30: snapshots belong to their bookmark, every HTML file opens privately, files keep versions

The owner reviewed the Pages tab on 2026-11-30 and found it chaotic
(todo:tdo_11b4ca29-8349-4836-8cb3-1753a934233c). What production held that
day, read with single `scripts/prod-read.mjs` statements:

- 12 ready HTML files, so 12 Pages rows. 4 are Chrome snapshots
  (`inert-dom-v4`). Three are linked by a `document` source. The fourth,
  asset:ast_90153aaf-97da-4817-8506-ac6555e7bbcd, the Notion page "A new
  shape for work", is linked by no source: its bookmark,
  source:src_0cdf2011-a819-4d2b-bf1d-f322a96917d5, was saved 30 seconds after
  the archive upload as a plain `bookmark` without it. Its folder holds 65
  files, 53 of them fonts (`font/woff2`, `font/woff`); those 53 are every font
  in the store.
- Two chains of one page uploaded again and again. OpenCode agent spacing:
  four HTML files in one folder, the older three retitled "Superseded: …
  (use asset:…)", one of those carrying a private page. Lutonhof living room:
  three files, the oldest retitled "(superseded)", the newer two each with
  its own public page, so two different public links to two versions of one
  model.
- 5 page rows: 2 public, 3 private.

Why agents supersede: `update_asset`'s description says "The file's bytes
never change; a new version is a new upload", and no call replaces a file's
bytes. An agent with a new version does the only thing on offer, uploads a
new file, and then retitles the old one so nobody uses it. The open question
"Replacing a page's file in place" was forced by exactly this; it is closed
here.

#### What Pages lists, and what a snapshot is

An HTML file that a source links, at any revision, is that source's snapshot.
Every snapshot in production was written by the Chrome extension's Archive
full page, which links its HTML to the source it saves. A snapshot is part
of its bookmark: it is listed on neither the Pages tab nor the Documents
tab, and it cannot be shared. It opens in the archive viewer
(`/library/archive/<asset id>`, CSP `sandbox` with no scripts), which renders
it as a page. Pages lists every other ready HTML file: the pages people and
agents made.

The test is the link, not the description text ("Chrome HTML snapshot …")
or the uploading client, because the link is what makes it the bookmark's,
and both of those can change. An HTML report an agent links to a bookmark on
purpose becomes that bookmark's attached document the same way; the
bookmark's pane is where it then lives.

#### Private by default

Every HTML file on the Pages tab opens for its owner, running its scripts,
with no publish step. A `pages` row now means one thing: the file is shared
at a public link. Private is no longer a state a file is put in; it is what
every file is until shared.

- Open page, in the row and the pane, goes to `/library/page/<asset id>`,
  which checks the session and answers 303 to a signed view for any ready
  HTML file of the owner's that is not a snapshot, with or without a page
  row. The signed path names the asset and its version instead of a page:
  `/v/{asset_id}/{version}/{expires}/{signature}/`, HMAC with `TOKEN_PEPPER`
  over `page-view:{asset_id}:{version}:{expires}`, an hour, same sandbox and
  headers as before. Links signed under the old `pg_` shape live an hour, so
  nothing carries over.
- Share link makes the row, `visibility = 'public'`, with a new slug. The
  pane then shows the link, Copy link and Stop sharing.
- Stop sharing deletes the row; the link answers 404 from then on, and
  sharing again makes a new link. That is the old Off, and still how a leaked
  link is killed. The pane does not explain it in a sentence; the control
  reads Share link again, and the ADR and the tool description carry the
  consequence.
- A row with `visibility = 'private'`, which only the old control wrote, is
  read as not shared. Share link on such a file deletes it and inserts a new
  row, so a slug that was once public and then made private cannot come back.
  The data fold below deletes the three such rows.

#### Versions

A file keeps its versions. The asset id, its folder, its shared link, its
title, tags and project stay; only the bytes change.

- `asset_versions` is append-only: `asset_id`, `version` (1, 2, …),
  `object_id`, `file_name`, `note`, `source_agent`, `source_client`,
  `source_session`, `created_at`, primary key `(asset_id, version)`.
  `assets.object_id` is the current version's object. An additive migration
  writes version 1 for every ready asset from its own row (222 rows in
  production).
- A new version is an upload. The pending upload row records the asset it
  versions; finalize verifies the bytes as every upload does, then in one
  `db.batch` inserts the version, points the asset at the new object, writes
  the asset's projection statement, and removes the pending row. Processing
  is queued again for a type that has an extractor. Its content type must be
  the current one's; a different type is a different file.
- A shared page serves the current version at the same link. The owner's
  private view can open any version; the files beside it are the folder's
  current files.
- Deleting the asset deletes every version's object. Expiry applies to the
  asset, so to all its versions. Backups carry `asset_versions` and every
  object a version names (`scripts/recovery-policy.mjs`).
- Restoring an earlier version as current is not built; an agent uploads it
  again as a new version. Open question below.

Tool surface, an ADR-0003 amendment of the same date:

- `upload_asset` gains `version_of`, a stored file's id, and `version_note`,
  one line on what changed. With `version_of`, the result's `id` is that
  file's id and `version` the number it becomes once the bytes are stored;
  `folder` and `expires_in_seconds` are refused; `title`, `description`,
  `project` and `tags`, if sent, update the file's details as `update_asset`
  would. The description gains one sentence: "To store a new version of a
  file, pass version_of with its id: the id, folder and page link stay."
- `update_asset` loses "The file's bytes never change; a new version is a
  new upload." It reads "The bytes change only through upload_asset with
  version_of." `page` keeps two documented values: `public` shares the file
  at a link anyone holding it can open; `private` stops sharing. `off` stays
  in the enum as `private`'s alias, so a caller from before keeps working. `page` on a snapshot is a
  tool error naming the source that holds it, and changes nothing.
- `fetch` of an asset carries `version` and `versions` in its metadata, and
  `page` (`{ visibility, url }`) for every HTML file that is not a snapshot:
  `url` is the console's `/library/page/<id>` until it is shared, then the
  public link. A snapshot's metadata carries `snapshot_of`, the source id.
- The `upload_asset` result for `text/html` carries `page_url`, the private
  link, so an agent can hand the owner the page as soon as the PUT succeeds
  without a second call.

Console, P14: the pane holds the shared `VersionHistory` line, "4 saved
versions · last 2026-11-30", which opens a modal table, newest first:
version, saved, by, and the note as what changed. Selecting a version shows
its file name, size and note, with Open version n for HTML (the private view
of that version, `/library/page/<id>?version=n`) or Download version n for
any other type. With one version the line is absent; the row and
the pane's meta line carry the date.

#### The list row

A Pages row is the title (the whole row opens the pane, P13), one meta line,
"HTML · 557 KB · v4 · Updated 30 Nov 2026", a Shared badge when a link
exists, and Open page. `Updated` is the current version's `created_at`, as
`Day` renders it, with the full UTC time on hover. Tags and project sit in
the row's right column as on Documents. There is no processing line and no
Processing details button.

A Documents row gains "Saved <day>" the same way. On both tabs a row whose
type has no extractor (`processingFormat` in `app/concepts/asset-formats.ts`
returns null; HTML is one) shows no processing text and no Processing
details button; a supported type's row keeps them.

#### The details pane

For a page, top to bottom:

1. Title, editable, and the meta line from the row.
2. Open page (primary) and Download.
3. Sharing: "Not shared. Only you can open it." and Share link; or the
   link in mono, Copy link and Stop sharing. One control in one place, reversed by itself (P12).
4. The versions line, when there is more than one.
5. Description, project and tags, the existing one-field editors.
6. "4 files beside it", a native disclosure listing each folder file with its
   size and a download link, closed by default. The page's scripts and
   styles live there; they are rarely what the owner came for.
7. Retention, Archive and Delete, unchanged.

Gone from a page's pane: "Off removes the link; publishing again makes a new
one", "No extracted text yet …", the Searchable content section, "Text
extraction is not available for this file type …", Process file and Refresh
processing status. For a type with no extractor the processing section is
absent, not explained.

The stale pane in the owner's screenshot is a state bug. The loader prefers
`?processing=<file>` over `?details=<item>`, and each row's details link is
built from `back`, which keeps `processing` and `review`. A click on a
folder's file set `processing`; the next row's link kept it, so the old
folder's 65-file list stayed on screen beside every later row. A details
link drops both parameters.

#### A bookmark with a snapshot

The bookmark's row shows "Snapshot" after its Saved date. Its pane gains a
Snapshot section under the byline, before the saved article: "The full page
as it looked on 21 Nov 2026, 12 files." with View snapshot, which opens the
archive viewer in a new tab, and Download. Attached documents no longer
lists the snapshot. A snapshot whose file is gone (expired, deleted) can no
longer be told from any other linked file, so it stays in Attached documents
as "Document unavailable", the line every missing linked file already gets.

#### Fonts

Archive full page keeps the HTML, `page.css` and the images, and no fonts.
`@font-face` rules are left out of `page.css`, so no font is fetched and the
snapshot falls back to the viewer's fonts; a font URL anywhere else is not
an image type and is not kept either. On the Notion page that is 53
of 65 files and most of its weight. The cost: a page that draws icons with an
icon font shows the ligature's text, such as "arrow_forward", in place of the
icon. Scripts stay out: a snapshot is an inert copy of the DOM, and a live
application's scripts run against a frozen copy of their own output break it
and would end the no-scripts viewer that makes a captured page safe to open.
The extension's version goes to 0.11.0; its disclosure text is unchanged,
because it already names styles and images only.

#### Existing data

Two migrations, so the build applies what is additive and a person runs what
deletes.

- Additive, applied by the deploy: `asset_versions` and version 1 for every
  ready asset.
- By hand (`-- valise:by-hand`, `drizzle/0086_pages_data_fold.sql`), run
  with `npm run db:migrate:prod`; the owner agreed to all three on
  2026-11-30. `test/d1/pages-data-fold.worker.test.ts` runs it on rows shaped
  like production's:
  - Link the Notion snapshot to its bookmark: revision 2 of
    source:src_0cdf2011-a819-4d2b-bf1d-f322a96917d5, with the same fields as
    revision 1 and asset:ast_90153aaf-97da-4817-8506-ac6555e7bbcd linked.
  - Fold each chain into its newest file. OpenCode: versions 1 to 4 of
    asset:ast_97118d1a-fcd2-433d-a170-e93fa735313d are the objects of
    ast_7e81b2c4-…, ast_0a5c2bdb-…, ast_7fb61e76-… and its own, in upload
    order, each old file's title, less its "Superseded" marking, kept as its
    version's `note`. A chain folds only whole: if any file in it is gone or
    linked by a source, or its head already has a second version, the
    migration leaves that chain alone. Lutonhof: versions 1 to 3 of
    asset:ast_63f5f9c9-2c24-40e8-8449-26950abad4f8 from ast_a3d25a90-…,
    ast_c986341c-… and its own. The older asset rows, their folder entries,
    processing rows, projections and page rows are deleted; their objects
    stay, named by the versions. The newest Lutonhof file keeps its public
    link; ast_c986341c-…'s public link stops answering.
  - Delete the 53 `font/*` files in folder ast_90153aaf-…: asset rows, folder
    entries, projections and `objects` rows. The R2 bytes go with the
    nightly sweep's step 4, which deletes keys no `objects` row names.
  - Delete the three `visibility = 'private'` page rows.

After both, Pages lists three rows: Lutonhof living room (v3, shared),
OpenCode agent spacing (v4) and the MotherDuck Design Sprint slide.

#### Interaction contract

User jobs. (1) Open a page I or an agent made, now, without deciding anything
about it. (2) Send a page to someone, and stop it reaching them later. (3)
Know which version I am looking at and when it was made, and see the earlier
ones. (4) Find a bookmark's captured page from the bookmark.

Default populated view. Pages: one row per page, newest version first, thirty
per page with `pagesAfter`, each with its date, version when above 1, Shared
badge when shared, and Open page. No snapshots, no superseded copies, no
processing text. A bookmark with a snapshot: its Saved date and "Snapshot" in
the row, the Snapshot section in its pane.

Primary action. Open page, on the row and first in the pane. For a bookmark,
View snapshot.

Disclosed secondary details. Sharing, the version history modal, the files
beside the page, retention, archive, delete, download. Each version's note,
size and client in the history table.

Failure states. A file whose bytes are gone: Open page answers 404 "This file
is no longer available as a page." A signed view after its hour: 403 "Open the page
from Library again." A shared link after Stop sharing, or to a file deleted:
404. A version upload whose type differs: tool error naming both types,
nothing changed. A version upload whose PUT never arrives: the pending row
expires as any upload's does, and the file stays on its current version.
Share on a snapshot: refused in the tool; the console offers no control.
No HTML files: the existing empty line.

Loading budget. Pages adds no query: the existing `listAssetsPage` gains
`NOT EXISTS` over `source_revision_assets` (indexed by asset) and a version
count from `asset_versions`'s primary key. Documents' folder query gains the
same `NOT EXISTS`. The history modal is one query when opened. A bookmark's
pane already reads its linked assets. Opening a page is unchanged: one D1
read, one R2 read per file.

Evidence boundary. Data integrity: the d1 suite (version append and asset
repoint in one batch with the projection; a type change refused; delete
removes every version's object; a snapshot left out of both lists; a
private row read as unshared and replaced with a new slug). Retrieval: mcp
worker tests (`upload_asset` with `version_of` keeps the id and the public
slug and serves the new bytes; `fetch` carries `version`, `versions`,
`page` and `snapshot_of`; `page` on a snapshot refused). Browser
usability: a Playwright spec on a store of 60 HTML files, 5 of them
snapshots and one with 4 versions: Pages shows 55 rows in pages of 30, each
with a date; Open page works with no sharing; Share, Copy and Stop sharing;
the history modal; the bookmark's Snapshot section; opening a folder file
then the next row shows only the next row's pane; screenshots at 1280 and
390. Capture: the extension unit test keeps an `@font-face` file out and
the images in. Production: after the fold, the Notion bookmark shows its
snapshot, Pages shows three rows, and the Lutonhof link opens version 3.

Mocks of the list, the pane and the bookmark with its snapshot, at 1280 and
390: `docs/design/evidence/2026-11-30-pages/`.

#### Owner decisions this amendment waits on

1. Fold the two supersede chains, deleting five asset rows whose bytes become
   versions, with Lutonhof keeping its newest public link. Default: yes.
2. Delete the 53 captured font files from the Notion snapshot. Default: yes.
3. Snapshots keep leaving scripts out, though the review named JS among what
   to capture. Default: no scripts.

#### Open questions this amendment adds

- **Making an earlier version current.** Forced by: a page whose newest
  version is wrong and whose earlier bytes the agent no longer has. Kept
  open by: a version is one `upload_asset` away for an agent holding the
  file, and the history table already opens and downloads every version.
- **Archive again as a snapshot version.** Forced by: a bookmark archived
  twice, now two snapshots on two revisions. Kept open by: each capture has
  its own folder of images and stylesheet, which a version of the HTML alone
  would not carry.
