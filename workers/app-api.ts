import { mcpPrincipal } from "~/auth/principal";
import type { McpScope } from "~/auth/scopes";
import { byline, clientName } from "~/concepts/agent-names";
import { columnIndexOf } from "~/concepts/board";
import { filtersFromRequest } from "~/concepts/list-filters";
import { parseQuickAdd, withColumnTag } from "~/concepts/quick-add";
import { taskProgress } from "~/concepts/task-list";
import { mentionedTodoIds } from "~/concepts/todo-mentions";
import { emptyTodoRelations } from "~/concepts/todo-relations";
import { moveOnBoard, readBoard } from "~/console/board.server";
import { type ObservedCall, observeCall } from "~/mcp/observe";
import { appTenantStore } from "~/store/tenant.server";

/**
 * The JSON API for first-party apps, ADR-0028: the Mac app's board window
 * reads and moves to-dos here. It sits behind the OAuth provider beside
 * `/mcp`, so the app's own grant opens it, and each call is recorded in
 * `mcp_calls` as `app/<route>` (ADR-0006). Plain JSON, not MCP: the caller
 * is a screen, not a model, so nothing here is a tool an agent reads.
 *
 *   GET  /mcp/app/board?project=&tag=&q=   the board for the console's filters
 *   POST /mcp/app/board/move               {id, column, position?, before?, after?, order?}
 *   POST /mcp/app/todos                    {title, project?, column?}
 *   GET  /mcp/app/todos/{id}               one to-do for the inspector
 *   POST /mcp/app/todos/{id}/state         {state: "done" | "pending"}
 *
 * Errors are `{error, message}` with the status: 401 for a bearer the
 * provider refuses, 403 `insufficient_scope`, 404 for a to-do the caller
 * does not own, 409 for a move or state change refused, with a sentence the
 * window can show.
 */

export const APP_PREFIX = "/mcp/app";

const MAX_BODY_BYTES = 64 * 1024;

type AppEnv = Parameters<typeof appTenantStore>[0];

type Route =
  | { name: "board"; verb: "GET"; scope: McpScope }
  | { name: "board/move"; verb: "POST"; scope: McpScope }
  | { name: "todos"; verb: "POST"; scope: McpScope }
  | { name: "todos/get"; verb: "GET"; scope: McpScope; id: string }
  | { name: "todos/state"; verb: "POST"; scope: McpScope; id: string };

function route(pathname: string): Route | null {
  const rest = pathname.slice(APP_PREFIX.length);
  if (rest === "/board")
    return { name: "board", verb: "GET", scope: "todos:read" };
  if (rest === "/board/move")
    return { name: "board/move", verb: "POST", scope: "todos:write" };
  if (rest === "/todos")
    return { name: "todos", verb: "POST", scope: "todos:write" };
  const one = /^\/todos\/([^/]+)(\/state)?$/.exec(rest);
  if (!one) return null;
  const id = decodeURIComponent(one[1]).replace(/^todo:/, "");
  return one[2]
    ? { name: "todos/state", verb: "POST", scope: "todos:write", id }
    : { name: "todos/get", verb: "GET", scope: "todos:read", id };
}

