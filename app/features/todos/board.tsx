import {
  type FormEvent,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { Form, Link, useFetcher, useNavigate } from "react-router";
import { useHydrated, ViaFetcher } from "~/components/editable";
import { Icon, type IconName } from "~/components/icon";
import { Pill, ProjectChip } from "~/components/ui";
import {
  KanbanBoard,
  KanbanCard,
  KanbanCards,
  KanbanHeader,
  KanbanProvider,
  useKanbanHandle,
} from "~/components/ui/kanban";
import {
  type BoardCard,
  type BoardColumn,
  type BoardView,
  COLUMN_PREFIX,
  catchAllIndex,
  columnIndexOf,
  DONE_WINDOW_DAYS,
  doneIndex,
} from "~/concepts/board";
import { type ListFilters, listHref, withTag } from "~/concepts/list-filters";
import { taskProgress } from "~/concepts/task-list";
import { projectHref } from "./urls";

type Item = {
  id: string;
  name: string;
  column: string;
  card: BoardCard;
};

const columnKey = (index: number) => `column-${index}`;
const indexOfKey = (key: string) => Number(key.slice("column-".length));

/** Cards a drag can move: done ones and states the board does not know stay put. */
const movable = (card: { state: string }) =>
  card.state === "pending" ||
  card.state === "claimed" ||
  card.state === "blocked";

function toItems(view: BoardView): Item[] {
  // The loader orders by rank (Done by completion); grouping keeps that order.
  const grouped = view.columns.map(() => [] as Item[]);
  for (const card of view.cards) {
    const index = columnIndexOf(card, view.columns);
    if (index < 0) continue;
    grouped[index].push({
      id: card.id,
      name: card.title,
      column: columnKey(index),
      card,
    });
  }
  return grouped.flat();
}

/** A pending move, as the form posts it. */
type Move = {
  id: string;
  title: string;
  target: "done" | "column";
  column: string;
  position: "top" | "bottom" | "between";
  before?: string;
  after?: string;
  order?: string[];
};

export function TodoBoard({
  view,
  filters,
  opened,
  editing,
  error,
}: {
  view: BoardView;
  filters: ListFilters;
  opened: string | undefined;
  editing: string | undefined;
  /** A refusal from the menu's document post, with scripting off. */
  error?: string;
}) {
  const hydrated = useHydrated();
  const back = listHref("/todos", filters);
  const [items, setItems] = useState(() => toItems(view));
  const latest = useRef(items);
  const before = useRef<Item[] | null>(null);
  const show = useCallback((next: Item[]) => {
    latest.current = next;
    setItems(next);
  }, []);
  const [notice, setNotice] = useState<string | null>(
    error ? `Could not move that card: ${error}` : null,
  );
  const [announcement, setAnnouncement] = useState("");

  // Moves post one at a time through one fetcher, so they land in the order
  // they were made; the board repaints on the drop and waits for none (P11).
  const mover = useFetcher<{ boardError?: string; id?: string }>();
  const queue = useRef<Move[]>([]);
  const inFlight = useRef<Move | null>(null);
  const snapshot = useRef<Item[] | null>(null);
  // Cards whose move has not landed yet, dimmed until it does.
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());

  const send = useCallback(() => {
    if (inFlight.current || queue.current.length === 0) return;
    const move = queue.current.shift() as Move;
    inFlight.current = move;
    const form = new FormData();
    form.set("intent", "board-move");
    form.set("via", "fetcher");
    form.set("id", move.id);
    form.set("target", move.target);
    form.set("column", move.column);
    form.set("position", move.position);
    if (move.before) form.set("before", move.before);
    if (move.after) form.set("after", move.after);
    if (move.order) form.set("order", move.order.join(","));
    mover.submit(form, {
      action: back,
      method: "post",
      preventScrollReset: true,
    });
  }, [back, mover]);

  // A move landed: say why if it was refused, then send the next one.
  useEffect(() => {
    if (mover.state !== "idle" || inFlight.current === null) return;
    const move = inFlight.current;
    inFlight.current = null;
    setPending((ids) => {
      const next = new Set(ids);
      next.delete(move.id);
      return next;
    });
    if (mover.data?.boardError) {
      setNotice(`Could not move “${move.title}”: ${mover.data.boardError}`);
      queue.current = [];
      setPending(new Set());
      if (snapshot.current) show(snapshot.current);
    } else {
      setNotice(null);
    }
    if (queue.current.length === 0) snapshot.current = null;
    send();
  }, [mover.state, mover.data, send, show]);

  // The loader's order replaces the local one only once nothing is pending,
  // so a revalidation never pulls a card back under the pointer (P4).
  useEffect(() => {
    if (inFlight.current || queue.current.length) return;
    show(toItems(view));
  }, [view, show]);

  const enqueue = (move: Move, previous: Item[]) => {
    if (snapshot.current === null) snapshot.current = previous;
    setPending((ids) => new Set(ids).add(move.id));
    queue.current.push(move);
    send();
  };

  const columnOf = (key: string) => view.columns[indexOfKey(key)];

  /** Where `id` sits in `next`, as the move that puts it there. */
  const moveFor = (id: string, previous: Item[], next: Item[]): Move | null => {
    const was = previous.find((item) => item.id === id);
    const now = next.find((item) => item.id === id);
    if (!was || !now) return null;
    const ids = next
      .filter((item) => item.column === now.column)
      .map((item) => item.id);
    const old = previous
      .filter((item) => item.column === was.column)
      .map((item) => item.id);
    if (was.column === now.column && ids.join() === old.join()) return null;
    const column = columnOf(now.column);
    if (column.done) {
      return {
        id,
        title: now.name,
        target: "done",
        column: "",
        position: "top",
      };
    }
    const at = ids.indexOf(id);
    return {
      id,
      title: now.name,
      target: "column",
      column: column.tag ?? "",
      position: "between",
      before: ids[at - 1],
      after: ids[at + 1],
      order: ids,
    };
  };

  const onDragStart = () => {
    before.current = latest.current;
  };
  const onDragEnd = (event: { active: { id: string | number } }) => {
    const previous = before.current;
    before.current = null;
    // The provider hands over the final order right after this returns.
    if (previous)
      queueMicrotask(() => {
        const id = String(event.active.id);
        let next = latest.current;
        const moved = next.find((item) => item.id === id);
        // A card dropped on Done goes to its top: Done is completion order.
        if (moved && columnOf(moved.column).done) {
          next = [...next.filter((item) => item.column !== moved.column)];
          const done = latest.current.filter(
            (item) => item.column === moved.column && item.id !== id,
          );
          next.push(
            { ...moved, card: { ...moved.card, state: "done" } },
            ...done,
          );
          show(next);
        }
        const move = moveFor(id, previous, next);
        if (move) {
          enqueue(move, previous);
          setAnnouncement(
            `${moved?.name} moved to ${moved ? columnOf(moved.column).name : ""}.`,
          );
        }
      });
  };
  const onDragCancel = () => {
    // Escape mid-drag: the provider moved the card between columns as it
    // hovered; put it back and write nothing.
    if (before.current) show(before.current);
    before.current = null;
  };

  /** A Move menu choice, painted now and posted after. */
  const menuMove = (
    item: Item,
    targetIndex: number,
    position: "top" | "bottom",
  ) => {
    const previous = latest.current;
    const target = view.columns[targetIndex];
    const key = columnKey(targetIndex);
    const rest = previous.filter((one) => one.id !== item.id);
    const reopen = item.card.state === "done" && !target.done;
    const moved: Item = {
      ...item,
      column: key,
      card: {
        ...item.card,
        state: target.done ? "done" : reopen ? "pending" : item.card.state,
      },
    };
    const inColumn = rest.flatMap((one, index) =>
      one.column === key ? [index] : [],
    );
    const at =
      target.done || position === "top"
        ? (inColumn[0] ?? insertionPoint(rest, targetIndex))
        : inColumn.length
          ? inColumn[inColumn.length - 1] + 1
          : insertionPoint(rest, targetIndex);
    const next = [...rest.slice(0, at), moved, ...rest.slice(at)];
    show(next);
    enqueue(
      {
        id: item.id,
        title: item.name,
        target: target.done ? "done" : "column",
        column: target.tag ?? "",
        position,
      },
      previous,
    );
    setAnnouncement(`${item.name} moved to ${target.name}.`);
  };

  const counts = view.columns.map(
    (_, index) =>
      items.filter((item) => item.column === columnKey(index)).length,
  );
  const columns = view.columns.map((column, index) => ({
    id: columnKey(index),
    name: column.name,
  }));
  const spansProjects = !filters.project;

  return (
    <div className="board-wrap" data-tag-size="compact">
      {view.unreadable ? (
        <p className="board-notice" role="status">
          This board's saved columns could not be read; it shows the default six
          until they are saved again.
        </p>
      ) : null}
      {notice ? (
        <p className="board-notice is-error" role="alert">
          {notice}
        </p>
      ) : null}
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {view.left > 0 ? (
        <p className="board-notice" role="status">
          The board shows the first {view.cards.length} to-dos; {view.left} more
          match these filters.{" "}
          <Link to={listHref("/todos", { ...filters, view: undefined })}>
            Open the list
          </Link>
        </p>
      ) : null}
      {/* Below 48rem one column shows at a time; these jump between them. */}
      <nav aria-label="Columns" className="board-jump">
        {view.columns.map((column, index) => (
          <a
            href={`#board-column-${index}`}
            key={columnKey(index)}
            onClick={(event) => {
              // A fragment scrolls a sideways box only until the column
              // shows; this brings it to the start, where the snap holds it.
              const target = (
                globalThis as unknown as {
                  document: {
                    querySelector(selector: string): {
                      scrollIntoView(options: object): void;
                    } | null;
                  };
                }
              ).document.querySelector(`[data-column-index="${index}"]`);
              if (!target) return;
              event.preventDefault();
              target.scrollIntoView({ block: "nearest", inline: "start" });
            }}
          >
            {column.name} <span className="board-count">{counts[index]}</span>
          </a>
        ))}
      </nav>
      <div className="board-scroll">
        <KanbanProvider
          className="board"
          columns={columns}
          data={items}
          id="todo-board"
          onDataChange={show}
          onDragCancel={onDragCancel}
          onDragEnd={onDragEnd}
          onDragStart={onDragStart}
          overlay={(item) => (
            <div
              aria-hidden="true"
              className={`${cardClass(item, opened)} is-overlay`}
            >
              <BoardCardBody
                back={back}
                columns={view.columns}
                filters={filters}
                hydrated={hydrated}
                item={item}
                onMove={menuMove}
                spansProjects={spansProjects}
              />
            </div>
          )}
        >
          {(column) => {
            const index = indexOfKey(column.id);
            const config = view.columns[index];
            return (
              <KanbanBoard
                aria-labelledby={`board-column-${index}-name`}
                className={`board-column${config.done ? " is-done-column" : ""}`}
                id={column.id}
                key={column.id}
                data-column={config.tag ?? ""}
                data-column-index={index}
              >
                <KanbanHeader className="board-column-head">
                  <h2 id={`board-column-${index}-name`}>
                    <span
                      className="board-anchor"
                      id={`board-column-${index}`}
                    />
                    {config.name}
                  </h2>
                  <span
                    className="board-count"
                    title={`${counts[index]} to-dos`}
                  >
                    {counts[index]}
                  </span>
                </KanbanHeader>
                <KanbanCards<Item>
                  as="ul"
                  className="board-cards"
                  id={column.id}
                >
                  {(item) => (
                    <KanbanCard<Item>
                      as="li"
                      className={`${cardClass(item, opened)}${pending.has(item.id) ? " is-pending" : ""}`}
                      disabled={!movable(item.card)}
                      key={item.id}
                      {...item}
                    >
                      <BoardCardBody
                        back={back}
                        columns={view.columns}
                        filters={filters}
                        hydrated={hydrated}
                        item={item}
                        onMove={menuMove}
                        spansProjects={spansProjects}
                      />
                    </KanbanCard>
                  )}
                </KanbanCards>
                <ColumnFoot
                  column={config}
                  editing={editing}
                  filters={filters}
                  index={index}
                  canceled={config.done ? view.canceled : 0}
                  olderDone={config.done ? view.olderDone : 0}
                />
              </KanbanBoard>
            );
          }}
        </KanbanProvider>
      </div>
    </div>
  );
}

