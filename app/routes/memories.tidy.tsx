import { data, Link, useFetcher } from "react-router";
import { ViaFetcher } from "~/components/editable";
import { ItemList } from "~/components/item-list";
import { ApplicationShell, Empty, Pill } from "~/components/ui";
import { Button } from "~/components/ui/button";
import type {
  DriftMergeView,
  DriftRunView,
  OwnerQuestion,
} from "~/concepts/drift";
import { itemPath } from "~/concepts/item-path";
import {
  requireConsoleActor,
  requireSameOriginAction,
} from "~/console/context.server";
import { waitingQuestions } from "~/console/memory-sections.server";
import { MemorySections } from "~/features/memories/sections";
import type { Route } from "./+types/memories.tidy";

/**
 * Drift hygiene's page: what the nightly pass folded, each with Undo in its
 * row, and the rare question it could not settle alone.
 * docs/design/drift-hygiene.md.
 */
export async function loader({ context, request }: Route.LoaderArgs) {
  const actor = await requireConsoleActor(context, request);
  const tidy = await actor.store.tidy.read();
  return {
    ...tidy,
    waiting: await waitingQuestions(actor.store),
  };
}

const INTENTS = ["undo", "redo", "accept", "decline"] as const;
type Intent = (typeof INTENTS)[number];

export async function action({ context, request }: Route.ActionArgs) {
  requireSameOriginAction(request);
  const actor = await requireConsoleActor(context, request);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "") as Intent;
  const id = String(form.get("id") ?? "");
  if (!INTENTS.includes(intent) || id === "")
    return data({ error: "Nothing to do." }, { status: 400 });
  if (intent === "accept" || intent === "decline") {
    const answered = await actor.store.tidy.answer(id, intent);
    return answered.ok
      ? { ok: true as const }
      : data(
          { error: "That question was already answered or has expired." },
          { status: 409 },
        );
  }
  const done =
    intent === "undo"
      ? await actor.store.tidy.undo(id)
      : await actor.store.tidy.redo(id);
  return done
    ? { ok: true as const }
    : data({ error: "That merge no longer exists." }, { status: 404 });
}

const day = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
const time = (seconds: number) =>
  new Date(seconds * 1000).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });
const longDay = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
const items = (n: number) => `${n} item${n === 1 ? "" : "s"}`;

export default function Tidy({ loaderData }: Route.ComponentProps) {
  const { merges, questions, lastRun, waiting } = loaderData;
  return (
    <ApplicationShell
      title="Memories"
      lede="Each night, spellings of one project or tag fold into the one used most, across memories, to-dos and sources. Undo puts a merge back and keeps the two apart from then on."
      sections={
        <MemorySections
          current="tidy"
          questions={questions.length}
          waiting={waiting}
        />
      }
    >
      <RunStatus run={lastRun} />
      {questions.length > 0 ? (
        <section aria-labelledby="tidy-questions" className="grid gap-3">
          <h2 className="eyebrow" id="tidy-questions">
            Questions
          </h2>
          <ItemList label="Questions">
            {questions.map((question) => (
              <QuestionRow key={question.id} question={question} />
            ))}
          </ItemList>
        </section>
      ) : null}
      <section aria-labelledby="tidy-merges" className="grid gap-3">
        <h2 className="eyebrow" id="tidy-merges">
          Merged
        </h2>
        {merges.length === 0 ? (
          <Empty>Nothing merged yet.</Empty>
        ) : (
          <ItemList label="Merged spellings">
            {merges.map((merge) => (
              <MergeRow key={merge.id} merge={merge} />
            ))}
          </ItemList>
        )}
      </section>
      <LeftAlone run={lastRun} />
    </ApplicationShell>
  );
}

/** When the last pass ran and what it did; a failed one says so first. */
function RunStatus({ run }: { run: DriftRunView | null }) {
  if (run === null)
    return (
      <p className="text-sm text-muted-foreground" data-run-state="none">
        No nightly pass has run yet. It runs at 04:00 UTC.
      </p>
    );
  if (run.state === "failed")
    return (
      <p
        className="text-sm text-destructive"
        data-run-state="failed"
        role="alert"
      >
        The pass on {day(run.startedAt)} at {time(run.startedAt)} UTC stopped:{" "}
        {run.error ?? "no error was recorded"}. The merges below still stand;
        the next pass runs at 04:00 UTC.
      </p>
    );
  if (run.state === "running")
    return (
      <p className="text-sm text-muted-foreground" data-run-state="running">
        A pass started {day(run.startedAt)} at {time(run.startedAt)} UTC and has
        not finished.
      </p>
    );
  const merged = run.report.merges ?? 0;
  const subjects = run.report.subjects ?? 0;
  const parts = [
    merged === 0
      ? "nothing to fold"
      : `${merged} spelling${merged === 1 ? "" : "s"} folded in ${items(run.report.items ?? 0)}`,
    subjects > 0
      ? `${subjects} duplicate subject${subjects === 1 ? "" : "s"} joined`
      : null,
    run.report.deferred
      ? `${run.report.deferred} left for the next night`
      : null,
  ].filter(Boolean);
  return (
    <p className="text-sm text-muted-foreground" data-run-state="done">
      Last pass {day(run.startedAt)} at {time(run.startedAt)} UTC:{" "}
      {parts.join(", ")}.
    </p>
  );
}

