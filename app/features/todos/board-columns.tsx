import { type MouseEvent, useEffect, useState } from "react";
import { useFetcher, useNavigate } from "react-router";
import { useHydrated, ViaFetcher } from "~/components/editable";
import { Icon } from "~/components/icon";
import { Modal } from "~/components/modal";
import { Button } from "~/components/ui/button";
import { type BoardColumn } from "~/concepts/board";
import { type ListFilters, listHref } from "~/concepts/list-filters";

/** What `?edit=` says while the column editor is open. */
export const EDIT_COLUMNS = "board.columns";

export type ColumnsAnswer = {
  columnsDraft?: BoardColumn[];
  columnsError?: string;
  columnsSaved?: boolean;
};

/**
 * The board's columns, edited as one value in a modal (P15): a name and a tag
 * per column, which one is Done and which Today, their order, and whether the
 * change is this project's or every board's. Every button posts, so it works
 * without scripts; hydrated, add, remove and reorder change the draft in
 * place and only Save posts.
 */
export function BoardColumnsEditor({
  columns,
  filters,
  answer,
  source,
}: {
  columns: BoardColumn[];
  filters: ListFilters;
  answer: ColumnsAnswer | undefined;
  source: "project" | "default" | "builtin";
}) {
  const hydrated = useHydrated();
  const navigate = useNavigate();
  const fetcher = useFetcher<ColumnsAnswer>();
  const reply = fetcher.data ?? answer;
  const [draft, setDraft] = useState<BoardColumn[]>(
    () => answer?.columnsDraft ?? columns,
  );
  const close = listHref("/todos", filters);
  const here = listHref("/todos", filters, { edit: EDIT_COLUMNS });
  useEffect(() => {
    if (fetcher.state === "idle" && fetcher.data?.columnsSaved)
      navigate(close, { replace: true, preventScrollReset: true });
  }, [fetcher.state, fetcher.data, navigate, close]);

  const local =
    (op: (rows: BoardColumn[]) => BoardColumn[]) =>
    (event: MouseEvent<HTMLButtonElement>) => {
      if (!hydrated) return;
      event.preventDefault();
      setDraft((rows) => op(rows));
    };
  const edit = (index: number, change: Partial<BoardColumn>) =>
    setDraft((rows) =>
      rows.map((row, at) => (at === index ? { ...row, ...change } : row)),
    );
  const pending = fetcher.state !== "idle";
  return (
    <Modal
      closeHref={close}
      onClose={() =>
        navigate(close, { replace: true, preventScrollReset: true })
      }
      open
      size="wide"
      title="Board columns"
    >
      <fetcher.Form action={here} className="board-columns-form" method="post">
        <ViaFetcher />
        <input name="intent" type="hidden" value="board-columns" />
        <p className="muted">
          A card sits in the first column, left to right, whose tag it carries.
          The column with no tag holds the rest. Done holds to-dos completed in
          the last 14 days, and a card dropped there is completed. Agents list
          the Today column first.
        </p>
        <table className="board-columns-table">
          <thead>
            <tr>
              <th scope="col">Column</th>
              <th scope="col">Tag</th>
              <th scope="col">Done</th>
              <th scope="col">Today</th>
              <th scope="col">
                <span className="sr-only">Order and remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {draft.map((column, index) => (
              <tr key={index}>
                <td>
                  <input
                    aria-label={`Column ${index + 1} name`}
                    maxLength={60}
                    name="name"
                    onChange={(event) =>
                      edit(index, { name: event.target.value })
                    }
                    required
                    value={column.name}
                  />
                </td>
                <td>
                  <input
                    aria-label={`Column ${index + 1} tag`}
                    maxLength={100}
                    name="tag"
                    onChange={(event) =>
                      edit(index, { tag: event.target.value || null })
                    }
                    placeholder={column.done ? "none" : "no tag: the rest"}
                    value={column.tag ?? ""}
                  />
                </td>
                <td>
                  <input
                    aria-label={`Column ${index + 1} holds done to-dos`}
                    checked={Boolean(column.done)}
                    name="done"
                    onChange={() =>
                      setDraft((rows) =>
                        rows.map((row, at) => ({ ...row, done: at === index })),
                      )
                    }
                    type="radio"
                    value={index}
                  />
                </td>
                <td>
                  <input
                    aria-label={`Column ${index + 1} is Today`}
                    checked={Boolean(column.today)}
                    name="today"
                    onChange={() =>
                      setDraft((rows) =>
                        rows.map((row, at) => ({
                          ...row,
                          today: at === index,
                        })),
                      )
                    }
                    type="radio"
                    value={index}
                  />
                </td>
                <td className="board-columns-ops">
                  <Button
                    size="icon-xs"
                    variant="outline"
                    aria-label={`Move ${column.name || `column ${index + 1}`} left`}
                    disabled={index === 0}
                    name="op"
                    onClick={local((rows) => swap(rows, index, index - 1))}
                    type="submit"
                    value={`up:${index}`}
                  >
                    <span className="board-columns-left">
                      <Icon name="expand" size={14} />
                    </span>
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="outline"
                    aria-label={`Move ${column.name || `column ${index + 1}`} right`}
                    disabled={index === draft.length - 1}
                    name="op"
                    onClick={local((rows) => swap(rows, index, index + 1))}
                    type="submit"
                    value={`down:${index}`}
                  >
                    <Icon name="expand" size={14} />
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="outline"
                    aria-label={`Remove ${column.name || `column ${index + 1}`}`}
                    disabled={draft.length === 1}
                    name="op"
                    onClick={local((rows) =>
                      rows.filter((_, at) => at !== index),
                    )}
                    type="submit"
                    value={`remove:${index}`}
                  >
                    <Icon name="remove" size={14} />
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div>
          <Button
            name="op"
            onClick={local((rows) => [...rows, { name: "", tag: null }])}
            size="sm"
            type="submit"
            value="add"
            variant="outline"
          >
            <Icon name="add" size={14} /> Add column
          </Button>
        </div>
        {filters.project ? (
          <label className="board-columns-scope">
            <input
              defaultChecked={source === "project"}
              name="scope"
              type="checkbox"
              value="project"
            />
            Only for {filters.project}; other boards keep their columns
          </label>
        ) : null}
        {reply?.columnsError ? (
          <p className="field-error" role="alert">
            {reply.columnsError}
          </p>
        ) : null}
        <div className="board-columns-actions">
          <Button disabled={pending} name="op" type="submit" value="save">
            {pending ? "Saving" : "Save columns"}
          </Button>
          <Button name="op" type="submit" value="reset" variant="outline">
            Reset to the default six
          </Button>
        </div>
      </fetcher.Form>
    </Modal>
  );
}

function swap(rows: BoardColumn[], from: number, to: number) {
  if (to < 0 || to >= rows.length) return rows;
  const next = [...rows];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}