/** Where a card lands in an empty column: after every card of the columns before it. */
function insertionPoint(rest: Item[], targetIndex: number): number {
  let at = 0;
  rest.forEach((item, index) => {
    if (indexOfKey(item.column) < targetIndex) at = index + 1;
  });
  return at;
}

function cardClass(item: Item, opened: string | undefined) {
  const { state } = item.card;
  return [
    "board-card",
    state === "done" ? "is-done" : "",
    state === "blocked" ? "is-blocked" : "",
    state === "failed" ? "is-failed" : "",
    state === "claimed" ? "is-claimed" : "",
    item.id === opened ? "is-open" : "",
    movable(item.card) ? "" : "is-locked",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * A press or key on a control inside a card never starts a drag: dnd-kit
 * listens on the card for pointer and key events, and React bubbles them.
 */
const stop = (event: SyntheticEvent) => event.stopPropagation();
const guard = { onMouseDown: stop, onTouchStart: stop, onKeyDown: stop };

const MAX_TAGS = 3;

/**
 * The column a done card reopens in: the first open column its tags name,
 * else the catch-all, as if it had never been completed. -1 when the board
 * has neither.
 */
function reopenIndexOf(card: BoardCard, columns: BoardColumn[]): number {
  const found = columns.findIndex(
    (column) =>
      !column.done &&
      column.tag !== null &&
      card.tags.some((tag) => tag.toLowerCase() === column.tag?.toLowerCase()),
  );
  return found === -1 ? catchAllIndex(columns) : found;
}

/** One icon and its count in the card's footer, with words for a reader. */
function Fact({
  icon,
  count,
  label,
}: {
  icon: IconName;
  count: string;
  label: string;
}) {
  return (
    <span className="board-fact" title={label}>
      <Icon name={icon} size={13} />
      <span aria-hidden="true">{count}</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

function BoardCardBody({
  item,
  columns,
  filters,
  back,
  hydrated,
  onMove,
  spansProjects,
}: {
  item: Item;
  columns: BoardColumn[];
  filters: ListFilters;
  back: string;
  hydrated: boolean;
  onMove: (item: Item, column: number, position: "top" | "bottom") => void;
  spansProjects: boolean;
}) {
  const { card } = item;
  const handle = useKanbanHandle();
  const here = listHref("/todos", filters, { open: card.id });
  const mapped = new Set(
    columns.flatMap((column) => (column.tag ? [column.tag.toLowerCase()] : [])),
  );
  const labels = card.tags.filter(
    (tag) =>
      !mapped.has(tag.toLowerCase()) &&
      !tag.toLowerCase().startsWith(COLUMN_PREFIX),
  );
  const tasks = taskProgress(card.body);
  const known = ["pending", "claimed", "blocked", "done", "failed"].includes(
    card.state,
  );
  return (
    <>
      <CheckCircle
        back={back}
        columns={columns}
        hydrated={hydrated}
        item={item}
        onMove={onMove}
      />
      <h3 className="board-card-title">
        {/* The card is the link to its pane (P13); Space on it picks the
            card up for a keyboard move, Enter opens it. */}
        <Link
          {...handle.attributes}
          className="board-card-open"
          draggable={false}
          preventScrollReset
          ref={handle.ref}
          replace
          title={card.title}
          to={here}
        >
          {card.title}
        </Link>
      </h3>
      <MoveMenu
        back={back}
        columns={columns}
        filters={filters}
        hydrated={hydrated}
        item={item}
        onMove={onMove}
      />
      {card.state === "blocked" && card.blockedOn ? (
        <p className="board-blocked" title={`Blocked on ${card.blockedOn}`}>
          <Icon name="alert" size={13} />
          <span>Blocked on {card.blockedOn}</span>
        </p>
      ) : null}
      {card.state === "failed" ? (
        <p
          className="board-blocked"
          title="Failed. Open it to reopen or cancel it."
        >
          <Icon name="alert" size={13} />
          <span>Failed</span>
        </p>
      ) : null}
      <div className="board-card-facts" {...guard}>
        {spansProjects && card.project ? (
          <ProjectChip
            href={projectHref(filters, card.project)}
            preventScrollReset
            project={card.project}
          />
        ) : null}
        {card.state === "claimed" ? (
          <span className="board-claim" title={card.leaseHolder ?? "claimed"}>
            <Icon label="Claimed" name="claimed" size={13} />
            <span>
              {card.sourceSessionName && card.leaseHolder === card.sourceAgent
                ? card.sourceSessionName
                : "claimed"}
            </span>
          </span>
        ) : null}
        {!known ? <Pill tone="label">{card.state}</Pill> : null}
        {tasks.total > 0 ? (
          <Fact
            count={`${tasks.done}/${tasks.total}`}
            icon="todos"
            label={`${tasks.done} of ${tasks.total} sub-tasks done`}
          />
        ) : null}
        {card.updates > 0 ? (
          <Fact
            count={String(card.updates)}
            icon="updates"
            label={plural(card.updates, "update", "updates")}
          />
        ) : null}
        {card.files > 0 ? (
          <Fact
            count={String(card.files)}
            icon="attach"
            label={plural(card.files, "file", "files")}
          />
        ) : null}
        {labels.length ? (
          <ul className="tags">
            {labels.slice(0, MAX_TAGS).map((tag) => (
              <li key={tag}>
                <Link
                  className="tag"
                  preventScrollReset
                  to={listHref("/todos", withTag(filters, tag))}
                >
                  {tag}
                </Link>
              </li>
            ))}
            {labels.length > MAX_TAGS ? (
              <li
                className="board-more-tags"
                title={labels.slice(MAX_TAGS).join(", ")}
              >
                +{labels.length - MAX_TAGS}
              </li>
            ) : null}
          </ul>
        ) : null}
      </div>
    </>
  );
}

/**
 * Todoist's circle on the card: an open card completes into Done, a done one
 * reopens in the column its tags name (P12, the same control both ways). It
 * posts the Move menu's own intent, so it works without scripts, and with
 * them it paints through the board's queue like any other move.
 */
function CheckCircle({
  item,
  columns,
  back,
  hydrated,
  onMove,
}: {
  item: Item;
  columns: BoardColumn[];
  back: string;
  hydrated: boolean;
  onMove: (item: Item, column: number, position: "top" | "bottom") => void;
}) {
  const { card } = item;
  const done = card.state === "done";
  const target = done
    ? reopenIndexOf(card, columns)
    : movable(card)
      ? doneIndex(columns)
      : -1;
  if (target < 0) return <span className="board-check" />;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    if (!hydrated) return;
    event.preventDefault();
    onMove(item, target, "bottom");
  };
  return (
    <Form
      action={back}
      className="board-check"
      method="post"
      onSubmit={submit}
      preventScrollReset
      {...guard}
    >
      <ViaFetcher />
      <input name="intent" type="hidden" value="board-move-menu" />
      <input name="id" type="hidden" value={card.id} />
      <button
        aria-checked={done}
        aria-label={
          done
            ? `Reopen in ${columns[target].name}: ${card.title}`
            : `Complete: ${card.title}`
        }
        className="check-circle"
        name="to"
        role="checkbox"
        title={done ? `Reopen in ${columns[target].name}` : "Complete"}
        type="submit"
        value={`${target}:bottom`}
      >
        <Icon name="check" size={12} />
      </button>
    </Form>
  );
}

/**
 * The card's one action trigger: a disclosure of forms, one button per
 * outcome, so it works without scripts (P11) and with one pointer (WCAG
 * 2.5.7). Hydrated, a choice paints at once and posts through the board's
 * queue.
 */
function MoveMenu({
  item,
  columns,
  filters,
  back,
  hydrated,
  onMove,
}: {
  item: Item;
  columns: BoardColumn[];
  filters: ListFilters;
  back: string;
  hydrated: boolean;
  onMove: (item: Item, column: number, position: "top" | "bottom") => void;
}) {
  const { card } = item;
  const menu = useRef<HTMLDivElement>(null);
  const current = indexOfKey(item.column);
  const done = card.state === "done";
  const menuId = `board-move-${card.id.slice("todo:".length)}`;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    if (!hydrated) return;
    const { submitter } = event.nativeEvent as unknown as {
      submitter: { value: string } | null;
    };
    if (!submitter?.value) return;
    event.preventDefault();
    const [column, position] = submitter.value.split(":");
    (menu.current as unknown as { hidePopover(): void } | null)?.hidePopover();
    onMove(item, Number(column), position === "top" ? "top" : "bottom");
  };
  const ends =
    movable(card) && !columns[current]?.done
      ? [
          { value: `${current}:top`, label: "Top of this column" },
          { value: `${current}:bottom`, label: "Bottom of this column" },
        ]
      : [];
  const others = columns.flatMap((column, index) => {
    if (done && column.done) return [];
    if (!done && !movable(card)) return [];
    if (index === current) return [];
    return [
      {
        value: `${index}:bottom`,
        label: done
          ? `Reopen in ${column.name}`
          : column.done
            ? `Complete (${column.name})`
            : column.name,
      },
    ];
  });
  const choices = [...ends, ...others];
  if (choices.length === 0) return null;
  // A popover sits in the top layer, so a column's scroll box never clips
  // it; the button opens it without scripts, and Escape or a click outside
  // closes it.
  return (
    <>
      <button
        aria-label={`Move ${card.title}`}
        className="board-move"
        data-slot="board-move"
        popoverTarget={menuId}
        title="Move"
        type="button"
        {...guard}
      >
        <Icon name="move" size={16} />
      </button>
      <div
        className="board-move-menu"
        id={menuId}
        popover="auto"
        ref={menu}
        {...guard}
      >
        <Form action={back} method="post" onSubmit={submit} preventScrollReset>
          <ViaFetcher />
          <input name="intent" type="hidden" value="board-move-menu" />
          <input name="id" type="hidden" value={card.id} />
          <p className="board-move-label">Move “{card.title}” to</p>
          {choices.map((choice, at) => (
            <button
              className={
                at === ends.length && at > 0 ? "is-first-column" : undefined
              }
              data-slot="board-move-item"
              key={choice.value}
              name="to"
              type="submit"
              value={choice.value}
            >
              {choice.label}
            </button>
          ))}
        </Form>
      </div>
    </>
  );
}

function ColumnFoot({
  column,
  index,
  filters,
  editing,
  olderDone,
  canceled,
}: {
  column: BoardColumn;
  index: number;
  filters: ListFilters;
  editing: string | undefined;
  olderDone: number;
  canceled: number;
}) {
  const navigate = useNavigate();
  if (column.done) {
    // The named place for what the board leaves out (P5).
    const left = [
      olderDone > 0
        ? `${olderDone} done before the last ${DONE_WINDOW_DAYS} days`
        : null,
      canceled > 0 ? `${canceled} canceled` : null,
    ].filter((part) => part !== null);
    return left.length > 0 ? (
      <p className="board-column-foot">
        <Link
          to={listHref("/todos", {
            ...filters,
            view: undefined,
            showDone: true,
          })}
        >
          {left.join(" · ")}
        </Link>
      </p>
    ) : null;
  }
  const key = `board.add.${index}`;
  const close = listHref("/todos", filters);
  if (editing !== key) {
    return (
      <Link
        className="board-add"
        preventScrollReset
        replace
        to={listHref("/todos", filters, { edit: key })}
      >
        <Icon name="add" size={14} />
        New to-do
      </Link>
    );
  }
  return (
    <Form
      action={close}
      className="board-add-form"
      method="post"
      preventScrollReset
    >
      <input name="intent" type="hidden" value="create" />
      <input name="column_tag" type="hidden" value={column.tag ?? ""} />
      <input name="board_add" type="hidden" value={key} />
      <label className="sr-only" htmlFor={`board-add-${index}`}>
        New to-do in {column.name}
      </label>
      <input
        autoFocus
        id={`board-add-${index}`}
        maxLength={500}
        name="text"
        onKeyDown={(event) => {
          if (event.key === "Escape")
            navigate(close, { replace: true, preventScrollReset: true });
        }}
        placeholder={`New to-do in ${column.name}`}
        required
      />
      <div className="board-add-actions">
        <button className="btn btn-primary" type="submit">
          Add
        </button>
        <Link preventScrollReset replace to={close}>
          Cancel
        </Link>
      </div>
    </Form>
  );
}
