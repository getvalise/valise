import { Link } from "react-router";
import { Icon } from "~/components/icon";
import type { useLiveList } from "~/components/infinite-list";
import { ListToolbar } from "~/components/list-toolbar";
import { ListControls } from "~/components/ui";
import { Button } from "~/components/ui/button";
import { type ListFilters, listHref } from "~/concepts/list-filters";
import type { loader } from "~/console/todos.server";
import { EDIT_COLUMNS } from "./board-columns";
import type { Todo } from "./types";

export function TodoListControls({
  data,
  live,
}: {
  data: Awaited<ReturnType<typeof loader>>;
  /** The list's live search; the board searches on submit. */
  live?: ReturnType<typeof useLiveList<Todo>>;
}) {
  const { filters } = data;
  return (
    <ListControls>
      <ListToolbar
        filters={filters}
        live={live}
        path="/todos"
        projectCounts={data.projects}
        tagCounts={data.facets}
        vocabulary={data.vocabulary}
        extra={filters.view ? { view: filters.view } : {}}
      >
        <ViewSwitch filters={filters} />
        {/* Blocked rows drop out of list_ready, so this is where a person
            finds the ones whose blocker may have cleared. */}
        {!filters.view && (data.blockedCount > 0 || filters.blocked) ? (
          <Button asChild className="h-8" size="sm" variant="outline">
            <Link
              aria-pressed={filters.blocked ? "true" : "false"}
              className="todo-state-toggle"
              preventScrollReset
              to={listHref("/todos", filters, {
                page: undefined,
                state: filters.blocked ? undefined : "blocked",
              })}
            >
              {filters.blocked
                ? "Show every state"
                : `Only blocked (${data.blockedCount})`}
            </Link>
          </Button>
        ) : null}
        {/* Done and canceled rows are out of the list unless asked for: what
            is left to do is the working list. Failed rows stay in it, because
            someone still has to retry or cancel them. A blocked-only list
            holds none to show. */}
        {!filters.view &&
        data.doneCount + data.canceledCount > 0 &&
        !filters.blocked ? (
          <Button asChild className="h-8" size="sm" variant="outline">
            <Link
              className="todo-done-toggle"
              preventScrollReset
              to={listHref("/todos", filters, {
                page: undefined,
                done: filters.showDone ? undefined : "show",
              })}
            >
              {`${filters.showDone ? "Hide" : "Show"} ${data.canceledCount ? "done and canceled" : "done"} (${data.doneCount + data.canceledCount})`}
            </Link>
          </Button>
        ) : null}
        {filters.view === "board" ? (
          <Button asChild className="h-8" size="sm" variant="outline">
            <Link
              className="board-columns-open"
              preventScrollReset
              replace
              to={listHref("/todos", filters, { edit: EDIT_COLUMNS })}
            >
              Edit columns
            </Link>
          </Button>
        ) : null}
      </ListToolbar>
    </ListControls>
  );
}

/**
 * List or board: the same to-dos and filters, two layouts. The view is in
 * the URL (P3), so each link keeps the filters and drops what only one view
 * reads: the board has no pages, the list no open card it did not load.
 */
function ViewSwitch({ filters }: { filters: ListFilters }) {
  const to = (view: "board" | undefined) =>
    listHref("/todos", {
      ...filters,
      page: undefined,
      showDone: view ? undefined : filters.showDone,
      blocked: view ? undefined : filters.blocked,
      view,
    });
  return (
    <nav aria-label="View" className="view-switch">
      <Link
        aria-current={filters.view ? undefined : "page"}
        preventScrollReset
        to={to(undefined)}
      >
        <Icon name="list" size={14} />
        List
      </Link>
      <Link
        aria-current={filters.view === "board" ? "page" : undefined}
        preventScrollReset
        to={to("board")}
      >
        <Icon name="board" size={14} />
        Board
      </Link>
    </nav>
  );
}
