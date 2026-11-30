import type { Provenance } from "~/concepts/memories";
import {
  changeSubjectMember,
  createSubject,
  createSubjectSummary,
  editSubject,
  findSubjectByName,
  getSubject,
  listMemorySubjects,
  listSubjectChoices,
  listSubjectMembers,
  listSubjectSuggestions,
  listSubjects,
  matchSubjects,
  setSubjectDeleted,
  setSubjectSummary,
  subjectsOfMemories,
  suggestSubjectsForMemory,
} from "~/concepts/memory-subjects";

/** The arguments a concept takes after its database and owner. */
type After2<F> = F extends (
  first: never,
  second: never,
  ...rest: infer R
) => unknown
  ? R
  : never;

/**
 * Memory subjects bound to one tenant. Until 2026-11-30 this sat beside the
 * nightly memory review's store, which ADR-0025 retired.
 */
export function subjectStore(
  data: { DB: D1Database; VALISE_VECTOR_NAMESPACE?: string },
  userId: string,
  provenance: Provenance,
) {
  const db = data.DB;
  return Object.freeze({
    list: (page?: number, name?: string) =>
      listSubjects(db, userId, page, name),
    choices: () => listSubjectChoices(db, userId),
    /** Live subjects a search query names (ADR-0003, 2026-11-05). */
    matching: (query: string) => matchSubjects(db, userId, query),
    /** Tag matches and unconfirmed members, for a person or agent to confirm or dismiss. */
    suggestions: (id: string) => listSubjectSuggestions(db, userId, id),
    /** Live subjects these memory hits belong to (ADR-0012, 2026-11-30). */
    ofHits: (memoryIds: readonly string[]) =>
      subjectsOfMemories(db, userId, memoryIds),
    /** Subjects a just-saved memory may support (ADR-0012, 2026-11-30). */
    forNewMemory: (memory: Parameters<typeof suggestSubjectsForMemory>[2]) =>
      suggestSubjectsForMemory(db, userId, memory),
    get: (id: string, options?: { includeDeleted?: boolean }) =>
      getSubject(db, userId, id, options),
    findByName: (name: string) => findSubjectByName(db, userId, name),
    /** The live subjects a memory is a confirmed member of. */
    ofMemory: (memoryId: string) => listMemorySubjects(db, userId, memoryId),
    setDeleted: (id: string, deleted: boolean) =>
      setSubjectDeleted(db, userId, id, deleted),
    members: (id: string, page?: number) =>
      listSubjectMembers(db, userId, id, page),
    create: (input: Parameters<typeof createSubject>[2]) =>
      createSubject(db, userId, input),
    edit: (...args: After2<typeof editSubject>) =>
      editSubject(db, userId, ...args),
    setSummary: (id: string, memoryId: string | null) =>
      setSubjectSummary(db, userId, id, memoryId),
    changeMember: (
      id: string,
      memoryId: string,
      action: "add" | "remove",
      assertedBy?: "person" | "model",
    ) => changeSubjectMember(db, id, memoryId, action, userId, assertedBy),
    /** Writes a new summary memory; refused unless the subject is this tenant's. */
    createSummary: async (id: string, body: string) => {
      const subject = await getSubject(db, userId, id);
      if (subject === null) return null;
      return createSubjectSummary(data, subject, body, provenance);
    },
  });
}
