# Anthropic plugin and connector directory

What Anthropic requires to list Valise in its directory for claude.ai, Cowork
and Claude Code, what Valise already meets, and what only the owner can do.
Requirements were read from Anthropic's pages on 2026-11-29. None of the
claude.com or code.claude.com docs pages carries a date; the Software Directory
Policy says "Last updated: October 27, 2026".

The work is to-do `todo:tdo_d3ba0e04-81c2-4fa0-80a3-28fb1dce3e4c`. OpenAI's
directory is `docs/operations/openai-plugin-directory.md`.

## One directory, two submissions

Plugins and remote MCP connectors go through one portal, claude.ai/directory/manage.
"One listing there reaches people on claude.ai, in Cowork, and in Claude
Code." A plugin that bundles a remote server takes "two submissions: the server
as an MCP connector, then the plugin bundle", pointed at the same URL so the
two listings can be paired
([directory/publish](https://claude.com/docs/directory/publish.md)).

Pull requests to `anthropics/claude-plugins-official` are not monitored, and
its `marketplace.json` "is being phased out for third-party plugins"
([README](https://github.com/anthropics/claude-plugins-official)). The
curated `claude-plugins-official` marketplace takes no portal submissions
([plugins/publish](https://code.claude.com/docs/en/plugins/publish.md)).

Policy: [Anthropic Software Directory Terms](https://support.claude.com/en/articles/13145338)
and [Software Directory Policy](https://support.claude.com/en/articles/13145358)
(2026-10-27).

## Connector: https://app.valise.run/mcp

Submit as **MCP connector**. The portal walks Connection, Tools (synced from
the server), Listing, Use cases, Company, Authentication, Data handling, Test
and launch, Compliance (seven acknowledgements), Review
([connectors/building/submission](https://claude.com/docs/connectors/building/submission.md)).
Free accounts cannot submit; Pro, Max, Ultra, Team or Enterprise can. The
listing belongs to the submitting organization, which gives a company name and
website.

| Requirement | Source | Valise |
|---|---|---|
| Streamable HTTP. | Policy §5F | Yes |
| OAuth 2.0 with PKCE S256, `code_challenge_methods_supported` advertised; a 401 whose `WWW-Authenticate` names `resource_metadata`; `resource` equal to the MCP URL. | [authentication](https://claude.com/docs/connectors/building/authentication.md) | Yes: `/.well-known/oauth-authorization-server` advertises S256, and the server answers 401 with resource metadata |
| Register `https://claude.ai/api/mcp/auth_callback` for the hosted apps; Claude Code uses a loopback redirect on any port. | same | Dynamic client registration admits both |
| DCR and Client ID Metadata Documents are both "Supported by default"; Claude picks CIMD when the metadata advertises `client_id_metadata_document_supported: true` and `none` among token auth methods. | same | Both advertised |
| "Every tool must include a `title` and the applicable hint: `readOnlyHint: true` for read-only tools, and `destructiveHint: true` for tools that modify or delete data." Names at most 64 characters. | [review-criteria](https://claude.com/docs/connectors/building/review-criteria.md) | Yes: every tool carries a `title` and all three hints, from `TOOL_HINTS` in `app/mcp/annotations.ts` (ADR-0003, 2026-11-29); `test/mcp/tool-annotations.worker.test.ts` fails on a gap |
| A single tool taking both safe and unsafe operations is rejected; split it. | same | Each tool is one intent (ADR-0003); none is a catch-all |
| Tool descriptions must not "direct Claude to pull behavioral instructions from external sources". | review-criteria; Policy §2.F | Risk, see below |
| Privacy policy covering collection, use and retention; a verified support contact; at least three working example prompts; a standard test account with sample data; the developer owns the domains the server reaches. | Policy §3A, §3B, §3E, §3D, §3F | Privacy: https://app.valise.run/privacy; support: https://app.valise.run/support (`docs/operations/legal-pages.md`); the rest is the owner's |
| Listing: name (100), one-liner (200), description (2,000), one to five categories, documentation URL, privacy URL, support contact, icon, a slug that is permanent once published. | submission | To write |
| Claude's requests come from `160.79.104.0/21`; the server and its `/.well-known` metadata must be reachable from it. | authentication | Cloudflare in front; nothing blocks it today |

A new connector is listed as a Community connector after an automated scan;
Anthropic may escalate it to Verified review. An organization with a paid plan
and a proven domain can request the Verified badge. Escalations go to
mcp-review@anthropic.com.

### Policy risks

These are readings of the policy, not findings from a review:

- **Memories.** Policy §1.G: software "must not query or extract data from
  Claude's memory, chat history", "must not persistently store or use
  conversation content to build user profiles", and must not "attempt to make
  any changes to Claude's behavior across sessions". Valise saves what the user
  asks it to save and serves it back. The listing and the use cases should say
  that saving is the user's request, never a background copy of the chat.
- **Server instructions and skills.** §2.F bans directing Claude to pull
  behavioral instructions from external sources. Valise serves skills and MCP
  `instructions` ("search Valise before re-deriving…"). No page names the
  `instructions` field; the description of skills as the user's own procedures
  is the answer to give a reviewer.
- **Collected context.** §1.E: no extraneous conversation data, "even for
  logging purposes". The plugin's `headersHelper` sends hostname, session name
  and working directory, and its `PostToolUseFailure` hook sends a failed
  command's error text to `search`. Both are disclosed in
  `clients/valise/README.md` under "What the connector tells Valise"; neither
  reaches a connector-only user on claude.ai.

## Plugin: clients/valise

Submit as **Plugin bundle**: the GitHub repository, the plugin path
`clients/valise`, and the branch or tag to track. The portal validates, asks
for listing details, data handling and four compliance acknowledgements with a
contact email, then reviews. The connected GitHub account needs push access,
and the repository must be public before the listing goes live. Afterwards new
commits on the tracked branch are scanned and published. Ten submissions per
organization per 24 hours
([plugins/submit](https://claude.com/docs/plugins/submit.md)). "Every version
gets automated validation and a security scan, and a person reviews a new
listing before it goes live"; review time "isn't fixed"
([directory/publish](https://claude.com/docs/directory/publish.md)).

`claude plugin validate --profile directory --strict clients/valise` runs the
subset of the portal's checks that Claude Code ships (2.1.332 on 2026-11-29).

| Requirement | Source | Valise |
|---|---|---|
| A README of at least 40 words; a LICENSE file or `license` field. Blocking. | [pre-submission-checklist](https://claude.com/docs/plugins/pre-submission-checklist.md) | Yes: 2,630 words, Apache-2.0 |
| `description`, `author`, `version`; the release checklist adds `homepage` and `repository`. Warnings. | same; [plugins-reference](https://code.claude.com/docs/en/plugins-reference) | Yes |
| `icon`: a square PNG or JPEG, 512 to 2048 px, under 2 MB, at `.claude-plugin/icon.png` or named in `plugin.json`. It becomes the listing icon only on the first save or submit; later changes do not apply. | validator `ICON_MISSING` | Yes: `clients/valise/assets/icon.png`, 512 px, rendered from `public/favicon.svg` by `node clients/chrome-extension/icons.mjs` |
| `privacyPolicyUrl`, plus `documentationUrl`, `supportUrl`, `termsOfServiceUrl` for the listing. | validator `PRIVACY_URL_MISSING`; plugins-reference | `privacyPolicyUrl` is https://app.valise.run/privacy; in the listing, `supportUrl` https://app.valise.run/support and `termsOfServiceUrl` https://app.valise.run/terms, `documentationUrl` to choose |
| Declare the hosts the plugin reaches under `network.hosts`. | Yes: `app.valise.run` |
| An MCP server `url` must be an absolute `https://` or `wss://` URL, a `${user_config.KEY}` reference, or `""`; anything else Blocks. | pre-submission-checklist | **Blocks**: `.mcp.json` uses `${VALISE_MCP_URL:-https://app.valise.run/mcp}` |
| A hook or server command that runs a non-shell file is held for a reviewer ("Policy hold"): the submission goes through and a person reads the held file before it can go live. | pre-submission-checklist | Every version will be held: both command hooks and `headersHelper` run `node …/*.mjs` |
| The security scan looks for undisclosed behavior; "describe in the README everything the plugin runs, sends, or fetches". | same | Covered by the README section above |

`claude plugin validate --profile directory --strict clients/valise` reports
nothing on 2026-11-29 (Claude Code 2.1.332). It does not read the
`.mcp.json` URL rule; the portal does.

What the listed plugin does on each surface
([plugins/platform-support](https://claude.com/docs/plugins/platform-support.md)):
hooks are ignored in Chat and load in Cowork and Claude Code; a remote server
with a fixed URL appears on the plugin's Connectors tab in Chat for the user to
connect, and loads in Cowork and Claude Code. Whether `headersHelper` runs
outside Claude Code is not stated. Claude Code loads a directory plugin as
`valise@synced`.

### The `.mcp.json` URL

`VALISE_MCP_URL` points the plugin at a dev server or a self-hosted Valise
(`clients/valise/README.md`, Config). The directory accepts only a literal
URL or a `${user_config.KEY}` reference. A literal `https://app.valise.run/mcp`
loses the override for anyone installing from the directory; a `user_config`
key would ask every user for an endpoint at install. The self-hosted
marketplace (`/plugin marketplace add getvalise/valise`) can keep the
override either way. This is an owner decision before the plugin bundle is
submitted; the connector submission does not depend on it.

## Without a listing

Claude Code installs from the repository today:
`/plugin marketplace add getvalise/valise`, then `/plugin install
valise@valise`. claude.ai and Cowork users can add up to 25 GitHub
marketplaces, and anyone can add `https://app.valise.run/mcp` as a custom
connector ([plugins/publish](https://code.claude.com/docs/en/plugins/publish.md);
platform-support). `.claude-plugin/marketplace.json` passes
`claude plugin validate --strict`.

## Owner only

1. Use an organization on a paid Claude plan for the portal, and connect a
   GitHub account with push access to `getvalise/valise`.
2. Approve and merge the privacy, terms and support pages, filling their
   `[OWNER: …]` placeholders, including the contact email
   (`todo:tdo_0f44f7bd-4bb3-4760-a311-2722eb39145e`).
3. Create a reviewer account with sample data, and write three or more example
   prompts.
4. Submit the connector: listing text, categories, icon, company, data
   handling, the seven acknowledgements.
5. Decide the `.mcp.json` URL, then submit the plugin bundle and pair the two
   listings.
6. Optionally prove the domain and request the Verified badge. Answer
   reviewers.
