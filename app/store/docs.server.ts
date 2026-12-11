import {
  commentDoc,
  countResolvedThreads,
  createDoc,
  type DocAuthor,
  type DocChange,
  type DocCommentInput,
  type DocDraft,
  type DocListQuery,
  docRevisions,
  docSearchFacts,
  docTranscripts,
  listDocs,
  openThreads,
  readDoc,
  resolvedThreads,
  revisionBody,
  updateDoc,
  waitingDocs,
} from "~/concepts/docs";
import type { Provenance } from "~/concepts/memories";

/**
 * Docs bound to one tenant. Ids are bare (`doc_…`). Every write names its
 * author: `agent` from MCP, `owner` from the console. ADR-0029.
 */
export function docStore(
  data: { DB: D1Database },
  userId: string,
  provenance: Provenance,
) {
  const db = data.DB;
  return Object.freeze({
    get: (docId: string) => readDoc(db, userId, docId),
    create: (draft: DocDraft, author: DocAuthor) =>
      createDoc(db, draft, author, provenance),
    update: (docId: string, change: DocChange, author: DocAuthor) =>
      updateDoc(db, docId, change, author, provenance),
    comment: (docId: string, input: DocCommentInput, author: DocAuthor) =>
      commentDoc(db, docId, input, author, provenance),
    openThreads: (
      docId: string,
      body: string,
      options?: { all?: boolean; upTo?: number },
    ) => openThreads(db, userId, docId, body, options),
    resolvedThreads: (
      docId: string,
      body: string,
      offset: number,
      upTo?: number,
    ) => resolvedThreads(db, userId, docId, body, offset, upTo),
    resolvedCount: (docId: string, upTo?: number) =>
      countResolvedThreads(db, userId, docId, upTo),
    revisionBody: (docId: string, revision: number) =>
      revisionBody(db, userId, docId, revision),
    transcripts: (docId: string) => docTranscripts(db, userId, docId),
    searchFacts: (docIds: string[]) => docSearchFacts(db, userId, docIds),
    waiting: () => waitingDocs(db, userId),
    list: (query: DocListQuery) => listDocs(db, userId, query),
    revisions: (docId: string) => docRevisions(db, userId, docId),
  });
}
