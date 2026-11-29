# Runnable hooks: the standard handoff entry

Contract: ADR-0023, amendment of 2026-11-30, "the standard handoff entry".
To-do: `todo:tdo_5b17f0ff-e438-4b8a-b418-7c046feb7673`.

## Default view and primary action

With no entry named `handoff`, the Runnable hooks section on `/hooks` shows a
sentence on what the standard handoff does and one button, "Propose the
standard handoff hook". It is a form under the session alone. It stores
the console's proposal and lands on the entry's review. Approval is the
passkey flow of `docs/testing/2026-11-29-hook-approval.md`. Once an entry
named `handoff` exists, the button is gone.

## Browser walkthrough

`test/ui/standard-handoff.spec.ts` runs at 1280 and 390 px, and once with
scripting off. Each run checks:

- the offer
- the redirect to `/hooks?runnable=handoff`
- that the version waits for approval
- the command and gates as stored
- `handoff.mjs` shown in full
- no sideways scroll
- the offer gone afterwards

| View | Desktop | Mobile |
|---|---|---|
| `/hooks` with the offer | [1280px](evidence/standard-handoff/hooks-offer-1280.png) | [390px](evidence/standard-handoff/hooks-offer-390.png) |
| The proposal's review | [1280px](evidence/standard-handoff/handoff-review-1280.png) | [390px](evidence/standard-handoff/handoff-review-390.png) |

## The script

`test/clients/handoff-hook.test.ts` runs `handoff.mjs` as the runner does,
with a stand-in `claude` on PATH. It covers:

- **Locally:** the header (time, model, context size, session and resume
  command, branch and commit, last prompt), the model's note, and a report
  of the cost and "HANDOFF.md written, N lines". Nothing is left in `.git`,
  and the tree's status is unchanged.
- **The `claude -p` call:** no settings, tools or MCP servers; run outside
  the repository; with the recursion guard still set; on a digest that keeps
  text, tool calls and tool errors and drops tool output.
- **Fences and model:** a code fence is stripped, and `HANDOFF_MODEL` is
  honoured.
- **On a cloud VM:** no file, and the note under 2,000 characters as the
  result.
- **Doing nothing or failing:** a stop after a blocked stop does nothing. A
  failed `claude -p` exits 1 with its reason and reports no result.

`test/clients/hook-runner.test.ts` runs the entry through the real runner,
from a manifest:

- It syncs, runs and reports locally.
- `changed_since_last_run` skips an unchanged repository.
- On a cloud VM it reports the note.
- It is refused before it runs where git would track `HANDOFF.md`.

`test/mcp/standard-hooks.worker.test.ts` checks that the entry passes the
content rules, and that the console's proposal stores `handoff.mjs` byte for
byte as a pending version.

`test/mcp/hook-run-reports.worker.test.ts` checks that the brief shows the
newest result whole with its line breaks, and cuts the others to 400
characters.

## Not shown

A real `claude -p` run, its cost and the quality of its notes. Those are the
owner's first session after approving the entry. Whether the runner should
add an output git would track to `.git/info/exclude` on a cloud VM is the
owner's decision, and it was asked.
