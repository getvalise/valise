/**
 * Kanban from Kibo UI (https://www.kibo-ui.com/components/kanban, registry
 * item `https://www.kibo-ui.com/r/kanban.json`), on dnd-kit. The to-do board
 * (`app/features/todos/board.tsx`, docs/design/board.md) is its one user.
 * Changes from upstream, most of them MeOS's (dumkydewilde/tools PR #114):
 * - No shadcn Card or ScrollArea: a column scrolls in a plain overflow box,
 *   and the board's own CSS draws columns and cards from the tokens.
 * - `KanbanCards` and `KanbanCard` render the element named by `as`, so a
 *   column is a list of cards (`ul` > `li`).
 * - Drag over builds new item objects instead of mutating `item.column`.
 * - Sensors need 6px of movement (mouse) or a 250ms press (touch) before a
 *   drag starts, so a click opens a card and a touch screen still scrolls.
 * - The keyboard sensor moves between sortable items, starts on Space only
 *   (Enter follows the card's link), and starts only from the card's handle:
 *   `useKanbanHandle()` gives a child the ref and description to spread.
 * - `KanbanCard` takes `disabled`, for cards that must stay where they are.
 * - `KanbanBoard` passes other attributes through and marks itself
 *   `is-over` while a card is over it or over one of its cards.
 * - Escape clears the active card and calls `onDragCancel`, so the caller
 *   can undo the column change drag over made; a drop on a column with no
 *   card under it does not move the card to the end of the data.
 * - Announcements name columns, not their ids.
 * - Collision detection keeps the last target for a frame after a card
 *   changes column (dnd-kit's multiple-containers example), so the layout
 *   shift cannot bounce it between two columns.
 * - A column sorts as a vertical list and cards move by translation only:
 *   dnd-kit's default grid strategy and scale stretched a card to the
 *   height of the one whose place it took, and cards differ in height.
 * - The drag overlay is `KanbanProvider`'s `overlay` render prop, not a
 *   tunnel-rat portal each card fills: a card that re-rendered on every
 *   overlay measurement refilled the tunnel and looped until React stopped it
 *   (error #185) once columns were wide enough for the measurement to move.
 */
import type {
  Announcements,
  CollisionDetection,
  DndContextProps,
  DragEndEvent,
  DraggableAttributes,
  DragOverEvent,
  DragStartEvent,
  UniqueIdentifier,
} from "@dnd-kit/core";
import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useDndContext,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  createContext,
  type ElementType,
  type HTMLAttributes,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "~/lib/utils";

export type { DragEndEvent, DragStartEvent } from "@dnd-kit/core";

type KanbanItemProps = {
  id: string;
  name: string;
  column: string;
} & Record<string, unknown>;

type KanbanColumnProps = {
  id: string;
  name: string;
} & Record<string, unknown>;

type KanbanContextProps<
  T extends KanbanItemProps = KanbanItemProps,
  C extends KanbanColumnProps = KanbanColumnProps,
> = {
  columns: C[];
  data: T[];
  activeCardId: string | null;
};

const KanbanContext = createContext<KanbanContextProps>({
  columns: [],
  data: [],
  activeCardId: null,
});

type KanbanHandle = {
  ref: (element: HTMLElement | null) => void;
  attributes: Pick<
    DraggableAttributes,
    "aria-describedby" | "aria-roledescription"
  >;
};

const HandleContext = createContext<KanbanHandle>({
  ref: () => {},
  attributes: {} as KanbanHandle["attributes"],
});

/**
 * What a card's handle spreads: the activator ref, so the keyboard picks the
 * card up only from there, and the description of how to.
 */
export const useKanbanHandle = () => useContext(HandleContext);

export type KanbanBoardProps = Omit<HTMLAttributes<HTMLDivElement>, "id"> & {
  id: string;
  children: ReactNode;
  className?: string;
};

export const KanbanBoard = ({
  id,
  children,
  className,
  ...props
}: KanbanBoardProps) => {
  const { setNodeRef } = useDroppable({ id });
  // Over the column or any card in it: dnd-kit's own isOver is only the former.
  const { over } = useDndContext();
  const { data } = useContext(KanbanContext);
  const overColumn = over
    ? (data.find((item) => item.id === over.id)?.column ?? over.id)
    : null;
  return (
    <section
      className={cn(className, overColumn === id && "is-over")}
      ref={setNodeRef}
      {...props}
    >
      {children}
    </section>
  );
};

