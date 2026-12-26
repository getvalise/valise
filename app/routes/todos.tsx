import { useEffect } from "react";
import {
  useActionData,
  useFetchers,
  useRevalidator,
  useSearchParams,
} from "react-router";
import { editTarget } from "~/components/editable";
import { InfiniteList, useLiveList } from "~/components/infinite-list";
import { Mentions } from "~/components/mention";
import { MissingItem } from "~/components/missing-item";
import { OnboardingChecklist } from "~/components/onboarding-checklist";
import { AccountGreeting, ApplicationShell, Empty } from "~/components/ui";
import { listHref } from "~/concepts/list-filters";
import { action, loader } from "~/console/todos.server";
import { TodoBoard } from "~/features/todos/board";
import {
  BoardColumnsEditor,
  type ColumnsAnswer,
  EDIT_COLUMNS,
} from "~/features/todos/board-columns";
import { TodoCard } from "~/features/todos/card";
import { Composer, useNewTodo } from "~/features/todos/composer";
import { TodoListControls } from "~/features/todos/list-controls";
import { BlockedHeader, useSections } from "~/features/todos/sections";
import type { Route } from "./+types/todos";

export { shouldRevalidate } from "~/features/todos/urls";
export { action, loader };

export default function Todos({ loaderData }: Route.ComponentProps) {
  if (loaderData.board) return <BoardPage loaderData={loaderData} />;
  return <TodoList loaderData={loaderData} />;
}

function TodoList({ loaderData }: Pick<Route.ComponentProps, "loaderData">) {
  const { filters } = loaderData;
  const live = useLiveList(
    loaderData.todos,
    (todo) => `${todo.title}\n${todo.body}`,
    filters,
  );
  // From the URL, not the loader: shouldRevalidate skips `?open=` and
  // `?edit=` changes.
  const [params] = useSearchParams();
  const editing = params.get("edit") ?? undefined;
  const opened = params.get("open") ?? undefined;
  const newTodo = useNewTodo(filters, editing);
  // The rows this page is completing or canceling: the circle and Cancel
  // post through a fetcher, and the list it revalidates leaves done and
  // canceled rows out unless `?done=show`.
  const completing = useFetchers().flatMap((fetcher) => {
    const state = fetcher.formData?.get("state");
    return fetcher.formData?.get("intent") === "set-state" &&
      (state === "done" || state === "canceled")
      ? [{ id: String(fetcher.formData.get("id")), state } as const]
      : [];
  });
  const sections = useSections(
    live.rows,
    listHref("/todos", { ...filters, page: undefined }),
    // A blocked-only list is defined by the state, so an unblocked row leaves it.
    {
      fresh: loaderData.detail,
      rescue: !live.pending && !filters.blocked,
      completing,
    },
  );
  // j and k walk the order on screen, blocked rows first.
  const shown = [...sections.blocked, ...sections.rest];
  // A link inside the page, such as a mention, can open a to-do the filters
  // or the page leave out. `shouldRevalidate` skipped the loader for it, so
  // ask once: the answer is its detail, or that it is missing.
  const { revalidate } = useRevalidator();
  const unread =
    opened !== undefined &&
    opened !== loaderData.detail?.id &&
    opened !== loaderData.missing &&
    ![...shown, ...loaderData.todos].some((todo) => todo.id === opened);
  useEffect(() => {
    if (unread) void revalidate();
  }, [unread, opened, revalidate]);
  const vocabulary = { ...loaderData.vocabulary, facets: loaderData.facets };
  const card = (todo: (typeof shown)[number], blocked: boolean) => {
    const index = shown.indexOf(todo);
    return (
      <TodoCard
        blocked={blocked}
        neighbors={{
          previous: shown[index - 1]?.id,
          next: shown[index + 1]?.id,
        }}
        editing={editing}
        filters={filters}
        key={todo.id}
        now={loaderData.now}
        opened={todo.id === opened}
        vocabulary={vocabulary}
        todo={todo}
        relationOptions={loaderData.todos}
      />
    );
  };
  return (
    <Mentions.Provider value={loaderData.mentions}>
      <ApplicationShell
        lede={
          <>
            <AccountGreeting /> Completing a to-do here overrides whatever agent
            holds its lease, and fences that agent out of its next write.
          </>
        }
        title="To-dos"
      >
        <OnboardingChecklist onboarding={loaderData.onboarding} />
        <TodoListControls data={loaderData} live={live} />
        <ul className="card-list todo-list">
          <li className="add-row">
            <Composer
              belowBlocked={sections.blocked.length > 0}
              filters={filters}
              listedTodoIds={new Set(loaderData.todos.map((todo) => todo.id))}
              mode={newTodo.mode}
              opener={newTodo.opener}
              vocabulary={{
                ...loaderData.vocabulary,
                facets: loaderData.facets,
              }}
            />
          </li>
          {sections.blocked.length > 0 ? (
            <BlockedHeader count={loaderData.blockedCount} />
          ) : null}
          {sections.blocked.map((todo) => card(todo, true))}
          {sections.rest.map((todo) => card(todo, false))}
        </ul>
        {live.rows.length === 0 ? (
          <Empty>
            {live.pending
              ? "Searching all to-dos…"
              : "No to-dos match those filters."}
          </Empty>
        ) : null}
        <InfiniteList
          paused={live.pending}
          filters={filters}
          path="/todos"
          window={loaderData.window}
        />
        {loaderData.detail &&
        !shown.some((todo) => todo.id === loaderData.detail?.id) &&
        (opened === loaderData.detail.id ||
          editTarget(editing) === loaderData.detail.id) ? (
          <TodoCard
            detailOnly
            editing={editing}
            filters={filters}
            now={loaderData.now}
            opened
            todo={loaderData.detail}
            relationOptions={loaderData.todos}
            vocabulary={{ ...loaderData.vocabulary, facets: loaderData.facets }}
          />
        ) : null}
        {opened && opened === loaderData.missing ? (
          <MissingItem closeHref={listHref("/todos", filters)} noun="to-do" />
        ) : null}
      </ApplicationShell>
    </Mentions.Provider>
  );
}

