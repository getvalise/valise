import type { McpServer } from "@modelcontextprotocol/server";
import { DocRefused, type DocThread, docIdOf, docRef } from "~/concepts/docs";
import { toolHints } from "~/mcp/annotations";
import {
  commentDocInput,
  commentDocOutput,
  saveDocInput,
  saveDocOutput,
} from "~/mcp/contracts";
import { textResult, toolError } from "~/mcp/results";
import type { TenantStore } from "~/store/tenant.server";

/**
 * `save_doc` and `comment_doc`, ADR-0029. Changing a doc's text and
 * discussing it are two intents, so they are two tools; reading one is
 * `fetch`, finding one is `search`.
 */
export function registerDocTools(
  server: McpServer,
  store: TenantStore,
  origin?: string | null,
) {
  server.registerTool(
    "save_doc",
    {
      title: "Save a Valise doc",
      annotations: toolHints("save_doc"),
      description:
        "Write a doc: a markdown document a later session resumes work from, with the current state, decisions, open questions, the next step and links. Without id it creates one from title and body; read the doc skill before writing one, for the sections a later session expects and to open the owner's questions as threads. With id, a new body, whole or as patch span edits, needs expected_revision, the revision you last fetched; a stale one is refused with the current number, never overwritten. title, project, tags and refs change without a revision. archived: true archives the doc and false restores it. To raise or answer a point instead of changing the text, use comment_doc.",
      inputSchema: saveDocInput,
      outputSchema: saveDocOutput,
    },
    async (input) => {
      try {
        const docId = input.id === undefined ? null : docIdOf(input.id);
        if (docId === null && input.id !== undefined)
          return toolError(`${input.id}: not a doc id.`);
        const saved =
          docId === null
            ? await create(store, input)
            : await store.docs.update(
                docId,
                {
                  expectedRevision: input.expected_revision,
                  body: input.body,
                  patch: input.patch,
                  note: input.note,
                  title: input.title,
                  project: input.project,
                  tags: input.tags,
                  refs: input.refs,
                  archived: input.archived,
                },
                "agent",
              );
        if ("error" in saved) return toolError(saved.error);
        const open = await store.docs.openThreads(
          saved.doc.docId,
          saved.doc.body,
        );
        return textResult({
          id: docRef(saved.doc.docId),
          created: saved.created,
          revision: saved.doc.revision,
          open_threads: open.length,
          ...(origin ? { url: `${origin}/docs/${saved.doc.docId}` } : {}),
          ...(saved.doc.archivedAt === null ? {} : { archived: true }),
          ...(saved.detached.length
            ? {
                detached: saved.detached.map(({ threadId, quote }) => ({
                  thread: threadId,
                  quote,
                })),
              }
            : {}),
        });
      } catch (error) {
        if (error instanceof DocRefused) return toolError(error.message);
        throw error;
      }
    },
  );

  server.registerTool(
    "comment_doc",
    {
      title: "Comment on a Valise doc",
      annotations: toolHints("comment_doc"),
      description:
        "Discuss a point in a doc without changing its text. With quote, opens a thread on that passage, copied as the doc reads rather than its markdown, from one paragraph, with revision, the one you read it from. With thread, replies to that thread; with neither, comments on the whole doc. resolve: true or false with thread resolves or reopens it, and body is then optional. Answer a doc's open threads waiting on an agent this way. To change the text, use save_doc.",
      inputSchema: commentDocInput,
      outputSchema: commentDocOutput,
    },
    async (input) => {
      const docId = docIdOf(input.id);
      if (docId === null) return toolError(`${input.id}: not a doc id.`);
      try {
        const done = await store.docs.comment(
          docId,
          {
            quote: input.quote,
            prefix: input.prefix,
            suffix: input.suffix,
            revision: input.revision,
            thread: input.thread,
            body: input.body,
            resolve: input.resolve,
          },
          "agent",
        );
        return textResult({
          id: done.threadId,
          comment_id: done.commentId,
          state: done.state,
          waiting_on: done.waitingOn,
          anchored: done.anchored,
        });
      } catch (error) {
        if (error instanceof DocRefused) return toolError(error.message);
        throw error;
      }
    },
  );
}

