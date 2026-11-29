import { Card } from "~/components/ui";
import type { EntryRuns, HookRun, RunOutcome } from "~/concepts/hook-runs";

/**
 * An entry's runs on its review page (ADR-0023, amendment of 2026-11-30):
 * today against the caps, the last week by day, and the last runs. Read
 * only; what a run reported is shown as it was reported.
 */

const RESULT_PREVIEW = 160;

const OUTCOME_WORDS: Record<RunOutcome, string> = {
  ok: "ok",
  failed: "failed",
  timeout: "timed out",
  violation: "changed a tracked file",
};

function usd(value: number): string {
  return value === 0
    ? "$0"
    : value < 0.01
      ? `$${value.toFixed(4)}`
      : `$${value.toFixed(2)}`;
}

function when(seconds: number): string {
  return `${new Date(seconds * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function duration(ms: number): string {
  return ms < 1000
    ? `${ms} ms`
    : ms < 120_000
      ? `${(ms / 1000).toFixed(1)} s`
      : `${Math.round(ms / 60_000)} min`;
}

function Result({ text }: { text: string | null }) {
  if (!text) return <p className="muted">No result reported.</p>;
  if (text.length <= RESULT_PREVIEW)
    return <p className="run-result">{text}</p>;
  return (
    <>
      <p className="run-result">{text.slice(0, RESULT_PREVIEW)}…</p>
      <details>
        <summary>Full result, {text.length} characters</summary>
        <pre className="run-result-full">{text}</pre>
      </details>
    </>
  );
}

function RunItem({ run }: { run: HookRun }) {
  return (
    <li className={run.outcome === "ok" ? "run" : "run run-failed"}>
      <p className="run-where">
        <time dateTime={new Date(run.startedAt * 1000).toISOString()}>
          {when(run.startedAt)}
        </time>{" "}
        · {run.machine}
        {run.repo ? ` · ${run.repo}` : ""}
      </p>
      <p className="run-facts">
        <strong className="run-outcome">{OUTCOME_WORDS[run.outcome]}</strong> ·{" "}
        {duration(run.durationMs)} ·{" "}
        {run.costUsd === null ? "unpriced" : usd(run.costUsd)}
      </p>
      <Result text={run.result} />
    </li>
  );
}

export function RunsView({
  runs,
  caps,
}: {
  runs: EntryRuns;
  caps: { dailyCapUsd: number; maxRunsPerDay: number } | null;
}) {
  return (
    <Card className="hook-runs">
      <h3 id="runs">Runs</h3>
      <p>
        Today: {usd(runs.today.costUsd)}
        {caps ? ` of ${usd(caps.dailyCapUsd)}` : ""}, {runs.today.runs}
        {caps ? ` of ${caps.maxRunsPerDay}` : ""}{" "}
        {runs.today.runs === 1 ? "run" : "runs"}{" "}
        <span className="muted">(UTC, across machines)</span>
      </p>
      {runs.recent.length === 0 ? (
        <p className="muted">
          No runs yet. A run shows here once a machine with this hook runs it
          and reports back.
        </p>
      ) : (
        <>
          <div className="table-scroll">
            <table>
              <caption className="eyebrow">
                Last {runs.days.length} days with runs
              </caption>
              <thead>
                <tr>
                  <th scope="col">Day</th>
                  <th scope="col">Runs</th>
                  <th scope="col">Failures</th>
                  <th scope="col">Cost</th>
                </tr>
              </thead>
              <tbody>
                {runs.days.map((day) => (
                  <tr key={day.day}>
                    <td>{day.day}</td>
                    <td>{day.runs}</td>
                    <td>{day.failures}</td>
                    <td>{usd(day.costUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h4 className="eyebrow">Last {runs.recent.length} runs</h4>
          <ol className="run-list">
            {runs.recent.map((run) => (
              <RunItem key={run.runId} run={run} />
            ))}
          </ol>
        </>
      )}
    </Card>
  );
}
