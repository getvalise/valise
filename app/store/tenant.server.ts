import { mcpPrincipal, mcpProvenance } from "~/auth/principal";
import type { McpScope } from "~/auth/scopes";
import {
  attachMemoryFile,
  listMemoryAttachments,
  setFileAttached,
} from "~/concepts/attachments";
import {
  type BoardColumn,
  type Placement,
  placeOnBoard,
  readBoardConfig,
  saveBoardConfig,
} from "~/concepts/board";
import { readCores } from "~/concepts/core-memory";
import {
  answerQuestion,
  openQuestionCount,
  readTidy,
  redoMerge,
  undoMerge,
} from "~/concepts/drift";
import { listFacets } from "~/concepts/facets";
import { readRunnableReview } from "~/concepts/hook-review";
import { decideRunnable, suspendedRunnables } from "~/concepts/hook-runnables";
import { readEntryRuns } from "~/concepts/hook-runs";
import { matchIdPrefix } from "~/concepts/id-prefix";
import type { ListFilters } from "~/concepts/list-filters";
import {
  archiveMemory,
  countMemories,
  editMemory,
  getMemory,
  listMemories,
  listMemoryRevisions,
  listMemoryTypes,
  type MemoryEdit,
  memoryPublication,
  type Provenance,
  readMemoryUsage,
  restatementCandidates,
  saveMemory,
  similarMemories,
} from "~/concepts/memories";
import {
  assertPersonMemoryLink,
  changeMemoryLink,
  listMemoryLinks,
  listMemoryLinkTargets,
  type MemoryRelation,
} from "~/concepts/memory-links";
import { promotedInto } from "~/concepts/memory-promotion";
import { type MemoryQuery, queryMemories } from "~/concepts/memory-query";
import { readMentions } from "~/concepts/mentions";
import { readOnboarding, setOnboardingDismissed } from "~/concepts/onboarding";
import type { ListWindow } from "~/concepts/pagination";
import { listPasskeys, removePasskey } from "~/concepts/passkeys";
import {
  readStartupBrief,
  type StartupBriefInput,
} from "~/concepts/startup-brief";
import { listBoardTodos } from "~/concepts/todos";
import { resolveBearerToken } from "~/concepts/tokens";
import { accountAdmitted } from "~/concepts/users";
import { readTodoVocabulary, readVocabulary } from "~/concepts/vocabulary";
import type { Concept } from "~/db/schema";
import type { TodoCoordinator } from "~/do/todo-coordinator";
import { requireUser, type SessionEnv } from "~/lib/auth.server";
import { readProvenance } from "~/search/provenance";
import { type SearchFilters, search } from "~/search/query";
import { readRecallGate, recall, recordRecallInjection } from "~/search/recall";
import { vectorDeferral } from "~/search/vector-outbox";
import { activityStore, fileStore, hookStore } from "./activity.server";
import { docStore } from "./docs.server";
import { libraryStore } from "./library.server";
import {
  controlDatabase,
  type TenantStorage,
  tenantStorage,
} from "./routing.server";
import { rankedSearch } from "./search.server";
import { skillStore } from "./skills.server";
import { sourceStore } from "./sources.server";
import { subjectStore } from "./subjects.server";
import { todoStore } from "./todos.server";
import { transcriptStore } from "./transcripts.server";

type StoreEnv = {
  DB: D1Database;
  BUNDLES: R2Bucket;
  TODO_COORDINATOR: DurableObjectNamespace<TodoCoordinator>;
  SKILLS_REGISTRY_URL?: string;
  // Model and vector providers a memory review pass calls.
  AI?: Ai;
  OPENROUTER_API_KEY?: string;
  TYPESAFE_API_KEY?: string;
  VECTOR_INDEX?: Pick<Vectorize, "query">;
  VALISE_VECTOR_NAMESPACE?: string;
  VALISE_VECTOR_BACKLOG_CAP?: string;
  VALISE_RERANK?: string;
  /** Keys asset upload credentials and download signatures. ADR-0015. */
  TOKEN_PEPPER?: string;
  /** Per-tenant daily allowance for bookmark summaries. */
  VALISE_SOURCE_DAILY_USD?: string;
  /** `owner` gives members the owner's file allowance. */
  VALISE_MEMBER_ALLOWANCE?: string;
  /** Admins get the owner's file allowance. */
  VALISE_ADMIN_EMAILS?: string;
  /** The app host and the host pages are served from. ADR-0026. */
  APP_ORIGIN?: string;
  PAGES_ORIGIN?: string;
};

