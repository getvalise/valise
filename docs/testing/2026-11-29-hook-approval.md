# Runnable hooks: the approval page and passkeys

Contract: ADR-0023, amendment of 2026-11-29, "the approval page's interaction
contract". To-do: `todo:tdo_a98f12e2-b3a7-4398-83ea-6cb69f8f68e0`.

## Default view and primary action

`/hooks` lists runnable entries above the text entries, one row each with its
event and a state line. The whole row opens `/hooks?runnable=<name>`, the URL
`propose_hook` returns. The review shows, in order:

- the flags
- what it runs, with struck-through earlier values
- a per-file diff against the last approved version
- every file in full, with numbered and flagged lines
- the decision

"Approve with passkey" asks for a passkey assertion over
SHA-256(nonce ‖ version hash), and the server verifies it before it appends
the approval with the credential id. Reject and Revoke are plain forms under
the session alone. Passkeys are added and removed in the Passkeys card on
Account.

P1, P3, P11, P12 and P13 govern these interactions. P11's floor holds for
Reject and Revoke. Approval cannot work without scripting, and the page says
so instead of showing a button that cannot work.

## Browser walkthrough

`test/ui/hook-approval.spec.ts` drives the real console routes against the
worker's local store, with a Chrome DevTools Protocol virtual authenticator
standing in for a platform passkey. The fixture is a 10-line handoff script
proposed over MCP. A second version adds `curl … | sh` and halves the
timeout. At 1280 and 390 px the walkthrough:

- opens the entry from the list
- adds the first passkey inside a fresh sign-in
- approves version 1
- reviews version 2's flag, diff and field change, and approves it
- revokes version 2, which puts version 1 back as the page said it would

It checks that the page never scrolls sideways at either width. Further
cases:

- A passkey that cannot verify the person approves nothing and says so.
- A first passkey outside a fresh sign-in is refused.
- An unknown name is answered as such.
- With scripting off at 390 px, the page explains why it cannot approve, and
  Reject works.

| View | Desktop | Mobile |
|---|---|---|
| Populated default (`/hooks`) | [1280px](evidence/hook-approval/default-1280.png) | [390px](evidence/hook-approval/default-390.png) |
| Review of a first version | [1280px](evidence/hook-approval/review-new-1280.png) | [390px](evidence/hook-approval/review-new-390.png) |
| Review of a change, with a flag and diff | [1280px](evidence/hook-approval/review-change-1280.png) | [390px](evidence/hook-approval/review-change-390.png) |
| After revoking the running version | [1280px](evidence/hook-approval/after-revoke-1280.png) | [390px](evidence/hook-approval/after-revoke-390.png) |
| Passkeys on Account | [1280px](evidence/hook-approval/account-passkeys-1280.png) | [390px](evidence/hook-approval/account-passkeys-390.png) |
| Review without scripting | — | [390px](evidence/hook-approval/noscript-review-390.png) |

The first 390 px run failed the sideways-scroll check. A file's unwrapped
line widened the review's flex column. The fix lets the file block scroll
inside itself (`min-width: 0` on the review's blocks). The retained views
were inspected for reading order, the flag's link to its line, and a
decision reachable after the content.

What this does not show: that a person was present, because a virtual
authenticator satisfies `uv`. It also does not exercise a platform
authenticator (Touch ID, a phone). The owner's first real approval in
production is that check.

## Data integrity

`test/mcp/webauthn.worker.test.ts` runs in workerd with a software
authenticator, in ES256 and RS256. It covers the checks on:

- the ceremony type, challenge, origin and RP ID hash
- user presence and user verification
- the credential id
- the signature over the authenticator data and client data hash
- a counter that must rise
- DER signature decoding

`test/mcp/hook-approval.worker.test.ts` drives the ceremonies themselves:

- The first passkey is refused outside a fresh sign-in.
- A later passkey must be vouched for by an existing one, never a
  stranger's.
- A challenge is spent once, and is refused after 5 minutes.
- An approval records the credential and makes the version run.
- An assertion for another version's challenge, an unverified or
  other-origin assertion, a version superseded by a newer proposal, and a
  file whose bytes no longer match its hash are each refused.
- A suspended version can be approved again.
- Reject applies only to what waits, and Revoke only to what runs.
- Revoking what runs puts the earlier approved version back.

Migration `0079_passkeys` adds two tables and their indexes, and is
additive. Both tables are in `OMITTED` in `scripts/recovery-policy.mjs`,
like sessions and bearer tokens: after a restore the owner signs in and adds
a passkey again. The nightly trim deletes expired challenges.

## Retrieval

The review reads one entry. That is one `listRunnables` batch, its last ten
versions, its approved versions, and the files of at most two versions
through `readHookFileText`, which checks each file's SHA-256. The startup
brief leads with the entries awaiting approval and any passkey added in the
last 7 days, ahead of the length cut, as the same worker test checks.

## Production observation

Recorded on the pull request after the merge deploys. Agents read
production and do not approve there.