export type KanbanCardProps<T extends KanbanItemProps = KanbanItemProps> = T & {
  children?: ReactNode;
  className?: string;
  disabled?: boolean;
  as?: ElementType;
};

export const KanbanCard = <T extends KanbanItemProps = KanbanItemProps>({
  id,
  name,
  children,
  className,
  disabled,
  as: Element = "div",
}: KanbanCardProps<T>) => {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transition,
    transform,
    isDragging,
  } = useSortable({ id, disabled });
  const style = {
    transition,
    transform: CSS.Translate.toString(transform),
  };
  const body = children ?? <p>{name}</p>;
  return (
    <>
      <Element
        className={cn(className, isDragging && "is-dragging")}
        data-card-id={id}
        ref={setNodeRef}
        style={style}
        {...listeners}
      >
        <HandleContext.Provider
          value={{
            ref: setActivatorNodeRef,
            attributes: {
              "aria-describedby": attributes["aria-describedby"],
              "aria-roledescription": attributes["aria-roledescription"],
            },
          }}
        >
          {body}
        </HandleContext.Provider>
      </Element>
    </>
  );
};

export type KanbanCardsProps<T extends KanbanItemProps = KanbanItemProps> =
  Omit<HTMLAttributes<HTMLElement>, "children" | "id"> & {
    children: (item: T) => ReactNode;
    id: string;
    as?: ElementType;
  };

export const KanbanCards = <T extends KanbanItemProps = KanbanItemProps>({
  children,
  className,
  as: Element = "div",
  ...props
}: KanbanCardsProps<T>) => {
  const { data } = useContext(KanbanContext) as KanbanContextProps<T>;
  const filteredData = data.filter((item) => item.column === props.id);
  const items = filteredData.map((item) => item.id);
  return (
    <SortableContext items={items} strategy={verticalListSortingStrategy}>
      <Element className={className} {...props} id={undefined}>
        {filteredData.map(children)}
      </Element>
    </SortableContext>
  );
};

export type KanbanHeaderProps = HTMLAttributes<HTMLDivElement>;

export const KanbanHeader = (props: KanbanHeaderProps) => <div {...props} />;

export type KanbanProviderProps<
  T extends KanbanItemProps = KanbanItemProps,
  C extends KanbanColumnProps = KanbanColumnProps,
> = Omit<DndContextProps, "children"> & {
  children: (column: C) => ReactNode;
  className?: string;
  columns: C[];
  data: T[];
  onDataChange?: (data: T[]) => void;
  onDragStart?: (event: DragStartEvent) => void;
  onDragEnd?: (event: DragEndEvent) => void;
  onDragOver?: (event: DragOverEvent) => void;
  onDragCancel?: () => void;
  /** What the drag overlay shows for the card being dragged. */
  overlay?: (item: T) => ReactNode;
};

// The worker's tsconfig has no DOM lib; effects run only in the browser.
const frames = globalThis as unknown as {
  requestAnimationFrame(callback: () => void): number;
  cancelAnimationFrame(frame: number): void;
};

export const KanbanProvider = <
  T extends KanbanItemProps = KanbanItemProps,
  C extends KanbanColumnProps = KanbanColumnProps,