/** Only authentication adapters construct stores; operations never take an owner. */
export async function requireBrowserStore(
  env: StoreEnv & SessionEnv,
  request: Request,
) {
  const user = await requireUser({ ...env, DB: controlDatabase(env) }, request);
  const route = tenantStorage(env, user);
  const provenance: Provenance = Object.freeze({
    userId: user.userId,
    agent: "console",
    client: "web",
    session: null,
  });
  const store = memoryStore(env, route, provenance);
  const data = dataEnvironment(env, route);
  return {
    user,
    provenance,
    store: Object.freeze({
      ...store,
      // The first-run checklist reads the tenant's calls and skills and keeps
      // its dismissal on the account, so it is a console concern only.
      onboarding: Object.freeze({
        read: () => readOnboarding(data.DB, controlDatabase(env), route.userId),
        dismiss: (dismissed: boolean) =>
          setOnboardingDismissed(controlDatabase(env), route.userId, dismissed),
      }),
      board: boardStore(data.DB, route.userId),
      // Human assertion authority is not part of an MCP store.
      personMemoryLinks: Object.freeze({
        assert: (id: string, relation: MemoryRelation) =>
          assertPersonMemoryLink(data, id, relation, provenance),
        change: (
          id: string,
          link: string,
          action: "confirm" | "remove" | "restore",
        ) => changeMemoryLink(data, id, link, action, route.userId),
      }),
      // Runnable hooks' review (ADR-0023). Approving needs a passkey and is
      // made only by the ceremony behind /passkeys; rejecting and revoking
      // only take away what waits or runs, so the session is enough.
      runnableReview: Object.freeze({
        read: (name: string) => readRunnableReview(data, route.userId, name),
        suspended: () => suspendedRunnables(data.DB, route.userId),
        runs: (runnableId: string) =>
          readEntryRuns(data.DB, route.userId, runnableId),
        reject: (versionHash: string) =>
          decideRunnable(data.DB, route.userId, versionHash, "rejected"),
        revoke: (versionHash: string) =>
          decideRunnable(data.DB, route.userId, versionHash, "revoked"),
      }),
      passkeys: Object.freeze({
        list: () => listPasskeys(controlDatabase(env), route.userId),
        remove: (credentialId: string) =>
          removePasskey(controlDatabase(env), route.userId, credentialId),
      }),
    }),
  };
}

/**
 * The board's columns and card order are a person's view of their to-dos, for
 * the console and first-party apps (ADR-0028); agents read the Today tag
 * through readTodayTag.
 */
function boardStore(db: D1Database, userId: string) {
  return Object.freeze({
    config: (project: string | null) => readBoardConfig(db, userId, project),
    saveConfig: (project: string, columns: BoardColumn[] | null) =>
      saveBoardConfig(db, userId, project, columns),
    cards: (filters: ListFilters, doneSince: number, limit: number) =>
      listBoardTodos(db, userId, filters, doneSince, limit),
    place: (id: string, placement: Placement) =>
      placeOnBoard(db, userId, id, placement),
    /** To-dos' own tags and projects, for the Mac app's fields. */
    vocabulary: () => readTodoVocabulary(db, userId),
  });
}

/**
 * The store for a first-party app's request under `/mcp/app/` (ADR-0028):
 * the MCP store plus the board, which no MCP tool exposes. Null without a
 * principal or an admitted account; scope checks stay with the route.
 */
export async function appTenantStore(env: StoreEnv, ctx: ExecutionContext) {
  const principal = mcpPrincipal(ctx);
  if (
    principal === null ||
    !(await accountAdmitted(controlDatabase(env), principal.userId))
  )
    return null;
  const provenance = Object.freeze(
    mcpProvenance(principal, { session: null, sessionName: null }),
  );
  const route = tenantStorage(env, principal);
  const store = memoryStore(env, route, provenance);
  return Object.freeze({
    provenance,
    store: Object.freeze({
      ...store,
      board: boardStore(dataEnvironment(env, route).DB, route.userId),
    }),
  });
}

/**
 * The store for an MCP request the provider has already authenticated, with
 * the provenance its writes carry. Null without a principal or an admitted
 * account. Scope preflight remains the transport's job; this does not grant
 * scopes.
 */
export async function mcpTenantStore(
  env: StoreEnv,
  ctx: ExecutionContext,
  headers: { session: string | null; sessionName: string | null } = {
    session: null,
    sessionName: null,
  },
) {
  const principal = mcpPrincipal(ctx);
  if (
    principal === null ||
    !(await accountAdmitted(controlDatabase(env), principal.userId))
  )
    return null;
  const provenance = Object.freeze(mcpProvenance(principal, headers));
  return Object.freeze({
    provenance,
    store: memoryStore(env, tenantStorage(env, principal), provenance),
  });
}

