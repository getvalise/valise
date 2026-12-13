import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Markdown } from "~/components/markdown";
import { MentionCard } from "~/components/mention";
import { type Measured, Modal } from "~/components/modal";
import { Pill, TagRow } from "~/components/ui";
import { mentionHref, mentionKind } from "~/concepts/mentions";
import type { Inspected } from "~/console/inspect.server";
import { StatusLine } from "~/features/todos/progress-thread";
import { day } from "~/routes/docs";

/**
 * The to-do or memory a doc names, in the pane beside the doc, read-only.
 * ADR-0029, amendment of 2026-12-13. `?open=` names it (P3). The doc's
 * loader supplies it on a first load or a reload; a click after hydration
 * fetches `/inspect` instead, so the doc's loader never runs for it, and
 * the pane opens on the click's frame with the card's title.
 */
export function DocInspector({
  id,
  loaded,
  now,
  closeHref,
  holdTarget,
  titleHint,
}: {
  id: string;
  /** The title the clicked card showed, until the item itself is read. */
  titleHint?: string;
  /** What the doc's loader read for `?open=`, if anything. */
  loaded: Inspected | null;
  now: number;
  closeHref: string;
  holdTarget: () => Measured | null;
}) {
  const navigate = useNavigate();
  const fetched = useInspected(loaded?.id === id ? null : id);
  const item = loaded?.id === id ? loaded : fetched.item;
  const kind = mentionKind(id);
  const noun = kind === "memory" ? "memory" : "to-do";
  const at = id.indexOf("_") + 1;
  // Neither a missing item nor an archived memory has a pane to open.
  const reachable = item?.kind !== "missing" && item?.kind !== "archived";
  const title =
    item && item.kind !== "missing"
      ? item.title
      : (titleHint ??
        `${kind === "memory" ? "Memory" : "To-do"} ${id.slice(at, at + 8)}`);
  const own = (
    <Link className="doc-inspector-open" to={mentionHref(id)}>
      Open in {kind === "memory" ? "Memories" : "To-dos"}
    </Link>
  );

  return (
    <Modal
      closeHref={closeHref}
      headerActions={
        reachable ? <p className="doc-inspector-actions">{own}</p> : null
      }
      holdTarget={holdTarget}
      mobileSheet
      onClose={() =>
        navigate(closeHref, { replace: true, preventScrollReset: true })
      }
      open
      size="pane"
      title={title}
    >
      <div className="doc-inspector grid gap-6 *:m-0" data-inspecting={id}>
        {item === null ? (
          fetched.failed ? (
            <p role="alert">Could not load this {noun}.</p>
          ) : (
            <p className="muted" role="status">
              Loading…
            </p>
          )
        ) : item.kind === "missing" ? (
          <p role="status">
            This {noun} is not in your Valise. It may have been deleted.
          </p>
        ) : item.kind === "archived" ? (
          <p role="status">This memory is archived.</p>
        ) : item.kind === "todo" ? (
          <TodoInspected now={now} todo={item} />
        ) : (
          <MemoryInspected memory={item} />
        )}
      </div>
    </Modal>
  );
}

function TodoInspected({
  todo,
  now,
}: {
  todo: Extract<Inspected, { kind: "todo" }>;
  now: number;
}) {
  return (
    <>
      <div className="grid gap-3 *:m-0">
        <div className="doc-inspector-facts">
          <Pill tone={TONES[todo.state] ?? "label"}>{todo.state}</Pill>
          <TagRow project={todo.project} tags={todo.tags} />
        </div>
        {todo.status ? <StatusLine now={now} updates={[todo.status]} /> : null}
        {todo.state === "blocked" && todo.blockedOn ? (
          <p className="todo-blocked-on">Blocked on {todo.blockedOn}</p>
        ) : null}
      </div>
      {todo.body ? (
        <Markdown>{todo.body}</Markdown>
      ) : (
        <p className="muted">No description.</p>
      )}
      {todo.refs.length ? (
        <section aria-label="Pointers" className="grid gap-2">
          <h3 className="eyebrow m-0">Pointers</h3>
          <ul className="doc-refs">
            {todo.refs.map((ref) => (
              <li key={`${ref.kind}:${ref.value}`}>
                {/^(?:todo:tdo|memory:mem)_/.test(ref.value) ? (
                  <MentionCard id={ref.value} />
                ) : (
                  <>
                    <span className="muted">{ref.kind}</span>{" "}
                    {/^https?:\/\//.test(ref.value) ? (
                      <a href={ref.value} rel="noreferrer" target="_blank">
                        {ref.value}
                      </a>
                    ) : (
                      <code>{ref.value}</code>
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

function MemoryInspected({
  memory,
}: {
  memory: Extract<Inspected, { kind: "memory" }>;
}) {
  return (
    <>
      <div className="grid gap-3 *:m-0">
        <div className="doc-inspector-facts">
          <Pill tone="label">{memory.type}</Pill>
          <TagRow project={memory.project} tags={memory.tags} />
        </div>
        <p className="muted">Updated {day(memory.updatedAt)}</p>
      </div>
      <Markdown>{memory.body}</Markdown>
    </>
  );
}

const TONES: Partial<
  Record<string, "pending" | "claimed" | "blocked" | "done">
> = {
  pending: "pending",
  claimed: "claimed",
  blocked: "blocked",
  done: "done",
};

/**
 * `/inspect` for `id`, once per id. A plain `fetch`, not a fetcher: a
 * fetcher's failed load goes to the route's error boundary, which would
 * replace the doc with an error for a pane beside it.
 */
function useInspected(id: string | null): {
  item: Inspected | null;
  failed: boolean;
} {
  const [state, setState] = useState<{
    id: string;
    item: Inspected | null;
    failed: boolean;
  } | null>(null);
  useEffect(() => {
    if (!id) return;
    let live = true;
    fetch(`/inspect?id=${encodeURIComponent(id)}`, {
      headers: { accept: "application/json" },
    })
      .then((response) => {
        if (!response.ok) throw new Error(String(response.status));
        return response.json() as Promise<{ inspected: Inspected }>;
      })
      .then(
        ({ inspected }) => {
          if (live) setState({ id, item: inspected, failed: false });
        },
        () => {
          if (live) setState({ id, item: null, failed: true });
        },
      );
    return () => {
      live = false;
    };
  }, [id]);
  if (!id || state?.id !== id) return { item: null, failed: false };
  return { item: state.item, failed: state.failed };
}
