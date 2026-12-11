import { Link } from "react-router";
import { ItemList, ItemRow } from "~/components/item-list";
import { ListToolbar, SortMenu } from "~/components/list-toolbar";
import { ApplicationShell, Empty, ProjectChip } from "~/components/ui";
import { type DocListRow, docCursor } from "~/concepts/docs";
import {
  filtersFromRequest,
  type ListFilters,
  listHref,
} from "~/concepts/list-filters";
import { requireConsoleActor } from "~/console/context.server";
import { search } from "~/search/query";
import type { Route } from "./+types/docs";

const PATH = "/docs";

/**
 * Docs, ADR-0029 "Interaction contract": what is waiting on the owner
 * first, read once per load, then every doc newest first, thirty a page,
 * so a doc does not move while the owner works down the list (P4).
 */
export async function loader({ context, request }: Route.LoaderArgs) {
  const actor = await requireConsoleActor(context, request);
  const filters = filtersFromRequest(request);
  const params = new URL(request.url).searchParams;
  const archived = params.get("archived") === "1";
  const sort = filters.sort === "updated" ? "updated" : "created";
  const ids = filters.query
    ? (
        await search(actor.env, {
          query: filters.query,
          userId: actor.user.userId,
          concepts: ["doc"],
          project: filters.project,
          tags: filters.tags,
          limit: 100,
        })
      ).map((hit) => hit.conceptId)
    : undefined;
  const filtered = Boolean(
    filters.query || filters.project || filters.tags?.length || archived,
  );
  const after = params.get("after") ?? undefined;
  const [waiting, page] = await Promise.all([
    filtered || after ? Promise.resolve([]) : actor.store.docs.waiting(),
    actor.store.docs.list({
      archived,
      sort,
      project: filters.project,
      tags: filters.tags,
      ids,
      after,
    }),
  ]);
  return {
    filters,
    archived,
    sort,
    after: after ?? null,
    waiting,
    rows: page.rows,
    next: page.next,
    filtered,
  };
}

export default function Docs({ loaderData }: Route.ComponentProps) {
  const { filters, archived, sort, waiting, rows, next, after, filtered } =
    loaderData;
  const extra = { archived: archived ? "1" : undefined };
  const here = (change: Partial<ListFilters>, more = {}) =>
    listHref(
      PATH,
      { ...filters, page: undefined, ...change },
      {
        ...extra,
        ...more,
      },
    );
  return (
    <ApplicationShell
      title="Docs"
      lede="Plans and specs agents write for you to read, comment on and hand to the next session."
    >
      <ListToolbar
        extra={extra}
        facets={
          <Link
            aria-pressed={archived}
            className="facet-link"
            to={listHref(
              PATH,
              { ...filters, page: undefined },
              {
                archived: archived ? undefined : "1",
              },
            )}
          >
            {archived ? "Archived ✓" : "Archived"}
          </Link>
        }
        facetsActive={archived}
        filters={filters}
        path={PATH}
      >
        <SortMenu
          label="Sort docs"
          options={[
            {
              label: "Newest",
              href: here({ sort: undefined }),
              current: sort === "created",
            },
            {
              label: "Recently updated",
              href: here({ sort: "updated" }),
              current: sort === "updated",
            },
          ]}
        />
      </ListToolbar>
      {waiting.length ? (
        <section aria-labelledby="docs-waiting" className="grid gap-3">
          <h2 className="eyebrow m-0" id="docs-waiting">
            Waiting on you
          </h2>
          <DocRows label="Waiting on you" rows={waiting} filters={filters} />
        </section>
      ) : null}
      <section aria-labelledby="docs-all" className="grid gap-3">
        {waiting.length ? (
          <h2 className="eyebrow m-0" id="docs-all">
            {archived ? "Archived docs" : "All docs"}
          </h2>
        ) : null}
        {rows.length ? (
          <DocRows
            label={archived ? "Archived docs" : "All docs"}
            rows={rows}
            filters={filters}
          />
        ) : (
          <Empty>
            {filtered
              ? "No docs match. Change the filters or reset them."
              : after
                ? "No more docs."
                : "No docs yet. Ask an agent to write one with the doc skill."}
          </Empty>
        )}
        {after || next ? (
          <nav aria-label="Doc pages" className="flex gap-4 text-sm">
            {after ? <Link to={here({})}>Newest</Link> : null}
            {next ? <Link to={here({}, { after: next })}>Older</Link> : null}
          </nav>
        ) : null}
      </section>
    </ApplicationShell>
  );
}

function DocRows({
  label,
  rows,
  filters,
}: {
  label: string;
  rows: DocListRow[];
  filters: ListFilters;
}) {
  return (
    <ItemList className="doc-list" label={label}>
      {rows.map((doc) => (
        <ItemRow
          href={`/docs/${doc.docId}`}
          key={doc.docId}
          meta={<Waits doc={doc} />}
          muted={doc.archivedAt !== null}
          stacked
          title={doc.title}
          description={
            <span className="doc-row-facts">
              Revision {doc.revision} · Updated {day(doc.updatedAt)}
              {doc.project ? (
                <>
                  {" · "}
                  <ProjectChip
                    href={listHref(PATH, {
                      ...filters,
                      page: undefined,
                      project: doc.project,
                    })}
                    project={doc.project}
                  />
                </>
              ) : null}
            </span>
          }
        />
      ))}
    </ItemList>
  );
}

function Waits({ doc }: { doc: DocListRow }) {
  if (!doc.waitingOnOwner && !doc.waitingOnAgent) return null;
  return (
    <span className="doc-waits">
      {doc.waitingOnOwner ? (
        <span className="doc-wait" data-on="owner">
          {doc.waitingOnOwner} waiting on you
        </span>
      ) : null}
      {doc.waitingOnAgent ? (
        <span className="doc-wait" data-on="agent">
          {doc.waitingOnAgent} waiting on agent
        </span>
      ) : null}
    </span>
  );
}

/** "11 Dec 2026", in UTC so the server's render matches the browser's. */
export function day(seconds: number): string {
  return new Date(seconds * 1000).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

export { docCursor };