export async function handleApp(
  request: Request,
  env: AppEnv,
  ctx: ExecutionContext,
  /** Registered names of OAuth clients by id; `workers/oauth.ts` reads them. */
  clientNames: (ids: string[]) => Promise<Map<string, string>> = async () =>
    new Map(),
): Promise<Response> {
  const startedAt = Date.now();
  const url = new URL(request.url);
  const matched = route(url.pathname);
  const method = `app/${matched?.name ?? "unknown"}`;
  const principal = mcpPrincipal(ctx);
  const call: ObservedCall = {
    startedAt,
    transport: principal?.kind ?? "oauth",
    userId: principal?.userId ?? null,
    principal: principal
      ? principal.kind === "bearer"
        ? principal.label
        : principal.clientId
      : null,
    agent: null,
    client: null,
    session: null,
    httpMethod: request.method,
    limiterMethod: method,
    limiterName: method,
    streamProbe: false,
    method,
    tool: null,
    requiredScope: matched?.scope ?? null,
    args: {},
    intent: null,
    clientInfo: null,
    userAgent: request.headers.get("user-agent"),
    sessionName: null,
    host: null,
    plugin: null,
  };
  const respond = (response: Response) => observeCall(ctx, env, call, response);

  if (matched === null)
    return respond(fail(404, "not_found", "No such route."));
  if (request.method !== matched.verb)
    return respond(
      answer(
        405,
        { error: "method_not_allowed", message: `Use ${matched.verb}.` },
        { allow: matched.verb },
      ),
    );
  if (principal === null) return respond(invalidToken());
  if (!principal.scopes.includes(matched.scope))
    return respond(
      answer(
        403,
        {
          error: "insufficient_scope",
          scope: matched.scope,
          message: `This sign-in cannot do that; it needs ${matched.scope}.`,
        },
        {
          "www-authenticate": `Bearer error="insufficient_scope", scope="${matched.scope}"`,
        },
      ),
    );
  const bound = await appTenantStore(env, ctx);
  if (bound === null) return respond(invalidToken());
  const { store } = bound;
  call.agent = bound.provenance.agent;
  call.client = bound.provenance.client;

  let body: Record<string, unknown> = {};
  if (matched.verb === "POST") {
    const parsed = await jsonBody(request);
    if ("error" in parsed) return respond(parsed.error);
    body = parsed.body;
  }

  switch (matched.name) {
    case "board": {
      const filters = filtersFromRequest(request);
      call.args = { project: filters.project ?? null };
      const [board, projects] = await Promise.all([
        readBoard(store, filters),
        store.todos.projects({ ...filters, project: undefined }),
      ]);
      return respond(
        answer(200, {
          ...board,
          // The column each card sits in and its sub-task progress, so the
          // app draws the board without re-deriving the console's rules.
          cards: board.cards.map((card) => ({
            ...card,
            column: columnIndexOf(card, board.columns),
            tasks: taskProgress(card.body),
          })),
          projects,
        }),
      );
    }
    case "board/move": {
      const id = text(body.id);
      if (!id) return respond(fail(400, "invalid_request", "Name the to-do."));
      call.args = { id, column: text(body.column) };
      const form = new FormData();
      form.set("id", id.startsWith("todo:") ? id : `todo:${id}`);
      if (body.column === "done") form.set("target", "done");
      else form.set("column", text(body.column));
      for (const field of ["position", "before", "after"])
        if (typeof body[field] === "string") form.set(field, body[field]);
      if (Array.isArray(body.order))
        form.set(
          "order",
          body.order.filter((x) => typeof x === "string").join(","),
        );
      const filters = { project: text(body.project) || undefined };
      const moved = await moveOnBoard(store, form, filters);
      return respond(
        moved.ok
          ? answer(200, { moved: true })
          : fail(
              moved.status,
              moved.status === 404 ? "not_found" : "refused",
              `Couldn't move it: ${moved.error}`,
            ),
      );
    }
    case "todos": {
      const title = text(body.title).trim();
      if (!title)
        return respond(fail(400, "invalid_request", "Give the to-do a title."));
      const parsed = parseQuickAdd(
        withColumnTag(title, text(body.column) || null),
        text(body.project) || undefined,
      );
      if ("error" in parsed)
        return respond(fail(400, "invalid_request", parsed.error));
      const todo = await store.todos.create({ ...parsed, body: "" });
      call.args = { id: todo.id };
      return respond(answer(201, { id: todo.id, title: todo.title }));
    }
    case "todos/get": {
      call.args = { id: `todo:${matched.id}` };
      const todo = await store.todos.get(matched.id);
      if (todo === null)
        return respond(fail(404, "not_found", "That to-do no longer exists."));
      const [files, updates, relations] = await Promise.all([
        store.todos.attachments([matched.id]),
        store.todos.updates([matched.id]),
        store.todos.relations([matched.id]),
      ]);
      const thread = updates.get(matched.id) ?? [];
      // Titles for the `todo:tdo_…` the body, pointers and thread name, so
      // the window draws each as the to-do it names; an id absent here stays
      // plain text.
      const [mentions, names] = await Promise.all([
        store.todos.mentions(
          mentionedTodoIds([
            todo.body,
            ...todo.refs.map((ref) => ref.value),
            ...thread.map((update) => update.body),
          ]),
        ),
        // A dynamically registered client's agent is an opaque id; its
        // registered name reads better. A registration URL names itself.
        clientNames([
          ...new Set(
            [todo.sourceAgent, todo.leaseHolder, ...thread.map((u) => u.author)]
              .filter((agent): agent is string => Boolean(agent))
              .filter((agent) => !/^https?:\/\//.test(agent)),
          ),
        ]),
      ]);
      const named = (agent: string | null) =>
        agent === null ? null : (names.get(agent) ?? agent);
      return respond(
        answer(200, {
          ...todo,
          tasks: taskProgress(todo.body),
          files: files.get(matched.id) ?? [],
          // Authors as the console names them: `Claude Code`, not its
          // registration URL.
          updates: thread.map((update) => ({
            ...update,
            byline: byline(named(update.author), update.sessionName),
          })),
          relations: relations.get(matched.id) ?? emptyTodoRelations(),
          mentions,
          openedBy: byline(named(todo.sourceAgent), todo.sourceSessionName),
          holder: todo.leaseHolder ? clientName(named(todo.leaseHolder)) : null,
        }),
      );
    }
    case "todos/state": {
      const state = body.state;
      call.args = { id: `todo:${matched.id}`, state };
      if (state !== "done" && state !== "pending")
        return respond(
          fail(400, "invalid_request", 'State is "done" or "pending".'),
        );
      const todo = await store.todos.get(matched.id);
      if (todo === null)
        return respond(fail(404, "not_found", "That to-do no longer exists."));
      const moved = await store.todos.overrideState(
        `todo:${matched.id}`,
        state,
        state === "done"
          ? "completed from the Mac app"
          : "reopened from the Mac app",
      );
      return respond(
        moved.ok
          ? answer(200, { id: `todo:${matched.id}`, state })
          : fail(409, "refused", moved.reason),
      );
    }
  }
}

async function jsonBody(
  request: Request,
): Promise<{ body: Record<string, unknown> } | { error: Response }> {
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES)
    return { error: fail(413, "too_large", "That request is too large.") };
  try {
    const body = JSON.parse(raw || "{}");
    if (body === null || typeof body !== "object" || Array.isArray(body))
      throw new Error("not an object");
    return { body };
  } catch {
    return { error: fail(400, "invalid_json", "Send a JSON object.") };
  }
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function invalidToken(): Response {
  return answer(
    401,
    { error: "invalid_token", message: "Sign in again." },
    { "www-authenticate": 'Bearer error="invalid_token"' },
  );
}

function fail(status: number, error: string, message: string): Response {
  return answer(status, { error, message });
}

function answer(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });
}
