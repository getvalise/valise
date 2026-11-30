# Chrome Web Store

What the Chrome Web Store requires to publish `clients/chrome-extension`
(Valise capture, Manifest V3), what Valise already meets, and what only the
owner can do. Requirements were read from developer.chrome.com on 2026-11-29.
Each source is listed with the "Last updated" stamp its page showed; several
stamps are older than the text they sit on, so a stamp is a lower bound, not
the date the rule took effect. A requirement no primary page states is marked
unconfirmed.

The work is to-do `todo:tdo_1cf6306c-d4c2-455d-9a14-8eea7054a1dd`. The privacy
page it depends on is `todo:tdo_0f44f7bd-4bb3-4760-a311-2722eb39145e` in project
`valise-website`, served at https://getvalise.dev/privacy/
(`docs/operations/legal-pages.md`). How the extension connects, stores tokens and revokes is
`docs/operations/chrome-capture.md`.

## Account

| Requirement | Source |
|---|---|
| Register as a Chrome Web Store developer and pay a one-time $5 fee. Members invited to an existing publisher pay nothing. The account email can never change. | [register](https://developer.chrome.com/docs/webstore/register) (2026-11-02); the amount is in [cws-role-expansion-developer-dashboard](https://developer.chrome.com/blog/cws-role-expansion-developer-dashboard) (2026-04-28) |
| 2-Step Verification on the Google account, "prior to publishing an extension or updating an existing extension", including through the API. | [two-step-verification](https://developer.chrome.com/docs/webstore/program-policies/two-step-verification) (2022-11-01) |
| A verified contact email and a publisher name. A physical address only for items that sell something. | [set-up-account](https://developer.chrome.com/docs/webstore/set-up-account) (2023-10-16) |
| Declare trader or non-trader (EU Digital Services Act). A trader's legal name, address and an SMS-capable phone number are shown publicly at the bottom of the listing. | [trader-verification-faq](https://developer.chrome.com/docs/webstore/program-policies/trader-verification-faq); [trader-disclosure](https://developer.chrome.com/docs/webstore/program-policies/trader-disclosure) (2024-02-09) |
| A new publisher may have at most two published extensions until it asks for more. | [publish](https://developer.chrome.com/docs/webstore/publish) |
| Individual and group publishers are no longer distinct; members get a Viewer, Item Manager, Editor or Admin role. | [share-ownership](https://developer.chrome.com/docs/webstore/share-ownership) (2026-04-15) |
| Optional: a verified publisher shows an official URL under the title. Verify `getvalise.dev` in Google Search Console, then pick it under Official URL. | [cws-dashboard-listing](https://developer.chrome.com/docs/webstore/cws-dashboard-listing) (2020-12-07) |

## Policy

**Single purpose.** "An extension must have a single purpose that is narrow
and easy to understand"; several functions within one focus area are allowed,
and "excessive permissions unrelated to your extension's single purpose will
be viewed as enabling unrelated functionalities"
([quality-guidelines](https://developer.chrome.com/docs/webstore/program-policies/quality-guidelines),
[FAQ](https://developer.chrome.com/docs/webstore/program-policies/quality-guidelines-faq),
2024-07-10). Valise capture's purpose, for the dashboard field:

> Save the page you are viewing to your own Valise account: its article, a
> full-page archive with its styles and images, a highlighted passage, or a
> to-do that links to it.

**User data.** Clipping page content and having a login both count as handling
user data
([user-data-faq](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)).
That brings three obligations:

- A privacy policy linked in the dashboard, accurate and current, even when
  data stays local
  ([privacy](https://developer.chrome.com/docs/webstore/program-policies/privacy),
  2022-11-01). The site that hosts it must also carry the Limited Use
  statement: "The use of information received from Google APIs will adhere to
  the Chrome Web Store User Data Policy, including the Limited Use
  requirements"
  ([limited-use](https://developer.chrome.com/docs/webstore/program-policies/limited-use),
  2022-11-01). The page is https://getvalise.dev/privacy/, a static page of
  the getvalise.dev site (`src/pages/privacy.html` in getvalise/getvalise.dev);
  it carries that sentence verbatim under "Chrome extension". Its extension facts
  come from `chrome-capture.md`; `legal-pages.md` maps every claim to its
  file.
- Limited Use: data is used only for the single purpose, never sold, used for
  ads or credit decisions, and read by a person only with consent, for
  security, or for legal compliance. Transport must be HTTPS
  ([limited-use](https://developer.chrome.com/docs/webstore/program-policies/limited-use);
  user-data FAQ items 7 to 9). Valise meets this by construction: captures go
  only to the endpoint the user signed in to.
- Prominent disclosure and consent inside the extension's own interface,
  before the data is handled. A disclosure "must not be located only in a
  privacy policy", the store description does not count, and the user must
  take "a specific action clearly agreeing"
  ([disclosure-requirements](https://developer.chrome.com/docs/webstore/program-policies/disclosure-requirements),
  2022-11-01, FAQ item 10). The page sets no threshold below which it stops
  applying. Valise capture 0.10.0 meets it. Until the user agrees, the
  popup's sign-in prompt carries a section "What this extension sends" and
  its button reads Agree and connect; a connection made before 0.10.0 gets
  the same section as "Before you save" with Agree and continue, and the
  popup sends nothing, not even the page's address, until then. Closing the
  popup is declining. The agreement is stored locally and versioned. The
  interaction contract and the exact text are in `chrome-capture.md`,
  "Disclosure and consent".

**Remote code.** Calling remote code without declaring it is rejected; a
`<script>` from outside the package, `eval` of fetched text and interpreters
for fetched commands are banned
([cws-dashboard-privacy](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy),
2020-06-12;
[mv3-requirements](https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements),
2024-04-03). Valise capture answers "No, I am not using remote code": the
extractor is bundled by `build.mjs` and injected from the package, and the
extension pages' CSP is `script-src 'self'`. Minification is allowed,
obfuscation is not
([code-readability](https://developer.chrome.com/docs/webstore/program-policies/code-readability)).

## Privacy practices tab

The tab asks for the single purpose, a justification per manifest permission,
the remote-code answer, which data types the item collects, and three
certifications ([cws-dashboard-privacy](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)).
Whether host permissions get their own field is unconfirmed; justify them
anyway.

| Permission | Justification |
|---|---|
| `activeTab` | Reads the one tab the user opened the popup on, after that click, to find its article and capture it. No access to other tabs. |
| `scripting` | Injects the extension's own bundled extractor and capture function into that tab with `chrome.scripting.executeScript`. Nothing is fetched from a server. |
| `storage` | Keeps the endpoint, the OAuth tokens and settings in `chrome.storage.local`, restricted to trusted extension contexts. Never synced. |
| `identity` | Runs the OAuth sign-in to Valise with `chrome.identity.launchWebAuthFlow`. |
| `https://app.valise.run/*` (host) | The Valise API that stores the user's captures. Required at install because a site-access prompt takes focus and Chrome closes a popup that loses it, ending Connect; `chrome-capture.md` records the 0.5.0 failure. |
| `https://*/*`, `http://localhost/*`, `http://127.0.0.1/*` (optional host) | Valise is open source and can be self-hosted at any HTTPS address. When the user enters their own Valise endpoint in Settings, the extension asks Chrome for that one host, so it can send captures to it; it is removed when the endpoint changes. It is never requested to read or change web pages: page access is `activeTab` only. Nothing is requested at install. |

Install shows no warning for `activeTab`, `identity`, `scripting` or
`storage`
([permissions-list](https://developer.chrome.com/docs/extensions/reference/permissions-list),
2026-09-09), and optional host permissions are granted at runtime, not at
install
([declare-permissions](https://developer.chrome.com/docs/extensions/develop/concepts/declare-permissions),
2024-02-05). `https://*/*` in `optional_host_permissions` is the documented
pattern for hosts known only at runtime
([permissions API](https://developer.chrome.com/docs/extensions/reference/api/permissions),
2026-11-06), but the minimum-permission rule covers optional permissions too,
and review may take longer for broad host patterns. Whether an optional one
triggers the longer review is unconfirmed. The owner kept it on 2026-11-30
(`todo:tdo_7b43874b-7ea2-4518-8aa7-8ea78ca365c8`), so the store build
connects to self-hosted endpoints, and the justification above says why.

Data types to declare, from the categories in the user-data FAQ: website
content (page HTML, article text, images and fonts of a saved page), web
history (the URL and title of the active tab, sent when the popup opens to
ask whether the page is already saved), user-generated content (notes, tags,
projects, to-dos, highlights) and authentication information (the OAuth
tokens, held locally). The certification wording is not on any doc page; it
matches the three Limited Use prohibitions above.

## Listing assets

| Asset | Requirement | Source | Valise |
|---|---|---|---|
| Manifest icons | 128 px required, 48 and 16 px recommended, 32 px in the example; no WebP or SVG. | [icons](https://developer.chrome.com/docs/extensions/reference/manifest/icons) | 16, 32, 48 and 128 px in `clients/chrome-extension/icons/`, from `public/favicon.svg` by `node clients/chrome-extension/icons.mjs` |
| Store icon | 128x128 PNG, 96x96 artwork with 16 px transparent padding per side. | [images](https://developer.chrome.com/docs/webstore/images) | `icons/icon-128.png`, drawn that way |
| Screenshots | 1 to 5, exactly 1280x800 or 640x400, square corners, full bleed. | [images](https://developer.chrome.com/docs/webstore/images) | `npm run shots:extension`, with `npm run dev` running, writes eleven 1280x800 PNGs to `store/` in its output folder: the fixture article with the popup drawn over it, unsaved, Note open, saved, to-do form and to-do added, light and dark, and the archive viewer. They show fixture content only |
| Small promo tile | 440x280 PNG or JPEG. Optional, but items without one are shown after items with one. | [images](https://developer.chrome.com/docs/webstore/images) | None |
| Marquee | 1400x560, optional, needed to be featured. | [images](https://developer.chrome.com/docs/webstore/images) | None |
| `name`, `description` | At most 75 and 132 characters. | [prepare](https://developer.chrome.com/docs/webstore/prepare) (2023-10-16) | 14 and 130 |
| Detailed description | Required; no documented length limit (unconfirmed); no keyword spam. | [listing-requirements](https://developer.chrome.com/docs/webstore/program-policies/listing-requirements) (2024-07-10) | Draft below |
| Category, language | Required. | [cws-dashboard-listing](https://developer.chrome.com/docs/webstore/cws-dashboard-listing) | Productivity, English |
| Homepage, support URL | Optional. | same | `https://getvalise.dev`; https://getvalise.dev/support/ |

A blank description, a missing icon or no screenshots is a rejection
([listing-requirements](https://developer.chrome.com/docs/webstore/program-policies/listing-requirements)).

Detailed description draft:

> Valise capture saves the page you are reading to your own Valise
> (app.valise.run or a Valise you host).
>
> - Save article keeps the readable text of the page with its title, author
>   and date, tagged and filed under a project.
> - Archive full page keeps an inert copy of the page with its stylesheet,
>   images and fonts, so it still reads the same when the site changes.
> - Save highlight keeps the text you selected, with a note.
> - To-do adds a task that links back to the page.
>
> Before it sends anything, the extension shows what it sends and asks you
> to agree. It reads a page only when you open it on that tab: it sends the
> page's address and title to show whether you saved it, and the page itself
> only when you choose a save. Everything goes to your own Valise and
> nowhere else. It signs in through Valise with OAuth; tokens stay in this
> browser profile and are never synced. Disconnect in Settings or revoke the
> connection in Valise → Connections.

## Review

- Most reviews finish "within a few days, but it can take up to a few
  weeks"; contact support after three weeks. New developers, new extensions,
  dangerous permissions, broad host permissions, large or hard-to-review code
  get a closer look
  ([review-process](https://developer.chrome.com/docs/webstore/review-process)).
  The bundled `extract.js` (Defuddle and Readability, minified, about 800 KB)
  is large code; it keeps its legal comments.
- Valise capture does nothing before sign-in, so the reviewer needs a test
  account: give a password sign-in to a Valise account with sample captures in
  the Test instructions tab
  ([cws-dashboard-test-instructions](https://developer.chrome.com/docs/webstore/cws-dashboard-test-instructions),
  2025-05-16).
- Visibility is Public, Unlisted or Private; every visibility goes through the
  same review
  ([cws-dashboard-distribution](https://developer.chrome.com/docs/webstore/cws-dashboard-distribution)).
  Unlisted is a reasonable first release.
- Deferred publishing: untick automatic publishing and publish within 30 days
  of approval. Percentage rollout exists only above 10,000 seven-day active
  users ([update](https://developer.chrome.com/docs/webstore/update)).
- Verified CRX uploads, opt-in on the Package tab, make every later upload a
  CRX signed with a key the publisher holds; losing it costs a support case of
  up to a week (same page). Not needed at first.

## Package and extension ID

- Upload a ZIP with `manifest.json` at its root and no comments in the
  manifest ([prepare](https://developer.chrome.com/docs/webstore/prepare)).
  `npm run package:extension` builds one into a temporary directory and writes
  `release/valise-capture-<version>.zip` with its SHA-256. It refuses a
  manifest with a `key`, a missing icon, a description over 132 characters or
  a version Chrome cannot parse. The zip is reproducible (`scripts/zip.mjs`),
  so the SHA-256 names what was uploaded.
- Every upload needs a higher `version` than the last: one to four
  dot-separated integers, 0 to 65535, no leading zeros
  ([version](https://developer.chrome.com/docs/extensions/reference/manifest/version);
  [update](https://developer.chrome.com/docs/webstore/update)). Manifest
  fields cannot be edited in the dashboard.
- The first upload assigns the item ID. To give a development build the same
  ID, copy the public key from the Package tab into a `key` field
  ([key](https://developer.chrome.com/docs/extensions/reference/manifest/key)).
  Whether an uploaded ZIP may carry `key` is not stated on any page; the
  upload should not carry one.
- OAuth needs no change for the store ID. The callback is
  `https://<extension-id>.chromiumapp.org/`
  ([identity](https://developer.chrome.com/docs/extensions/reference/api/identity),
  2026-10-29), each Connect registers a fresh client with that callback, and
  the server admits any 32-letter `a`-`p` ID as a client's sole redirect URI
  (`app/auth/chrome-extension.ts`, `validateMcpClientRegistration` in
  `workers/oauth.ts`). The consent page names the ID, and
  `chrome-capture.md` tells the user to check it against
  `chrome://extensions`; once the store ID exists, the docs can name it.
- The Chrome Web Store API V2 publishes from CI once the item exists; it
  cannot create the item, and V1 lost support on 2026-10-15
  ([api](https://developer.chrome.com/docs/webstore/api), 2025-10-13;
  [using-api](https://developer.chrome.com/docs/webstore/using-api),
  2026-11-11; [service-accounts](https://developer.chrome.com/docs/webstore/service-accounts)).

## Owner only

1. Register the developer account: $5, 2-Step Verification, verified contact
   email, publisher name, trader or non-trader declaration.
2. Verify `getvalise.dev` in Search Console for the official URL (optional).
3. Approve and merge the privacy page, filling its `[OWNER: …]` placeholders
   (`todo:tdo_0f44f7bd-4bb3-4760-a311-2722eb39145e`), then enter
   https://getvalise.dev/privacy/ as the privacy policy URL.
4. Create a reviewer account on app.valise.run with a password sign-in and
   sample captures.
5. Create the item, upload the ZIP from `npm run package:extension`, fill the listing, privacy practices and
   test instructions from this file, choose visibility, submit, and answer the
   reviewers. Tell the reviewer in Test instructions that the popup shows the
   disclosure first and Agree and connect accepts it.