async function create(
  store: TenantStore,
  input: {
    title?: string;
    body?: string;
    patch?: unknown;
    expected_revision?: number;
    archived?: boolean;
    project?: string | null;
    tags?: string[];
    refs?: { kind: string; value: string }[];
    note?: string;
  },
) {
  if (input.title === undefined || input.body === undefined)
    return {
      error: "A new doc needs a title and a body. To change one, pass its id.",
    };
  if (input.patch !== undefined || input.expected_revision !== undefined)
    return {
      error: "patch and expected_revision change an existing doc; pass its id.",
    };
  if (input.archived !== undefined)
    return { error: "archived applies to an existing doc; pass its id." };
  return store.docs.create(
    {
      title: input.title,
      body: input.body,
      project: input.project,
      tags: input.tags,
      refs: input.refs,
      note: input.note,
    },
    "agent",
  );
}

const DOC_REVISION = /^(doc_[0-9a-f-]{36})(?:#r-(\d+))?$/;

function threadOut(thread: DocThread) {
  return {
    id: thread.threadId,
    quote: thread.quote,
    prefix: thread.prefix,
    suffix: thread.suffix,
    anchored: thread.anchored,
    revision: thread.revision,
    state: thread.state,
    waiting_on: thread.waitingOn,
    ...(thread.resolvedBy === null ? {} : { resolved_by: thread.resolvedBy }),
    comments: thread.comments.map((comment) => ({
      author: comment.author,
      by: comment.by,
      at: comment.at,
      body: comment.body,
    })),
    ...(thread.olderComments ? { older_comments: thread.olderComments } : {}),
  };
}

/**
 * A doc as `fetch` returns it: the body's markdown as text, its open
 * threads in reading order with their newest comments, and with `full`
 * every comment and the resolved threads a page at a time. `doc_…#r-3`
 * reads revision 3's body with the open threads taken from revisions up to
 * 3, anchored against it. ADR-0029.
 */
export async function fetchDoc(
  docs: TenantStore["docs"],
  conceptId: string,
  page: { full: boolean; cursor?: string },
) {
  const match = DOC_REVISION.exec(conceptId);
  if (match === null) return null;
  const [, docId, wanted] = match;
  const doc = await docs.get(docId);
  if (doc === null) return null;
  const revision = wanted === undefined ? doc.revision : Number(wanted);
  const body =
    revision === doc.revision
      ? doc.body
      : await docs.revisionBody(docId, revision);
  if (body === null)
    return {
      error: `${docRef(docId)} has revisions 1 to ${doc.revision}; there is no revision ${revision}.`,
    };
  let offset = 0;
  if (page.cursor !== undefined) {
    if (!page.full || !/^\d+$/.test(page.cursor))
      return {
        error: `cursor ${page.cursor} is not a next_cursor this doc's fetch with full: true gave.`,
      };
    offset = Number(page.cursor);
  }
  const upTo = revision === doc.revision ? undefined : revision;
  const [open, resolvedCount, transcripts, resolved] = await Promise.all([
    docs.openThreads(docId, body, { all: page.full, upTo }),
    docs.resolvedCount(docId, upTo),
    docs.transcripts(docId),
    page.full ? docs.resolvedThreads(docId, body, offset, upTo) : null,
  ]);
  const id =
    revision === doc.revision
      ? docRef(docId)
      : `${docRef(docId)}#r-${revision}`;
  return {
    id,
    title: doc.title,
    text: body,
    metadata: {
      revision,
      revisions: doc.revision,
      project: doc.project,
      ...(doc.tags.length ? { tags: doc.tags } : {}),
      ...(doc.refs.length ? { refs: doc.refs } : {}),
      created_at: doc.createdAt,
      updated_at: doc.updatedAt,
      ...(doc.archivedAt === null ? {} : { archived_at: doc.archivedAt }),
      resolved_threads: resolvedCount,
      threads: open.map(threadOut),
      ...(resolved
        ? {
            resolved: resolved.threads.map(threadOut),
            next_cursor: resolved.next === null ? null : String(resolved.next),
          }
        : {}),
      ...(transcripts.length
        ? {
            transcripts: transcripts.map((t) => ({
              id: t.id,
              title: t.title,
              client: t.client,
              last_at: t.lastAt,
            })),
          }
        : {}),
    },
  };
}
