import { Form, Link } from "react-router";
import { Icon, type IconName } from "~/components/icon";
import { ItemList, ItemRow } from "~/components/item-list";
import { ListToolbar } from "~/components/list-toolbar";
import {
  ApplicationShell,
  Empty,
  ListControls,
  ProjectChip,
} from "~/components/ui";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { authorLabel } from "~/concepts/agent-names";
import { type ListFilters, listHref } from "~/concepts/list-filters";
import {
  groupTrail,
  TRAIL_DAYS,
  TRAIL_LIMIT,
  type TrailConcept,
  timeRange,
  trailHref,
  trailOutcomes,
  trailVerb,
  trailWindow,
} from "~/concepts/trail";
import { requireConsoleActor } from "~/console/context.server";
import { ActivityNav } from "~/features/activity/nav";
import type { Route } from "./+types/activity";

/**
 * What happened while you were away: every write to your own case, newest
 * first, in blocks by the session that made it. Any signed-in person sees
 * their own; the call log, latency and errors stay on the owner's Workbench.
 * ADR-0006, amendment of 2026-10-29.
 */
export async function loader({ context, request }: Route.LoaderArgs) {
  const actor = await requireConsoleActor(context, request);
  const window = trailWindow(new URL(request.url));
  const [trail, vocabulary] = await Promise.all([
    actor.store.activity.trail(window),
    actor.store.vocabulary(),
  ]);
  return {
    window,
    ...trail,
    projects: vocabulary.projects,
    now: Math.floor(Date.now() / 1000),
  };
}

export default function Activity({ loaderData }: Route.ComponentProps) {
  const { window, events, counts, truncated, projects } = loaderData;
  const runs = groupTrail(events);
  const outcomes = trailOutcomes(counts);
  const scope = window.day
    ? `On ${dayLabel(window.day)} (UTC)`
    : `In the last ${TRAIL_DAYS} days`;
  const filters: ListFilters = { project: window.project ?? undefined };
  const day = window.day ?? undefined;
  let lastDay = "";
  return (
    <ApplicationShell
      lede="What changed in your case, newest first, grouped by the session that changed it. Each line links to the item."
      sections={<ActivityNav current="changes" />}
      title="Activity"
    >
      <ListControls>
        <ListToolbar
          extra={{ day }}
          facets={<DayFilter day={day} project={filters.project} />}
          facetsActive={day !== undefined}
          filters={filters}
          path="/activity"
          projects={projects}
          search={false}
        />
      </ListControls>

      <p className="activity-outcomes" data-testid="activity-outcomes">
        {scope}
        {window.project ? `, in ${window.project}` : ""}:{" "}
        {outcomes.length ? outcomes.join(", ") : "nothing changed"}.
      </p>

      {runs.length === 0 ? (
        <Empty>
          Nothing was saved, published or changed in this window. Pick another
          day or project, or reset the filters.
        </Empty>
      ) : (
        <ol className="activity-trail">
          {runs.map((run) => {
            const heading = run.day !== lastDay ? run.day : null;
            lastDay = run.day;
            const { name, client } = authorLabel(run.agent, run.session);
            const first = run.events.at(-1)?.at ?? 0;
            const last = run.events[0]?.at ?? 0;
            return (
              <li key={run.events[0].id}>
                {heading ? (
                  <h2 className="eyebrow activity-day">
                    <Link to={listHref("/activity", filters, { day: heading })}>
                      {dayLabel(heading)}
                    </Link>
                  </h2>
                ) : null}
                <section
                  aria-label={`${name}, ${time(first)} to ${time(last)}`}
                  className="activity-run"
                >
                  <p className="activity-who">
                    <strong title={run.agent ?? undefined}>{name}</strong>
                    {client ? <span className="muted"> · {client}</span> : null}
                    <span className="muted">
                      {" "}
                      · {timeRange(first, last)} UTC · {run.events.length}{" "}
                      {run.events.length === 1 ? "change" : "changes"}
                    </span>
                  </p>
                  <ItemList label={`Changes by ${name}`}>
                    {run.events.map((event) => (
                      <ItemRow
                        className="activity-event"
                        dense
                        description={
                          event.detail ? `· ${event.detail}` : undefined
                        }
                        href={trailHref(event)}
                        key={event.id}
                        lead={trailVerb(event)}
                        media={
                          <Icon
                            label={KIND[event.concept].label}
                            name={KIND[event.concept].icon}
                          />
                        }
                        meta={
                          event.project ? (
                            <ProjectChip
                              href={listHref(
                                "/activity",
                                { project: event.project },
                                { day },
                              )}
                              project={event.project}
                            />
                          ) : undefined
                        }
                        title={event.title}
                      />
                    ))}
                  </ItemList>
                </section>
              </li>
            );
          })}
        </ol>
      )}
      {truncated ? (
        <p className="muted">
          Showing the newest {TRAIL_LIMIT}. Pick a day to see the rest of it.
        </p>
      ) : null}
    </ApplicationShell>
  );
}

/**
 * One UTC day, as its own control beside the project facet: a native date
 * field and the button that applies it, so half a typed date never reloads
 * the page. A GET form, so it works without scripts (P3, P11).
 */
function DayFilter({ day, project }: { day?: string; project?: string }) {
  return (
    <Form
      action="/activity"
      className="flex items-center gap-1"
      // Reset clears the field too, which a kept defaultValue would not.
      key={day ?? ""}
      method="get"
      preventScrollReset
    >
      {project ? <input name="project" type="hidden" value={project} /> : null}
      <Input
        aria-label="Day"
        className="h-8 w-auto"
        defaultValue={day}
        name="day"
        type="date"
      />
      <Button size="sm" className="h-8" type="submit" variant="outline">
        Show day
      </Button>
    </Form>
  );
}

/** Each kind leads its line with the icon the sidebar gives its page. */
const KIND: Record<TrailConcept, { icon: IconName; label: string }> = {
  todo: { icon: "todos", label: "To-do" },
  memory: { icon: "memory", label: "Memory" },
  skill: { icon: "skills", label: "Skill" },
  source: { icon: "link", label: "Source" },
  file: { icon: "file", label: "File" },
};

function dayLabel(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

function time(seconds: number): string {
  return new Date(seconds * 1000).toISOString().slice(11, 16);
}
