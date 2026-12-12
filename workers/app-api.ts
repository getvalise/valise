import { z } from "zod";
import { mcpPrincipal } from "~/auth/principal";
import type { McpScope } from "~/auth/scopes";
import { byline, clientName } from "~/concepts/agent-names";
import { columnIndexOf } from "~/concepts/board";
import { filtersFromRequest } from "~/concepts/list-filters";
import { mentionedIds, mentionKind } from "~/concepts/mentions";
import { parseQuickAdd, withColumnTag } from "~/concepts/quick-add";
import { listTaskItems, taskProgress } from "~/concepts/task-list";
import { emptyTodoRelations } from "~/concepts/todo-relations";
import { moveOnBoard, readBoard } from "~/console/board.server";
import {
  parseTaskToggle,
  parseTodoComment,
  parseTodoFieldEdit,
  parseTodoState,
} from "~/console/forms.server";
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
 *   POST /mcp/app/todos/{id}/state         {state: pending|blocked|done|canceled, note?}
 *   POST /mcp/app/todos/{id}/edit          {field: title|body|project|refs, value?, refs?}
 *   POST /mcp/app/todos/{id}/tags          {add?: [tag], remove?: [tag]}
 *   POST /mcp/app/todos/{id}/comment       {body}
 *   POST /mcp/app/todos/{id}/task          {line, was}
 *   GET  /mcp/app/vocabulary               the to-dos' tags and projects
 *
 * Every write on one to-do answers with that to-do as `GET` reads it.
 *
 * Errors are `{error, message}` with the status: 401 for a bearer the
 * provider refuses, 403 `insufficient_scope`, 404 for a to-do the caller
 * does not own, 409 for a move or state change refused, with a sentence the
 * window can show.
 */

export const APP_PREFIX = "/mcp/app";

const MAX_BODY_BYTES = 64 * 1024;

type AppEnv = Parameters<typeof appTenantStore>[0];

/** The writes on one to-do, each `POST /mcp/app/todos/{id}/<action>`. */
const TODO_ACTIONS = ["state", "edit", "tags", "comment", "task"] as const;
type TodoAction = (typeof TODO_ACTIONS)[number];

type Route =
  | { name: "board"; verb: "GET"; scope: McpScope }
  | { name: "board/move"; verb: "POST"; scope: McpScope }
  | { name: "vocabulary"; verb: "GET"; scope: McpScope }
  | { name: "todos"; verb: "POST"; scope: McpScope }
  | { name: "todos/get"; verb: "GET"; scope: McpScope; id: string }
  | {
      name: `todos/${TodoAction}`;
      verb: "POST";
      scope: McpScope;
      id: string;
    };

function route(pathname: string): Route | null {
  const rest = pathname.slice(APP_PREFIX.length);
  if (rest === "/board")
    return { name: "board", verb: "GET", scope: "todos:read" };
  if (rest === "/board/move")
    return { name: "board/move", verb: "POST", scope: "todos:write" };
  if (rest === "/vocabulary")
    return { name: "vocabulary", verb: "GET", scope: "todos:read" };
  if (rest === "/todos")
    return { name: "todos", verb: "POST", scope: "todos:write" };
  const one = /^\/todos\/([^/]+)(?:\/([a-z]+))?$/.exec(rest);
  if (!one) return null;
  const id = decodeURIComponent(one[1]).replace(/^todo:/, "");
  if (one[2] === undefined)
    return { name: "todos/get", verb: "GET", scope: "todos:read", id };
  const action = TODO_ACTIONS.find((name) => name === one[2]);
  return action
    ? { name: `todos/${action}`, verb: "POST", scope: "todos:write", id }
    : null;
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
      const todo = await readDetail(store, matched.id, clientNames);
      return respond(
        todo === null
          ? fail(404, "not_found", "That to-do no longer exists.")
          : answer(200, todo),
      );
    }
    case "vocabulary": {
      return respond(answer(200, await store.board.vocabulary()));
    }
    case "todos/state": {
      call.args = { id: `todo:${matched.id}`, state: body.state };
      const change = await parsed(() =>
        parseTodoState(
          form({
            id: `todo:${matched.id}`,
            state: text(body.state),
            note: text(body.note),
          }),
        ),
      );
      if ("error" in change) return respond(change.error);
      if ((await store.todos.get(matched.id)) === null)
        return respond(notFound());
      const moved = await store.todos.overrideState(
        change.value.id,
        change.value.state,
        change.value.note || STATE_NOTES[change.value.state],
      );
      if (!moved.ok) return respond(fail(409, "refused", moved.reason));
      return respond(await detailAnswer(store, matched.id, clientNames));
    }
    case "todos/edit": {
      call.args = { id: `todo:${matched.id}`, field: body.field };
      const values = form({
        id: `todo:${matched.id}`,
        field: text(body.field),
        value: text(body.value),
      });
      if (Array.isArray(body.refs))
        for (const ref of body.refs) {
          const pair = (ref ?? {}) as Record<string, unknown>;
          values.append("ref-kind", text(pair.kind));
          values.append("ref-value", text(pair.value));
        }
      const edit = await parsed(() => parseTodoFieldEdit(values));
      if ("error" in edit) return respond(edit.error);
      const changed = await store.todos.patch(
        matched.id,
        edit.value.patch,
        edit.value.addTags,
      );
      if (changed === null) return respond(notFound());
      return respond(await detailAnswer(store, matched.id, clientNames));
    }
    case "todos/tags": {
      // Adds and removals, never the whole set: the delta is computed from
      // the row in the write, so an agent's concurrent tag edit survives.
      const edit = TAG_EDIT.safeParse({ add: body.add, remove: body.remove });
      call.args = { id: `todo:${matched.id}` };
      if (!edit.success)
        return respond(
          fail(400, "invalid_request", "Send add and remove as tag lists."),
        );
      const changed = await store.todos.editTags(matched.id, {
        add_tags: edit.data.add,
        remove_tags: edit.data.remove,
      });
      if ("error" in changed)
        return respond(fail(400, "invalid_request", changed.error));
      return respond(await detailAnswer(store, matched.id, clientNames));
    }
    case "todos/comment": {
      call.args = { id: `todo:${matched.id}` };
      const comment = await parsed(() =>
        parseTodoComment(
          form({ id: `todo:${matched.id}`, body: text(body.body) }),
        ),
      );
      if ("error" in comment) return respond(comment.error);
      const posted = await store.todos.comment(matched.id, comment.value.body);
      if (posted === null) return respond(notFound());
      return respond(await detailAnswer(store, matched.id, clientNames));
    }
    case "todos/task": {
      call.args = { id: `todo:${matched.id}`, line: body.line };
      const toggle = await parsed(() =>
        parseTaskToggle(
          form({
            id: `todo:${matched.id}`,
            task: `${Number(body.line)}:${body.was === true ? 1 : 0}`,
          }),
        ),
      );
      if ("error" in toggle) return respond(toggle.error);
      const changed = await store.todos.toggleTask(
        matched.id,
        toggle.value.line,
        toggle.value.was,
      );
      if (changed === null)
        return respond(
          fail(409, "refused", "That checkbox has moved. Reload the to-do."),
        );
      return respond(await detailAnswer(store, matched.id, clientNames));
    }
  }
}