/**
 * The store for a plain HTTP request carrying a console-issued bearer token
 * that holds every scope named. The token's user is the tenant; nothing in
 * the request can name another. `door` labels writes made through this
 * endpoint (an iPhone Shortcut, the library script); the token id is always
 * the session. A refusal says why, for the caller's challenge header.
 */
export async function bearerTenantStore(
  env: StoreEnv & { TOKEN_PEPPER?: string },
  request: Request,
  scopes: readonly McpScope[],
  door?: { agent: string; client: string },
): Promise<
  | {
      store: ReturnType<typeof memoryStore>;
      provenance: Provenance;
      tokenId: string;
    }
  | { refused: "invalid_token" }
  | { refused: "insufficient_scope"; missing: McpScope[] }
> {
  const header = request.headers.get("authorization") ?? "";
  const token = /^Bearer\s+(\S+)$/i.exec(header)?.[1];
  const control = controlDatabase(env);
  const record =
    token && env.TOKEN_PEPPER
      ? await resolveBearerToken(
          { DB: control, TOKEN_PEPPER: env.TOKEN_PEPPER },
          token,
        )
      : null;
  if (record === null || !(await accountAdmitted(control, record.userId)))
    return { refused: "invalid_token" };
  const missing = scopes.filter((scope) => !record.scopes.includes(scope));
  if (missing.length > 0) return { refused: "insufficient_scope", missing };
  const provenance: Provenance = Object.freeze({
    userId: record.userId,
    agent: door?.agent ?? record.label,
    client: door?.client ?? "bearer",
    session: record.tokenId,
  });
  return {
    store: memoryStore(env, tenantStorage(env, record), provenance),
    provenance,
    tokenId: record.tokenId,
  };
}

/**
 * Development impersonation for the loopback-only MCP surface, which takes its
 * identity from request headers. Never call this from a production path: the
 * caller, not an authenticated principal, chooses the tenant. Kept apart from
 * the authenticated factories above so that difference stays visible.
 */
export function loopbackTenantStore(env: StoreEnv, provenance: Provenance) {
  const bound = Object.freeze({ ...provenance });
  return memoryStore(env, tenantStorage(env, bound), bound);
}

function dataEnvironment(env: StoreEnv, route: TenantStorage) {
  // Capture the selected bindings and configuration, not a mutable caller env.
  return Object.freeze({
    DB: route.DB,
    BUNDLES: env.BUNDLES,
    TODO_COORDINATOR: env.TODO_COORDINATOR,
    SKILLS_REGISTRY_URL: env.SKILLS_REGISTRY_URL,
    AI: env.AI,
    OPENROUTER_API_KEY: env.OPENROUTER_API_KEY,
    TYPESAFE_API_KEY: env.TYPESAFE_API_KEY,
    VECTOR_INDEX: env.VECTOR_INDEX,
    VALISE_VECTOR_NAMESPACE: env.VALISE_VECTOR_NAMESPACE,
    VALISE_VECTOR_BACKLOG_CAP: env.VALISE_VECTOR_BACKLOG_CAP,
    VALISE_RERANK: env.VALISE_RERANK,
    TOKEN_PEPPER: env.TOKEN_PEPPER,
    VALISE_SOURCE_DAILY_USD: env.VALISE_SOURCE_DAILY_USD,
    VALISE_MEMBER_ALLOWANCE: env.VALISE_MEMBER_ALLOWANCE,
    VALISE_ADMIN_EMAILS: env.VALISE_ADMIN_EMAILS,
    APP_ORIGIN: env.APP_ORIGIN,
    PAGES_ORIGIN: env.PAGES_ORIGIN,
  });
}

