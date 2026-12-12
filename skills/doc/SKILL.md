---
name: doc
description: Write or update a Valise doc, a markdown document a later session resumes this work from, with the current state, decisions, open questions as comment threads, the next step and links. Use when the user asks for a doc, a handoff, a plan to review, or to save where the work stands so another session can pick it up; or to update a doc they name.
---

A doc is read by two people. The owner reads it in the console, often on a
phone, and answers its open questions in comment threads. A later session
fetches it and carries on from it without this conversation. Write so both
can act on the doc alone.

A doc is the working state of one piece of work. A lasting fact that is
true beyond this work is a memory (`save_memory`), and a step someone can
claim is a to-do (`create_todo`). Link those from the doc rather than
copying them in.

## Write a doc

1. Write the body in this shape. Each section is a `##` heading, in this
   order, and none is left out; write "None." under one that is empty.

   - `## Current state`. What exists now and works, what does not, and what
     is half done, as plain fact. Name files, branches, ids and numbers
     exactly as a tool or the user gave them. Not the story of how the
     session got here.
   - `## Decisions`. Each decision in one or two sentences, with what it
     rejected and why. A later session must not reopen a settled question.
   - `## Open questions`. One paragraph per question, its first sentence
     the question itself. Say what each one blocks and the default you
     would take if nobody answers.
   - `## Next step`. The first thing the next session does, concrete enough
     to start without asking. A command only if the user or a tool gave it;
     never invent one.
   - `## Links`. Files, pull requests, URLs, to-dos and memories. Write a
     to-do as its id, `todo:tdo_…`, and a memory as its id,
     `memory:mem_…`, so the console renders each as a card.

   The title names the work, not the session: "Cache plan for the brief",
   not "Session notes".

2. Save it with `save_doc`: `title`, `body`, `project` when the work has
   one, and `refs` for the repository (`repo`, as `owner/name`), the branch
   (`branch`), and each to-do the work touched (`todo`). Keep the `id` and
   `revision` it returns.

3. Open a thread for each open question that needs the owner: `comment_doc`
   with the doc's `id`, `quote` set to the question's first sentence,
   `revision` set to the revision `save_doc` returned, and `body` saying
   what you need from them. Copy the quote as the doc reads, not as its
   markdown: no `**`, backticks or link syntax, and from one paragraph.
   A question for the next agent rather than the owner stays in the text
   without a thread.

4. End your reply with these two lines, after any other call you make:
   the doc's console page from the `url` that `save_doc` returned, and the
   resume prompt with the doc's id:

   ```
   Doc: <url>
   Resume from doc:doc_…. Fetch it, answer each open thread waiting on an agent with comment_doc, then continue from its Next step. Save what changes with save_doc, passing the revision you fetched.
   ```

   The prompt is the same in every client, so do not reword it. When this
   session's transcript reaches Valise, naming the doc's id here is what
   lists the session on the doc, so the doc needs no `transcript` ref.

## Update a doc

When the user names a doc, or gives you the resume prompt:

1. `fetch` the doc. Note its `revision`, its open threads and which of them
   wait on an agent.
2. Answer each thread waiting on an agent: `comment_doc` with the doc's
   `id`, `thread` set to the thread's id, and `body`. When the answer
   settles it, pass `resolve: true` as well. If the answer changes the
   text, change the text too.
3. Change the body with `save_doc`: `id`, `expected_revision` set to the
   revision you fetched, and `patch`, a list of `{ old_text, new_text }`
   edits, or `body` for a rewrite. Add a `note` saying what changed. A
   refusal for a stale revision means someone saved since you fetched:
   fetch again, read what changed, and redo the edit on the new text.
   Never resend your old body over theirs.
4. A new question for the owner gets a thread as in step 3 above, with the
   revision your save returned.
5. End with the same two lines.

Do not put secrets, tokens or private credentials in a doc. Anyone who can
read the owner's Valise can read it, and so can every session they resume.