const STATE_NOTES = {
  pending: "reopened from the Mac app",
  blocked: "blocked from the Mac app",
  done: "completed from the Mac app",
  canceled: "canceled from the Mac app",
} as const;

const TAG_EDIT = z.object({
  add: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
  remove: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
});

function form(fields: Record<string, string>): FormData {
  const values = new FormData();
  for (const [name, value] of Object.entries(fields)) values.set(name, value);
  return values;
}

/** A console parser's result, or its 400 as this API's JSON error. */
async function parsed<T>(
  parse: () => T,
): Promise<{ value: T } | { error: Response }> {
  try {
    return { value: parse() };
  } catch (error) {
    if (!(error instanceof Response)) throw error;
    const message = (await error.text()) || "That value isn't valid.";
    return { error: fail(error.status, "invalid_request", message) };
  }
}

function notFound(): Response {
  return fail(404, "not_found", "That to-do no longer exists.");
}

type AppStore = NonNullable<
  Awaited<ReturnType<typeof appTenantStore>>
>["store"];

async function detailAnswer(
  store: AppStore,
  id: string,
  clientNames: (ids: string[]) => Promise<Map<string, string>>,
): Promise<Response> {
  const todo = await readDetail(store, id, clientNames);
  return todo === null ? notFound() : answer(200, todo);
}

/** One to-do as the inspector reads it, or null when it is gone. */
async function readDetail(
  store: AppStore,
  id: string,
  clientNames: (ids: string[]) => Promise<Map<string, string>>,
) {
  const todo = await store.todos.get(id);
  if (todo === null) return null;
  const [files, updates, relations] = await Promise.all([
    store.todos.attachments([id]),
    store.todos.updates([id]),
    store.todos.relations([id]),
  ]);
  const thread = updates.get(id) ?? [];
  // Titles for the `todo:tdo_…` the body, pointers and thread name, so the
  // window draws each as the to-do it names; an id absent here stays plain
  // text.
  const [mentions, names] = await Promise.all([
    // To-dos only: the Mac app draws to-do mentions and leaves the rest as
    // text.
    store.mentions(
      mentionedIds([
        todo.body,
        ...todo.refs.map((ref) => ref.value),
        ...thread.map((update) => update.body),
      ]).filter((mention) => mentionKind(mention) === "todo"),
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
  return {
    ...todo,
    tasks: taskProgress(todo.body),
    // Each checkbox's source line, the address `todos/{id}/task` takes.
    taskItems: listTaskItems(todo.body).map(({ line, checked }) => ({
      line,
      checked,
    })),
    files: files.get(id) ?? [],
    // Authors as the console names them: `Claude Code`, not its
    // registration URL.
    updates: thread.map((update) => ({
      ...update,
      byline: byline(named(update.author), update.sessionName),
    })),
    relations: relations.get(id) ?? emptyTodoRelations(),
    mentions,
    openedBy: byline(named(todo.sourceAgent), todo.sourceSessionName),
    holder: todo.leaseHolder ? clientName(named(todo.leaseHolder)) : null,
  };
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
