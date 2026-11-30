import type { ReactNode } from "react";
import { Form, Link } from "react-router";
import { ApproveWithPasskey } from "~/components/passkey";
import { Card, Empty, Pill } from "~/components/ui";
import type { ReviewFile, RunnableReview } from "~/concepts/hook-review";
import { RISK_LABELS, type RiskFlag } from "~/concepts/hook-risk";
import type { RunnableVersion, VersionState } from "~/concepts/hook-runnables";
import { DiffView } from "~/features/skills/editor";

/**
 * Runnable hooks on /hooks (ADR-0023, the interaction contract of
 * 2026-11-29): the list of entries, and one entry's review with the
 * owner's decision at its end.
 */

export type RunnableRow = {
  name: string;
  event: string;
  state: string;
  waiting: boolean;
};

const STATE_TONES: Record<VersionState, Parameters<typeof Pill>[0]["tone"]> = {
  pending: "claimed",
  approved: "done",
  suspended: "blocked",
  rejected: "label",
  revoked: "label",
  expired: "label",
};

export function reviewHref(name: string): string {
  return `/hooks?runnable=${encodeURIComponent(name)}`;
}

export function RunnableList({
  rows,
  offers,
}: {
  rows: RunnableRow[];
  /** Standard entries not yet present by name, which can be proposed. */
  offers: { key: string; label: string; description: string }[];
}) {
  return (
    <section aria-labelledby="runnable-hooks">
      <h2 className="eyebrow" id="runnable-hooks">
        Runnable hooks
      </h2>
      <p className="muted">
        Commands an agent proposed to run on your machines. Nothing runs until
        you approve a version with a passkey, and what runs is exactly the
        version you approved.
      </p>
      {rows.length === 0 ? (
        <Empty>
          No runnable hooks. An agent proposes one with propose_hook, and it
          waits here for you.
        </Empty>
      ) : (
        <ul className="card-list">
          {rows.map((row) => (
            <Card as="li" className="todo-card" key={row.name}>
              <h3>
                <Link className="item-title" to={reviewHref(row.name)}>
                  {row.name}
                </Link>{" "}
                <code>{row.event}</code>{" "}
                {row.waiting ? <Pill tone="claimed">waiting</Pill> : null}
              </h3>
              <p className="muted">{row.state}</p>
            </Card>
          ))}
        </ul>
      )}
      {offers.length ? (
        <div className="standard-hooks">
          <h3 className="eyebrow">Standard hooks</h3>
          <p className="muted">
            Shipped with Valise. Proposing one opens its review; it runs only
            once you approve it.
          </p>
          <ul className="card-list">
            {offers.map((offer) => (
              <li key={offer.key}>
                <Form className="standard-hook" method="post">
                  <input name="intent" type="hidden" value="propose-standard" />
                  <input name="offer" type="hidden" value={offer.key} />
                  <p className="muted">{offer.description}</p>
                  <div className="row">
                    <button className="ghost" type="submit">
                      {offer.label}
                    </button>
                  </div>
                </Form>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function fileAnchor(path: string, line?: number): string {
  const id = `file-${path.replace(/[^A-Za-z0-9_-]/g, "-")}`;
  return line === undefined ? id : `${id}-L${line}`;
}

function flagWhere(flag: RiskFlag): string {
  return flag.path === null ? "command" : `${flag.path}:${flag.line}`;
}

function Flags({ flags }: { flags: RiskFlag[] }) {
  if (flags.length === 0) {
    return (
      <p className="muted">
        No flags. Flags are pattern matches, so read the files all the same.
      </p>
    );
  }
  return (
    <Card className="flags">
      <h3>
        {flags.length} {flags.length === 1 ? "flag" : "flags"}
      </h3>
      <p className="muted">
        Pattern matches that point your reading at a line. They are not a
        verdict either way.
      </p>
      <ul>
        {flags.map((flag) => (
          <li key={`${flag.kind}-${flag.path}-${flag.line}`}>
            <strong>{RISK_LABELS[flag.kind]}</strong>{" "}
            {flag.path === null ? (
              "in the command"
            ) : (
              <a href={`#${fileAnchor(flag.path, flag.line)}`}>
                {flagWhere(flag)}
              </a>
            )}
            : <code>{flag.match}</code>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Fields({ review }: { review: RunnableReview }) {
  return (
    <Card>
      <h3>What it runs</h3>
      {review.baseline ? (
        <p className="muted">
          Struck-through values are those of{" "}
          {review.baseline.versionHash.slice(0, 7)}, the version it would
          replace.
        </p>
      ) : null}
      <dl className="facts">
        {review.fields.map((field) => (
          <div key={field.label}>
            <dt>{field.label}</dt>
            <dd>
              {field.before !== null ? (
                <>
                  <code className="field-before">{field.before}</code>{" "}
                </>
              ) : null}
              <code>{field.value}</code>
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

const STATUS_WORDS: Record<ReviewFile["status"], string> = {
  added: "new",
  changed: "changed",
  same: "unchanged",
  removed: "removed",
};

function Changes({ review }: { review: RunnableReview }) {
  if (!review.baseline) {
    return (
      <p className="muted">
        No version of {review.entry.name} was approved before, so every line
        below is new.
      </p>
    );
  }
  const changed = review.files.filter((file) => file.status !== "same");
  return (
    <section>
      <h3>Changes since {review.baseline.versionHash.slice(0, 7)}</h3>
      {changed.length === 0 ? (
        <p className="muted">
          The files are the same; only the fields above differ.
        </p>
      ) : (
        changed.map((file) => (
          <div key={`change-${file.path}`}>
            <p>
              <code>{file.path}</code>{" "}
              <Pill tone="label">{STATUS_WORDS[file.status]}</Pill>
            </p>
            {file.diff ? (
              <DiffView lines={file.diff} />
            ) : file.status === "added" ? (
              <p className="muted">A new file; it is shown in full below.</p>
            ) : (
              <p className="muted">The earlier text could not be read.</p>
            )}
          </div>
        ))
      )}
    </section>
  );
}

function FileText({
  file,
  flagged,
}: {
  file: ReviewFile;
  flagged: Set<number>;
}) {
  if (file.text === null) {
    return (
      <p role="alert">
        This file could not be read, or its bytes no longer match its hash. This
        version cannot be approved.
      </p>
    );
  }
  const lines = file.text.endsWith("\n")
    ? file.text.slice(0, -1).split("\n")
    : file.text.split("\n");
  return (
    <pre className="hook-file" tabIndex={0}>
      {lines.map((line, index) => {
        const number = index + 1;
        return (
          <span
            className={flagged.has(number) ? "line flagged" : "line"}
            id={fileAnchor(file.path, number)}
            // A file's lines never reorder, so the number is the key.
            key={number}
          >
            <span className="ln">{number}</span>
            {`${line}\n`}
          </span>
        );
      })}
    </pre>
  );
}

function Files({ review }: { review: RunnableReview }) {
  const current = review.files.filter((file) => file.status !== "removed");
  if (current.length === 0) {
    return (
      <p className="muted">
        This version has no files; it runs the command alone.
      </p>
    );
  }
  return (
    <section>
      <h3>Files, in full</h3>
      {current.map((file) => {
        const flagged = new Set(
          review.flags
            .filter((flag) => flag.path === file.path)
            .map((flag) => flag.line),
        );
        return (
          <div key={file.path}>
            <h4 id={fileAnchor(file.path)}>
              <code>{file.path}</code>
            </h4>
            <p className="file-meta">
              {file.size} bytes · SHA-256 {file.sha256}
            </p>
            <FileText file={file} flagged={flagged} />
          </div>
        );
      })}
    </section>
  );
}

function versionLine(version: RunnableVersion, agentName: string): string {
  return `Version ${version.versionHash.slice(0, 7)}, proposed by ${agentName}`;
}

function Decision({
  review,
  hasPasskey,
}: {
  review: RunnableReview;
  hasPasskey: boolean;
}) {
  const subject = review.subject;
  const running = review.entry.running;
  const name = review.entry.name;
  const decidable =
    subject !== null &&
    (subject.state === "pending" || subject.state === "suspended");
  return (
    <Card className="decision editor">
      <h3>Your decision</h3>
      {decidable && subject ? (
        <>
          <p>
            Approving lets every machine you sign in from run version{" "}
            <code>{subject.versionHash.slice(0, 7)}</code> of {name}, exactly as
            shown above
            {running && running.versionHash !== subject.versionHash
              ? `, in place of ${running.versionHash.slice(0, 7)}`
              : ""}
            .
          </p>
          <div className="row">
            {!review.readable ? (
              <p role="alert">
                A file of this version cannot be read, so it cannot be approved.
              </p>
            ) : hasPasskey ? (
              <ApproveWithPasskey versionHash={subject.versionHash} />
            ) : (
              <p>
                Approving needs a passkey.{" "}
                <Link to="/account#passkeys">Add one on Account</Link>, then
                come back to this page.
              </p>
            )}
            {subject.state === "pending" ? (
              <Form method="post" preventScrollReset>
                <input name="intent" type="hidden" value="reject" />
                <input name="runnable" type="hidden" value={name} />
                <input
                  name="version"
                  type="hidden"
                  value={subject.versionHash}
                />
                <button className="ghost" type="submit">
                  Reject
                </button>
              </Form>
            ) : null}
          </div>
        </>
      ) : null}
      {running ? (
        <Form method="post" preventScrollReset>
          <input name="intent" type="hidden" value="revoke" />
          <input name="runnable" type="hidden" value={name} />
          <input name="version" type="hidden" value={running.versionHash} />
          <p className="muted">
            {running.versionHash.slice(0, 7)} runs now.{" "}
            {review.afterRevoke
              ? `Revoking it puts ${review.afterRevoke.versionHash.slice(0, 7)}, approved earlier, back in its place.`
              : "Revoking it leaves nothing running for this hook."}
          </p>
          <div className="row">
            <button className="ghost" type="submit">
              Revoke {running.versionHash.slice(0, 7)}
            </button>
          </div>
        </Form>
      ) : null}
      {!decidable && !running ? (
        <p className="muted">Nothing waits for a decision and nothing runs.</p>
      ) : null}
    </Card>
  );
}

function History({
  review,
  agentName,
}: {
  review: RunnableReview;
  agentName: (agent: string) => string;
}) {
  return (
    <details>
      <summary>Details and history</summary>
      {review.subject ? (
        <dl className="facts">
          <div>
            <dt>Version hash</dt>
            <dd>
              <code>{review.subject.versionHash}</code>
            </dd>
          </div>
          <div>
            <dt>Compared with</dt>
            <dd>
              {review.baseline ? (
                <code>{review.baseline.versionHash}</code>
              ) : (
                "nothing approved before"
              )}
            </dd>
          </div>
          <div>
            <dt>Proposing session</dt>
            <dd>
              <code>{review.subject.sourceSession ?? "none recorded"}</code>
            </dd>
          </div>
        </dl>
      ) : null}
      <table>
        <thead>
          <tr>
            <th scope="col">Version</th>
            <th scope="col">State</th>
            <th scope="col">Proposed</th>
            <th scope="col">By</th>
          </tr>
        </thead>
        <tbody>
          {review.history.map((version) => (
            <tr key={version.versionHash}>
              <td>
                <code>{version.versionHash.slice(0, 7)}</code>
              </td>
              <td>{version.state}</td>
              <td>
                {new Date(version.proposedAt * 1000)
                  .toISOString()
                  .slice(0, 16)
                  .replace("T", " ")}{" "}
                UTC
              </td>
              <td>{agentName(version.sourceAgent)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

export function RunnableReviewView({
  review,
  hasPasskey,
  agentName,
  heading,
  expiredNote,
  notice,
  runs,
}: {
  review: RunnableReview;
  hasPasskey: boolean;
  agentName: (agent: string) => string;
  /** The subject's state line, worded on the server. */
  heading: string;
  expiredNote: string | null;
  notice: string | null;
  /** The entry's runs, between the decision and the history. */
  runs?: ReactNode;
}) {
  const subject = review.subject;
  return (
    <div className="hook-review stack">
      <p>
        <Link to="/hooks">All hooks</Link>
      </p>
      {notice ? <p role="status">{notice}</p> : null}
      <header>
        <h2>
          {review.entry.name}{" "}
          {subject ? (
            <Pill tone={STATE_TONES[subject.state]}>
              {subject.state === "approved" ? "runs" : subject.state}
            </Pill>
          ) : null}
        </h2>
        <p className="muted">{heading}</p>
        {subject ? (
          <p className="muted">
            {versionLine(subject, agentName(subject.sourceAgent))}
          </p>
        ) : null}
        {expiredNote ? <p>{expiredNote}</p> : null}
      </header>
      {subject ? (
        <>
          <Flags flags={review.flags} />
          <Fields review={review} />
          <Changes review={review} />
          <Files review={review} />
        </>
      ) : null}
      <Decision hasPasskey={hasPasskey} review={review} />
      {runs}
      <History agentName={agentName} review={review} />
    </div>
  );
}