function memoryStore(
  env: StoreEnv,
  route: TenantStorage,
  provenance: Provenance,
) {
  if (route.userId !== provenance.userId) {
    throw new Error("Tenant route and provenance disagree.");
  }
  const data = dataEnvironment(env, route);
  const { DB: db, userId } = route;
  return Object.freeze({
    storage: route.kind,
    // Lexical only: MCP adoption must retain reranking and owned hydration.
    search: (filters: Omit<SearchFilters, "userId">) =>
      search(data, { ...filters, userId }),
    /** The transport's search: reranked when configured, then owned only. */
    rankedSearch: (filters: Omit<SearchFilters, "userId">) =>
      rankedSearch(data, userId, filters),
    /** When each hit was first saved and by which session. */
    provenance: (hits: Parameters<typeof readProvenance>[2]) =>
      readProvenance(db, userId, hits),
    vocabulary: () => readVocabulary(db, userId),
    /** The plain-text session brief the hook script fetches. */
    startupBrief: (input: StartupBriefInput = {}) =>
      readStartupBrief(db, userId, Date.now(), input),
    /** What the hook injects after a failed command. */
    recall: (query: string) => recall(db, userId, query),
    /** The hook's once-per-error, three-per-session gate on recall. */
    recallGate: Object.freeze({
      read: (sessionId: string, fingerprint: string, now: number) =>
        readRecallGate(db, userId, sessionId, fingerprint, now),
      record: (sessionId: string, fingerprint: string, now: number) =>
        recordRecallInjection(db, userId, sessionId, fingerprint, now),
    }),
    facets: (concept: Concept) => listFacets(db, userId, concept),
    /** Title and state of each `todo:tdo_…` and `memory:mem_…` named in prose. */
    mentions: (ids: string[]) => readMentions(db, userId, ids),
    /** The one full id a shortened `concept:raw` id starts, among the tenant's own. */
    matchIdPrefix: (ref: string) => matchIdPrefix(db, userId, ref),
    todos: todoStore(data, userId, provenance),
    skills: skillStore(data, userId, provenance),
    activity: activityStore(data, userId),
    hooks: hookStore(data, userId, provenance),
    files: fileStore(data, userId),
    subjects: subjectStore(data, userId, provenance),
    /** Drift hygiene's merge log, undo and the owner's questions. */
    tidy: Object.freeze({
      read: () => readTidy(db, userId),
      openQuestions: () => openQuestionCount(db, userId),
      undo: (mergeId: string) => undoMerge(data, userId, mergeId),
      redo: (mergeId: string) => redoMerge(data, userId, mergeId),
      answer: (questionId: string, answer: "accept" | "decline") =>
        answerQuestion(data, provenance, questionId, answer),
    }),
    library: libraryStore(data, userId, provenance),
    sources: sourceStore(data, userId, provenance),
    docs: docStore(data, userId, provenance),
    transcripts: transcriptStore(data, userId, provenance),
    memories: Object.freeze({
      save: (input: Parameters<typeof saveMemory>[1]) =>
        saveMemory(data, input, provenance),
      edit: (
        id: string,
        edit: Partial<MemoryEdit>,
        relates: readonly MemoryRelation[] = [],
        options: { expectedBody?: string } = {},
      ) => editMemory(data, id, edit, provenance, relates, options),
      get: (id: string) => getMemory(db, userId, id),
      /** The project's core memory and the global one. ADR-0025. */
      cores: (project: string | null) => readCores(db, userId, project),
      list: (filters: ListFilters = {}, window?: ListWindow) =>
        listMemories(db, userId, filters, window),
      count: (filters: ListFilters = {}) => countMemories(db, userId, filters),
      /** `list_memories`: compact rows a keyset page at a time. */
      query: (input: MemoryQuery) => queryMemories(db, userId, input),
      types: () => listMemoryTypes(db, userId),
      usage: () => readMemoryUsage(db, userId),
      revisions: (id: string) => listMemoryRevisions(db, userId, id),
      archive: (id: string) => archiveMemory(data, userId, id),
      similar: (title: string, project: string | null) =>
        similarMemories(data, userId, title, project),
      /** What the no-op gate compares a save against. ADR-0025. */
      restating: (
        draft: { title: string; body: string },
        similarIds: readonly string[],
      ) => restatementCandidates(db, userId, draft, similarIds),
      /** Superseded by whom, or unused, when out of search. ADR-0025. */
      publication: (id: string) => memoryPublication(db, userId, id),
      /** Whether semantic indexing of this memory waits behind the backlog cap. */
      vectorDeferral: (id: string) => vectorDeferral(data, userId, id),
      links: (id: string, includeRemoved = false) =>
        listMemoryLinks(db, userId, id, includeRemoved),
      /** The document an accepted promotion moved it into, or null. ADR-0025. */
      promotedInto: (id: string) => promotedInto(db, userId, id),
      linkTargets: (
        id: string,
        options?: { query?: string; offset?: number },
      ) => listMemoryLinkTargets(db, userId, id, options),
      attachments: (ids: string[]) => listMemoryAttachments(db, userId, ids),
      attach: (id: string, file: File) =>
        attachMemoryFile(data, userId, id, file),
      setFileAttached: (id: string, objectId: string, attached: boolean) =>
        setFileAttached(
          db,
          userId,
          { concept: "memory", id },
          objectId,
          attached,
        ),
    }),
  });
}

export type TenantStore = NonNullable<
  Awaited<ReturnType<typeof mcpTenantStore>>
>["store"];
export type BrowserTenantStore = Awaited<
  ReturnType<typeof requireBrowserStore>
>["store"];