/**
 * The same to-dos as a board (docs/design/board.md): the list's toolbar with
 * its filters, the columns, the opened card's pane, and the column editor.
 */
function BoardPage({ loaderData }: Pick<Route.ComponentProps, "loaderData">) {
  const { filters, detail } = loaderData;
  const board = loaderData.board as NonNullable<typeof loaderData.board>;
  const [params] = useSearchParams();
  const editing = params.get("edit") ?? undefined;
  const opened = params.get("open") ?? undefined;
  const answer = useActionData<ColumnsAnswer & { boardError?: string }>();
  const vocabulary = { ...loaderData.vocabulary, facets: loaderData.facets };
  // j and k in the pane walk the board's own order, column by column.
  const order = board.cards.map((card) => card.id);
  const at = detail ? order.indexOf(detail.id) : -1;
  return (
    <Mentions.Provider value={loaderData.mentions}>
      <ApplicationShell
        lede={
          <>
            <AccountGreeting /> A column is a tag on each to-do; moving a card
            changes the tag, and dropping it on Done completes it.
          </>
        }
        measure="full"
        title="To-dos"
      >
        <TodoListControls data={loaderData} />
        <TodoBoard
          editing={editing}
          error={answer?.boardError}
          filters={filters}
          opened={opened ?? editTarget(editing) ?? undefined}
          view={board}
        />
        {detail &&
        (opened === detail.id || editTarget(editing) === detail.id) ? (
          <TodoCard
            detailOnly
            editing={editing}
            filters={filters}
            neighbors={{
              previous: at > 0 ? order[at - 1] : undefined,
              next: at >= 0 ? order[at + 1] : undefined,
            }}
            now={loaderData.now}
            opened
            relationOptions={loaderData.todos}
            todo={detail}
            vocabulary={vocabulary}
          />
        ) : null}
        {opened && opened === loaderData.missing ? (
          <MissingItem closeHref={listHref("/todos", filters)} noun="to-do" />
        ) : null}
        {editing === EDIT_COLUMNS ? (
          <BoardColumnsEditor
            answer={answer}
            columns={board.columns}
            filters={filters}
            source={board.source}
          />
        ) : null}
      </ApplicationShell>
    </Mentions.Provider>
  );
}