function facetLabel(merge: DriftMergeView) {
  return merge.facet === "subject" ? "subject" : merge.facet;
}

const REASONS: Record<string, string> = {
  case: "letter case",
  separator: "spaces and separators",
  plural: "plural, you said merge",
  prefix: "longer name, you said merge",
  duplicate: "same subject saved twice",
};

/**
 * One merge. Undo is in the row and turns into Merge again in the same
 * place, so the reversal is the control that did it (P12); the row keeps its
 * place, because the list is ordered by when the merge was made (P4).
 */
function MergeRow({ merge }: { merge: DriftMergeView }) {
  const fetcher = useFetcher<typeof action>();
  const pending = fetcher.formData?.get("intent");
  const undone =
    pending === "undo" ? true : pending === "redo" ? false : merge.undone;
  const error =
    fetcher.data && "error" in fetcher.data ? fetcher.data.error : null;
  return (
    <li
      className="item-row flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3"
      data-merge={merge.id}
      data-undone={undone || undefined}
    >
      <div className="min-w-0 flex-1 basis-56">
        <p
          className={
            undone
              ? "m-0 text-muted-foreground line-through"
              : "m-0 text-foreground"
          }
        >
          <span className="text-muted-foreground">{facetLabel(merge)}</span>{" "}
          <code>{merge.from}</code> → <code>{merge.to}</code>
        </p>
        <p className="m-0 text-xs text-muted-foreground">
          {REASONS[merge.reason] ?? merge.reason} · {items(merge.items)} ·{" "}
          {day(merge.createdAt)}
          {error ? (
            <span className="text-destructive" role="alert">
              {" "}
              · {error}
            </span>
          ) : null}
        </p>
      </div>
      {undone ? <Pill tone="label">Undone</Pill> : null}
      <fetcher.Form method="post" preventScrollReset>
        <ViaFetcher />
        <input name="id" type="hidden" value={merge.id} />
        <Button
          name="intent"
          size="sm"
          type="submit"
          value={undone ? "redo" : "undo"}
          variant="outline"
        >
          {undone ? "Merge again" : "Undo"}
        </Button>
      </fetcher.Form>
    </li>
  );
}

/**
 * A question with its default stated. Merge is the primary action because
 * a question is only asked when both sides are large enough to matter; Keep
 * both is what happens anyway if nobody answers.
 */
function QuestionRow({ question }: { question: OwnerQuestion }) {
  const fetcher = useFetcher<typeof action>();
  const answered = fetcher.formData?.get("intent");
  const error =
    fetcher.data && "error" in fetcher.data ? fetcher.data.error : null;
  return (
    <li
      className="item-row flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3"
      data-question={question.id}
    >
      <div className="min-w-0 flex-1 basis-56">
        <p className="m-0 text-foreground">{question.text}</p>
        <p className="m-0 text-xs text-muted-foreground">
          {answered === "accept"
            ? "Merging…"
            : answered === "decline"
              ? "Keeping both."
              : `If you do not answer by ${longDay(question.expiresAt)}, both stay as they are. `}
          {answered ? null : (
            <Link to={itemPath(question.todoId) ?? "/todos"}>
              The question's to-do
            </Link>
          )}
          {error ? (
            <span className="text-destructive" role="alert">
              {" "}
              {error}
            </span>
          ) : null}
        </p>
      </div>
      <fetcher.Form className="flex gap-3" method="post" preventScrollReset>
        <ViaFetcher />
        <input name="id" type="hidden" value={question.id} />
        <Button
          disabled={answered !== undefined && answered !== null}
          name="intent"
          size="sm"
          type="submit"
          value="accept"
        >
          Merge
        </Button>
        <Button
          disabled={answered !== undefined && answered !== null}
          name="intent"
          size="sm"
          type="submit"
          value="decline"
          variant="outline"
        >
          Keep both
        </Button>
      </fetcher.Form>
    </li>
  );
}

/** The similar pairs the last pass saw and did not touch, on request. */
function LeftAlone({ run }: { run: DriftRunView | null }) {
  const candidates = run?.report.candidates ?? [];
  if (candidates.length === 0) return null;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-muted-foreground">
        Similar, left alone ({candidates.length})
      </summary>
      <ul className="mt-2 grid gap-1 pl-5 text-muted-foreground">
        {candidates.map((candidate) => (
          <li key={`${candidate.facet}:${candidate.from}:${candidate.to}`}>
            {candidate.facet} <code>{candidate.from}</code> (
            {candidate.fromItems}) and <code>{candidate.to}</code> (
            {candidate.toItems}), {candidate.reason}
          </li>
        ))}
      </ul>
    </details>
  );
}
