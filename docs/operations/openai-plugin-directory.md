# OpenAI plugin directory

What OpenAI requires to list Valise in its plugin directory, which ChatGPT and
Codex share, what Valise already meets, and what only the owner can do.
Requirements were read from developers.openai.com, learn.chatgpt.com and
help.openai.com on 2026-11-29. None of those pages carries a date; the usage
policies say they took effect 2026-11-20. Fees, review time, the full category
list and regional availability are on no page read and are unconfirmed.

The work is to-do `todo:tdo_d3ba0e04-81c2-4fa0-80a3-28fb1dce3e4c`. Anthropic's
directory is `docs/operations/claude-plugin-directory.md`. Where Valise's
hooks run in OpenAI's clients is memory
`memory:mem_beb720e2-032b-4ba7-b2d5-8e01a9b52a83`.

## One directory

"ChatGPT and Codex use the same public plugin catalog"
([learn.chatgpt.com/docs/plugins](https://learn.chatgpt.com/docs/plugins.md));
"Public plugins are published once to the universal plugin directory shared by
ChatGPT and Codex"
([codex/plugins/build](https://developers.openai.com/codex/plugins/build)).
There is no separate Codex directory. A repository or personal
`.agents/plugins/marketplace.json`, or a workspace marketplace synced from
GitHub, installs a plugin without the directory, and workspace publishing does
not reach the public one.

## Submission

On platform.openai.com, Plugins, choose "Upload new or existing plugin" and
upload a ZIP. A remote server takes the "With MCP" path: connect the server,
pass domain verification, authenticate, wait for the automated tool scan, then
"Submit for review" and complete the policy attestations
([apps-sdk/deploy/submission](https://developers.openai.com/apps-sdk/deploy/submission)).

| Requirement | Source | Valise |
|---|---|---|
| "All plugin submissions must come from verified individuals or organizations." Submitters are organization owners or members with Apps Management Write; individual or business verification in organization settings. | [plugin-guidelines](https://developers.openai.com/plugins/plugin-guidelines); submission | Owner |
| Review details, given in the dashboard, not the ZIP: "a login and password for a fully featured demo account that includes sample data", usable without MFA, email or SMS codes, magic links or a private network; five positive and three negative test cases (scenario, prompt, expected tools, expected result); a reachable walkthrough video URL; release notes. | plugin-guidelines; submission | Owner. app.valise.run has password sign-in |
| Domain verification: the exact token from the portal as plain text at `https://<host>/.well-known/openai-apps-challenge`, "not JSON or a list of tokens". | submission | `workers/app.ts` serves the dashboard var `OPENAI_APPS_CHALLENGE` there as `text/plain`, and 404 while it is unset. It is not in `wrangler.jsonc`, so a deploy keeps it (`keep_vars`) |
| One review at a time per plugin; feedback by email; after approval the owner chooses when to publish. A change to metadata, assets or skills is a new ZIP and a new review. Tool changes on the server need no ZIP: OpenAI rescans daily, or on request. Changing the server URL needs support. One MCP server per plugin, and it must be in the first ZIP. | submission | — |

## The ZIP

The Codex layout, `.codex-plugin/plugin.json`, "remain[s] supported as a
compatibility fallback" beside the newer root `plugin.json`
([plugins/build/plugins](https://developers.openai.com/plugins/build/plugins.md)).

| Requirement | Source | Valise |
|---|---|---|
| `name` (kebab-case, at most 64), `version`, `description`, `author.name`. | submission | Yes |
| `interface`: `displayName` and `shortDescription` (at most 30 each), `category`, `capabilities` (`[]` if none), `composerIcon`, `logo`. Optional `longDescription` (4,000), `developerName` (80), `defaultPrompt`, `brandColor`. | Yes, in `clients/valise/.codex-plugin/plugin.json` |
| `websiteURL`, `supportURL`, `privacyPolicyURL`, `termsOfServiceURL`, all HTTPS, "required for MCP review". | Set to https://getvalise.dev, https://app.valise.run/support, https://app.valise.run/privacy and https://app.valise.run/terms (`docs/operations/legal-pages.md`) |
| Icons: PNG, JPEG, WebP or SVG, square, at least 48 px, raster at most 4,096 px, at most 5 MiB, paths starting `./`, conventionally in `./assets/`. | `./assets/icon.png`, 512 px PNG, used for both |
| The MCP file is `.mcp.json` at the plugin root. | submission ("save this as `.mcp.json`"); error `mcp_servers_missing` | Valise's is `.codex.mcp.json`, because `.mcp.json` is Claude Code's; the package writes `.mcp.json` from it |
| "public submission rejects nonempty server headers". | submission | `.codex.mcp.json` sends `X-Valise-Plugin`; the package drops it |
| "Plugin ZIP packages containing app references (`apps` / `.app.json`) or lifecycle hooks cannot currently be submitted." | submission | The package leaves out `hooks/` and `scripts/` |
| No local (stdio) server unless the organization is approved; no `clientSecret`; no secrets anywhere in the ZIP. | [submission-errors](https://developers.openai.com/plugins/deploy/submission-errors) | Remote only, no secrets |

So the directory ZIP is not `clients/valise` as it stands: it carries no hooks
and no headers and names its server in `.mcp.json`.
`npm run package:openai-plugin` builds it from `clients/valise`: the Codex
manifest with `mcpServers` set to `./.mcp.json`, that file without headers, the
README, the LICENSE and the icon. It refuses a manifest the checks above would
refuse, writes `release/valise-openai-plugin-<version>.zip`, and prints its
SHA-256; the zip is reproducible (`scripts/zip.mjs`). The 0.12.1 package was 5
files, 19,421 bytes, on 2026-11-29.

## MCP server

| Requirement | Source | Valise |
|---|---|---|
| Protected-resource metadata, authorization-server metadata, authorization code with PKCE (`code_challenge_methods_supported` "must include `S256`"), a 401 with `WWW-Authenticate`. | [apps-sdk/build/auth](https://developers.openai.com/apps-sdk/build/auth) | Yes |
| Redirect `https://chatgpt.com/connector_platform_oauth_redirect` when the server returns `iss` in every authorization response (RFC 9207), otherwise `https://chatgpt.com/connector/oauth/{callback_id}`. | same | Metadata advertises `authorization_response_iss_parameter_supported: true` |
| CIMD preferred (client IDs `https://chatgpt.com/oauth/client.json` and `…/{callback_id}/client.json`, auth `none` or `private_key_jwt`); DCR "still supported when a `registration_endpoint` is present". | same | Both advertised; production `mcp_calls` already shows the CIMD client |
| ChatGPT sends `resource=`; tokens should carry it as audience and the server should reject a wrong one. | same | One resource, `https://app.valise.run/mcp` |
| "Set `readOnlyHint`, `destructiveHint`, and `openWorldHint` to the appropriate explicit boolean values" in each tool's `annotations`. `destructiveHint: false` only "for additive writes without destructive or irreversible effects"; `openWorldHint: true` for public or open-ended entities. A missing one blocks submission (`annotations_required`). | plugin-guidelines; submission-errors | Yes, ADR-0003 amendment of 2026-11-29: `openWorldHint` is true for `save_source`, `upload_asset` and `update_asset` (it publishes pages), `destructiveHint` true for six tools that replace or remove |
| `openai/fileParams` on a tool that takes files; other `openai/*` keys and CSP apply only to UI widgets. | [apps-sdk/reference](https://developers.openai.com/apps-sdk/reference) | `upload_asset` declares it (ADR-0003, 2026-11-25); no widgets |
| Gather only the data the request needs; "Do not request or reconstruct full conversation histories or collect broad context 'just in case'"; responses hold only data relevant to the request. Plugins "must not manipulate how the model selects or uses other plugins or their tools". | plugin-guidelines | Risk, see below |

## Policy

- Prohibited: anything the [usage policies](https://openai.com/policies/usage-policies/)
  ban, adult content, gambling, weapons, selling digital goods, advertising,
  "trial or demo plugins", plugins whose sign-up or 2FA reviewers cannot pass,
  and "unofficial connectors to third-party services" (plugin-guidelines).
- The privacy policy states "the categories of personal data collected, the
  purposes of use, the categories of recipients, data retention timelines"
  (plugin-guidelines). https://app.valise.run/privacy has each: a table of
  data with why and how long it is kept, and a table of recipients.
- Suitable for users 13 to 17, not aimed at children under 13
  (plugin-guidelines).
- Availability "depends on the app, your ChatGPT plan, region, workspace,
  role, model, and ChatGPT interface"
  ([help: connected apps](https://help.openai.com/en/articles/11487775)).

Risks, as readings of the guidelines rather than findings from a review: the
memory and transcript tools save what the user asks for and never the whole
chat, which the test cases should show; the MCP `instructions` ("search Valise
before re-deriving…") steer Valise's own tools and not another plugin's, but
no page says how a reviewer reads server instructions.

## What the listed plugin loses

| Feature | ChatGPT web, desktop, mobile | Codex, directory install | Codex, manual install |
|---|---|---|---|
| MCP tools after OAuth | Yes | Yes | Yes |
| Skills in `skills/<name>/SKILL.md` | Yes | Yes | Yes |
| Lifecycle hooks | Never: "installing a plugin on the web doesn't deploy those scripts" | No: the directory ZIP cannot carry them | Yes, after the user trusts them: "Lifecycle hooks are supported for plugins installed manually in Codex desktop" |
| `X-Valise-Plugin` header | No | No | Yes |

The directory plugin therefore cannot be told from a hand-added connector in
`mcp_calls` by header; the OAuth client (`https://chatgpt.com/oauth/client.json`
or the Codex one) still separates ChatGPT chat from Codex. The repository
marketplace keeps hooks and the header for Codex users who install by hand.
Hooks are also unsupported in cloud-orchestrated ChatGPT Work
([learn.chatgpt.com/docs/plugins](https://learn.chatgpt.com/docs/plugins.md));
plugins/build/plugins.md says the Codex runtime loads hooks for "ChatGPT Work
and Codex", which conflicts.

## Owner only

1. Verify the individual or business in the OpenAI platform organization, and
   hold Apps Management Write.
2. Approve and merge the privacy policy, terms and support pages, filling
   their `[OWNER: …]` placeholders (`todo:tdo_0f44f7bd-4bb3-4760-a311-2722eb39145e`,
   `todo:tdo_36efd809-e551-45a8-9c60-5c1d05b4f90b`).
3. Set the domain-verification token as the `OPENAI_APPS_CHALLENGE` variable
   of the `valise` Worker in the Cloudflare dashboard, then check
   `https://app.valise.run/.well-known/openai-apps-challenge`.
4. Create the demo account: password sign-in, no MFA, sample skills,
   memories, to-dos and sources.
5. Write the five positive and three negative test cases, record the
   walkthrough video, upload the ZIP from `npm run package:openai-plugin`, complete the attestations, submit, and
   publish after approval.