>({
  children,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragCancel,
  className,
  columns,
  data,
  onDataChange,
  overlay = (item) => <p>{item.name}</p>,
  ...props
}: KanbanProviderProps<T, C>) => {
  const [activeCardId, setActiveCardId] = useState<string | null>(null);
  const active = activeCardId
    ? data.find((item) => item.id === activeCardId)
    : undefined;

  // dnd-kit's multiple-containers guard: right after a card changes column
  // the layout shifts under the pointer, and a fresh collision can name the
  // column it left, which moves it back, and so on until React stops the
  // loop (error #185). Until the next frame, keep the last target.
  const lastOverId = useRef<UniqueIdentifier | null>(null);
  const movedColumn = useRef(false);
  useEffect(() => {
    if (!movedColumn.current) return;
    const frame = frames.requestAnimationFrame(() => {
      movedColumn.current = false;
    });
    return () => frames.cancelAnimationFrame(frame);
  }, [data]);
  const collisionDetection: CollisionDetection = useCallback((args) => {
    if (movedColumn.current && lastOverId.current !== null)
      return [{ id: lastOverId.current }];
    const found = closestCenter(args);
    if (found[0]) lastOverId.current = found[0].id;
    return found;
  }, []);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 250, tolerance: 5 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: {
        start: ["Space"],
        cancel: ["Escape"],
        end: ["Space", "Enter"],
      },
    }),
  );

  const columnName = (id: unknown) =>
    columns.find((column) => column.id === id)?.name;
  const nameOf = (id: unknown) => data.find((item) => item.id === id)?.name;
  const columnOf = (id: unknown) => {
    const item = data.find((one) => one.id === id);
    return item ? item.column : columns.find((one) => one.id === id)?.id;
  };

  const handleDragStart = (event: DragStartEvent) => {
    if (data.some((item) => item.id === event.active.id)) {
      setActiveCardId(event.active.id as string);
    }
    onDragStart?.(event);
  };

  const handleDragOver = (event: DragOverEvent) => {
    const { active, over } = event;
    if (!over) return;
    const activeItem = data.find((item) => item.id === active.id);
    if (!activeItem) return;
    const overItem = data.find((item) => item.id === over.id);
    const overColumn =
      overItem?.column ??
      columns.find((col) => col.id === over.id)?.id ??
      columns[0]?.id;
    if (activeItem.column !== overColumn) {
      movedColumn.current = true;
      const activeIndex = data.findIndex((item) => item.id === active.id);
      const overIndex = data.findIndex((item) => item.id === over.id);
      const moved = data.map((item, index) =>
        index === activeIndex ? { ...item, column: overColumn } : item,
      );
      // Over an empty column there is no card to land beside; stay put in
      // the array, which already groups by column.
      onDataChange?.(
        overIndex === -1 ? moved : arrayMove(moved, activeIndex, overIndex),
      );
    }
    onDragOver?.(event);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveCardId(null);
    movedColumn.current = false;
    lastOverId.current = null;
    onDragEnd?.(event);
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = data.findIndex((item) => item.id === active.id);
    const newIndex = data.findIndex((item) => item.id === over.id);
    if (newIndex === -1) return;
    onDataChange?.(arrayMove(data, oldIndex, newIndex));
  };

  const handleDragCancel = () => {
    setActiveCardId(null);
    movedColumn.current = false;
    lastOverId.current = null;
    onDragCancel?.();
  };

  const announcements: Announcements = {
    onDragStart({ active }) {
      return `Picked up "${nameOf(active.id)}" in ${columnName(columnOf(active.id))}. Arrow keys move it, Space drops it, Escape puts it back.`;
    },
    onDragOver({ active, over }) {
      return over
        ? `"${nameOf(active.id)}" is over ${columnName(columnOf(over.id))}.`
        : `"${nameOf(active.id)}" is not over a column.`;
    },
    onDragEnd({ active, over }) {
      return over
        ? `Dropped "${nameOf(active.id)}" in ${columnName(columnOf(over.id))}.`
        : `"${nameOf(active.id)}" was put back.`;
    },
    onDragCancel({ active }) {
      return `Put "${nameOf(active.id)}" back where it was.`;
    },
  };

  return (
    <KanbanContext.Provider value={{ columns, data, activeCardId }}>
      <DndContext
        accessibility={{
          announcements,
          screenReaderInstructions: {
            draggable:
              "Press Space to pick the card up. Arrow keys move it, Space drops it, Escape puts it back. Enter opens it.",
          },
        }}
        collisionDetection={collisionDetection}
        onDragCancel={handleDragCancel}
        onDragEnd={handleDragEnd}
        onDragOver={handleDragOver}
        onDragStart={handleDragStart}
        sensors={sensors}
        {...props}
      >
        <div className={className}>
          {columns.map((column) => children(column))}
        </div>
        {typeof window !== "undefined" &&
          createPortal(
            <DragOverlay>{active ? overlay(active) : null}</DragOverlay>,
            (
              document as unknown as {
                body: Parameters<typeof createPortal>[1];
              }
            ).body,
          )}
      </DndContext>
    </KanbanContext.Provider>
  );
};
