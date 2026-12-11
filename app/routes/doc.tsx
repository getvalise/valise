import { data, Form, Link, redirect, useNavigate } from "react-router";
import { Editable, editKey, openField } from "~/components/editable";
import { TagInput, TagSet } from "~/components/tag-input";
import { TodoMentionCard } from "~/components/todo-mention";
import { ApplicationShell, ProjectChip, TagRow } from "~/components/ui";
import { Button } from "~/components/ui/button";
import { VersionHistory } from "~/components/version-history";
import { DocRefused, type DocThread, docIdOf, docRef } from "~/concepts/docs";
import { itemPath } from "~/concepts/item-path";
import {
  requireConsoleActor,
  requireSameOriginAction,
} from "~/console/context.server";
import { afterSave } from "~/console/forms.server";
import type { Marker } from "~/features/docs/markers";
import {
  BodyEditor,
  CommentModal,
  CopyText,
  DocBody,
  EditBodyLink,
  stamp,
  ThreadList,
} from "~/features/docs/reader";
import { day } from "~/routes/docs";
import type { Route } from "./+types/doc";

/**
 * One doc, ADR-0029 "Interaction contract": the body at reading width with
 * a numbered marker at the end of each anchored quote, the threads beside
 * it at 1024 pixels and wider and under it below that. `?revision=n` reads
 * an earlier revision with the threads taken up to it; `?history=1`,
 * `?comment=new`, `?edit=body` and `?reply=<thread>` open what they name
 * on the server, so each works without scripting (P3, P11).
 */
export async function loader({ context, request, params }: Route.LoaderArgs) {
  const actor = await requireConsoleActor(context, request);
  const docId = docIdOf(params.docId);
  const doc = docId ? await actor.store.docs.get(docId) : null;
  if (!doc) throw new Response("No doc has this id.", { status: 404 });
  const url = new URL(request.url);
  const asked = Number(url.searchParams.get("revision"));
  const viewing =
    Number.isInteger(asked) && asked >= 1 && asked < doc.revision
      ? asked
      : null;
  const started = Date.now();
  const body =
    viewing === null
      ? doc.body
      : await actor.store.docs.revisionBody(doc.docId, viewing);
  if (body === null)
    throw new Response("This doc has no such revision.", { status: 404 });
  const upTo = viewing ?? undefined;
  const showResolved = url.searchParams.get("resolved") === "1";
  const historyOpen = url.searchParams.get("history") === "1";
  const [threads, resolvedCount, resolved, transcripts, revisions] =
    await Promise.all([
      actor.store.docs.openThreads(doc.docId, body, { upTo }),
      actor.store.docs.resolvedCount(doc.docId, upTo),
      showResolved
        ? actor.store.docs.resolvedThreads(doc.docId, body, 0, upTo)
        : null,
      actor.store.docs.transcripts(doc.docId),
      historyOpen ? actor.store.docs.revisions(doc.docId) : null,
    ]);
  const markers: Marker[] = threads
    .filter((thread) => thread.end !== null && thread.start !== null)
    .sort((a, b) => (a.start ?? 0) - (b.start ?? 0))
    .map((thread, index) => ({
      threadId: thread.threadId,
      number: index + 1,
      end: thread.end ?? 0,
    }));
  const detached = Number(url.searchParams.get("detached"));
  return {
    doc: {
      docId: doc.docId,
      title: doc.title,
      revision: doc.revision,
      project: doc.project,
      tags: doc.tags,
      refs: doc.refs,
      updatedAt: doc.updatedAt,
      archivedAt: doc.archivedAt,
    },
    body,
    viewing,
    threads,
    markers,
    resolvedCount,
    resolved: resolved?.threads ?? null,
    transcripts: transcripts.map((transcript) => ({
      ...transcript,
      href: itemPath(transcript.id),
    })),
    revisions,
    historyOpen,
    commenting: url.searchParams.get("comment") === "new",
    editing: url.searchParams.get("edit") ?? undefined,
    replying: url.searchParams.get("reply") ?? undefined,
    detached: Number.isInteger(detached) && detached > 0 ? detached : 0,
    serverMs: Date.now() - started,
  };
}

const COMMENT_REFUSALS: Partial<
  Record<NonNullable<DocRefused["reason"]>, string>
> = {
  stale:
    "The text changed since you opened this page. Reload to comment on the current text.",
  ambiguous: "This passage appears more than once. Select a longer passage.",
  missing:
    "This passage is not in the doc as it reads. Select it in the text and comment again.",
  archived: "This doc is archived. Restore it to comment.",
};

export async function action({ context, request, params }: Route.ActionArgs) {
  requireSameOriginAction(request);
  const actor = await requireConsoleActor(context, request);
  const docId = docIdOf(params.docId);
  const doc = docId ? await actor.store.docs.get(docId) : null;
  if (!doc) throw new Response("No doc has this id.", { status: 404 });
  const form = await request.formData();
  const text = (name: string) => String(form.get(name) ?? "");
  const back = `/docs/${doc.docId}`;
  const intent = text("intent");
  const docs = actor.store.docs;
  try {
    switch (intent) {
      case "comment": {
        const draft = {
          quote: text("quote").trim(),
          prefix: text("prefix"),
          suffix: text("suffix"),
          body: text("body"),
        };
        if (!draft.body.trim())
          return data(
            { intent, error: "Write a comment first.", draft },
            { status: 400 },
          );
        try {
          await docs.comment(
            doc.docId,
            {
              body: draft.body,
              ...(draft.quote
                ? {
                    quote: draft.quote,
                    prefix: draft.prefix,
                    suffix: draft.suffix,
                    revision: Number(text("revision")) || undefined,
                  }
                : {}),
            },
            "owner",
          );
        } catch (error) {
          if (!(error instanceof DocRefused)) throw error;
          const message =
            (error.reason && COMMENT_REFUSALS[error.reason]) ?? error.message;
          return data(
            {
              intent,
              error: message,
              // A stale quote is dropped: the owner selects it again in the
              // current text. The comment itself is kept.
              draft: error.reason === "stale" ? { body: draft.body } : draft,
            },
            { status: 400 },
          );
        }
        return redirect(back);
      }
      case "reply":
      case "resolve":
      case "reopen": {
        await docs.comment(
          doc.docId,
          intent === "reply"
            ? { thread: text("thread"), body: text("body") }
            : { thread: text("thread"), resolve: intent === "resolve" },
          "owner",
        );
        return afterSave(form, back);
      }
      case "body": {
        try {
          const saved = await docs.update(
            doc.docId,
            {
              body: text("value"),
              expectedRevision: Number(text("revision")),
            },
            "owner",
          );
          return redirect(
            saved.detached.length
              ? `${back}?detached=${saved.detached.length}`
              : back,
          );
        } catch (error) {
          if (!(error instanceof DocRefused) || error.reason !== "conflict")
            throw error;
          const current = error.revision ?? doc.revision;
          return data(
            {
              intent,
              error: `Revision ${current} was saved while you edited. Your text is still here; copy it, then open revision ${current} and edit again.`,
              draft: text("value"),
              current,
            },
            { status: 409 },
          );
        }
      }
      case "field": {
        const field = text("field");
        const value = text("value");
        const change =
          field === "title"
            ? { title: value }
            : field === "project"
              ? { project: value.trim() || null }
              : field === "tags"
                ? {
                    tags: value
                      .split(",")
                      .map((tag) => tag.trim())
                      .filter(Boolean),
                  }
                : null;
        if (!change)
          throw new Response("A doc's title, project or tags.", {
            status: 400,
          });
        await docs.update(doc.docId, change, "owner");
        return afterSave(form, back);
      }
      case "archive":
      case "restore":
        await docs.update(
          doc.docId,
          { archived: intent === "archive" },
          "owner",
        );
        return redirect(back);
      default:
        throw new Response("Unknown action.", { status: 400 });
    }
  } catch (error) {
    if (error instanceof DocRefused)
      return data({ intent, error: error.message }, { status: 400 });
    throw error;
  }
}

export default function DocPage({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  const navigate = useNavigate();
  const {
    doc,
    body,
    viewing,
    threads,
    markers,
    resolvedCount,
    resolved,
    transcripts,
    revisions,
    historyOpen,
    commenting,
    editing,
    replying,
    detached,
  } = loaderData;
  const path = `/docs/${doc.docId}`;
  const archived = doc.archivedAt !== null;
  const readOnly = archived || viewing !== null;
  const editingBody = !readOnly && editing === "body";
  const field = openField(editing, doc.docId);
  const fieldProps = (name: string) => ({
    action: path,
    cancelHref: path,
    editHref: `${path}?edit=${encodeURIComponent(editKey(doc.docId, name))}`,
    editing: field === name,
    hidden: { intent: "field", field: name },
    save: "fetch" as const,
  });
  const refusal = actionData && "error" in actionData ? actionData : null;
  const commentRefused =
    refusal?.intent === "comment" && "draft" in refusal
      ? {
          error: refusal.error,
          draft: refusal.draft as { body?: string; quote?: string },
        }
      : null;
  const bodyRefused =
    refusal?.intent === "body" && "current" in refusal && "draft" in refusal
      ? {
          error: refusal.error,
          draft: String(refusal.draft),
          current: Number(refusal.current),
          currentHref: path,
        }
      : null;
  const otherRefusal =
    refusal && !commentRefused && !bodyRefused ? refusal.error : null;
  const resume = `Resume from ${docRef(doc.docId)}. Fetch it, answer each open thread waiting on an agent with comment_doc, then continue from its Next step. Save what changes with save_doc, passing the revision you fetched.`;
  const todoRefs = doc.refs.filter((ref) => /^todo:tdo_/.test(ref.value));
  const otherRefs = doc.refs.filter((ref) => !/^todo:tdo_/.test(ref.value));

  return (
    <ApplicationShell title="Docs" lede={<Link to="/docs">All docs</Link>}>
      <div className="doc-page" data-server-ms={loaderData.serverMs}>
        <article className="doc-article">
          <header className="doc-header grid gap-2 *:m-0">
            {readOnly ? (
              <h2 className="doc-title">{doc.title}</h2>
            ) : (
              <Editable
                {...fieldProps("title")}
                defaultValue={doc.title}
                label="Title"
              >
                <h2 className="doc-title">{doc.title}</h2>
              </Editable>
            )}
            <p className="doc-meta">
              Revision {doc.revision} · Updated {day(doc.updatedAt)}
            </p>
            {archived ? <p className="doc-archived">Archived</p> : null}
            {viewing !== null ? (
              <p className="doc-alert" role="status">
                Revision {viewing} of {doc.revision} ·{" "}
                <Link to={path}>Open the current text</Link>
              </p>
            ) : null}
            <div className="doc-details">
              {readOnly ? (
                doc.project ? (
                  <ProjectChip
                    href={`/docs?project=${encodeURIComponent(doc.project)}`}
                    project={doc.project}
                  />
                ) : null
              ) : (
                <Editable
                  {...fieldProps("project")}
                  defaultValue={doc.project ?? ""}
                  empty={doc.project ? undefined : "Add project"}
                  label="Project"
                >
                  {doc.project ? (
                    <ProjectChip
                      href={`/docs?project=${encodeURIComponent(doc.project)}`}
                      project={doc.project}
                    />
                  ) : null}
                </Editable>
              )}
              {readOnly ? (
                <TagRow tags={doc.tags} />
              ) : (
                <Editable
                  {...fieldProps("tags")}
                  defaultValue={doc.tags.join(", ")}
                  editor={
                    <TagInput
                      autoFocus
                      defaultValue={doc.tags}
                      name="value"
                      options={[]}
                    />
                  }
                  label="Tags"
                  noPen
                >
                  <TagSet
                    action={path}
                    chipHref={(tag) => `/docs?tag=${encodeURIComponent(tag)}`}
                    editHref={fieldProps("tags").editHref}
                    hidden={fieldProps("tags").hidden}
                    options={[]}
                    tags={doc.tags}
                  />
                </Editable>
              )}
            </div>
            {todoRefs.length || otherRefs.length ? (
              <ul className="doc-refs" aria-label="Refs">
                {todoRefs.map((ref) => (
                  <li key={ref.value}>
                    <TodoMentionCard id={ref.value} />
                  </li>
                ))}
                {otherRefs.map((ref) => (
                  <li key={`${ref.kind}:${ref.value}`}>
                    <span className="muted">{ref.kind}</span>{" "}
                    {/^https?:\/\//.test(ref.value) ? (
                      <a href={ref.value} rel="noreferrer" target="_blank">
                        {ref.value}
                      </a>
                    ) : (
                      <code>{ref.value}</code>
                    )}
                  </li>
                ))}
              </ul>
            ) : null}
          </header>
          {detached ? (
            <p className="doc-alert" role="status">
              This edit took the text of {detached}{" "}
              {detached === 1 ? "comment" : "comments"} out; they are listed
              under Detached.
            </p>
          ) : null}
          {otherRefusal ? (
            <p className="doc-alert" role="alert">
              {otherRefusal}
            </p>
          ) : null}
          {editingBody ? (
            <BodyEditor
              action={`${path}?edit=body`}
              body={doc.revision === (viewing ?? doc.revision) ? body : body}
              cancelHref={path}
              refused={bodyRefused}
              revision={doc.revision}
            />
          ) : (
            <DocBody
              body={body}
              canComment={!readOnly}
              commentHref={`${path}?comment=new`}
              docId={doc.docId}
              markers={markers}
              threads={threads}
            >
              {readOnly ? null : <EditBodyLink href={`${path}?edit=body`} />}
            </DocBody>
          )}
        </article>
        <aside aria-labelledby="doc-comments" className="doc-aside">
          <h2 className="eyebrow" id="doc-comments">
            Comments
          </h2>
          <ThreadList
            action={path}
            docId={doc.docId}
            key={`${doc.docId}:${viewing ?? "head"}`}
            markers={markers}
            readOnly={readOnly}
            replying={replying}
            revisionHref={(revision) => `${path}?revision=${revision}`}
            threads={threads}
          />
          {threads.length === 0 ? (
            <p className="muted">No open comments.</p>
          ) : null}
          {resolvedCount ? (
            resolved ? (
              <section aria-label="Resolved comments" className="grid gap-2">
                <p className="muted m-0">
                  {resolvedCount} resolved ·{" "}
                  <Link
                    preventScrollReset
                    to={viewing ? `${path}?revision=${viewing}` : path}
                  >
                    Hide
                  </Link>
                </p>
                <ThreadList
                  action={path}
                  docId={doc.docId}
                  markers={[]}
                  readOnly={readOnly}
                  replying={undefined}
                  revisionHref={(revision) => `${path}?revision=${revision}`}
                  threads={resolved}
                />
              </section>
            ) : (
              <p className="m-0">
                <Link
                  preventScrollReset
                  to={`${path}?${viewing ? `revision=${viewing}&` : ""}resolved=1`}
                >
                  {resolvedCount} resolved
                </Link>
              </p>
            )
          ) : null}
          {readOnly ? null : (
            <p className="doc-add">
              <Link preventScrollReset to={`${path}?comment=new`}>
                + Add comment
              </Link>
            </p>
          )}
          <div className="doc-history">
            <VersionHistory
              closeHref={path}
              count={doc.revision}
              href={`${path}?history=1`}
              lastSavedAt={doc.updatedAt}
              onClose={() => {
                // A row's link already left the modal for ?revision=n; the
                // dialog's close event must not send the page back.
                const now = (globalThis as { location?: { search: string } })
                  .location?.search;
                if (new URLSearchParams(now ?? "").get("history") === "1")
                  navigate(path, { replace: true, preventScrollReset: true });
              }}
              open={historyOpen}
              title={doc.title}
              versions={(revisions ?? []).map((row) => ({
                id: row.revision,
                label: `Revision ${row.revision}`,
                savedAt: row.createdAt,
                by: row.by,
                current: row.revision === doc.revision,
                changed: row.note ? [row.note] : [],
                content:
                  row.revision === doc.revision ? (
                    <Link to={path}>Open the current text</Link>
                  ) : (
                    <Link to={`${path}?revision=${row.revision}`}>
                      Open revision {row.revision}
                    </Link>
                  ),
              }))}
            />
          </div>
          {transcripts.length ? (
            <section aria-labelledby="doc-sessions" className="grid gap-1">
              <h2 className="eyebrow" id="doc-sessions">
                Sessions
              </h2>
              <ul className="doc-sessions">
                {transcripts.map((transcript) => (
                  <li key={transcript.id}>
                    {transcript.href ? (
                      <Link to={transcript.href}>
                        {transcript.title ?? transcript.client}
                      </Link>
                    ) : (
                      (transcript.title ?? transcript.client)
                    )}{" "}
                    <span className="muted">· {stamp(transcript.lastAt)}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <section aria-labelledby="doc-resume" className="grid gap-2">
            <h2 className="eyebrow" id="doc-resume">
              Resume in a session
            </h2>
            <pre className="doc-resume">{resume}</pre>
            <div>
              <CopyText value={resume} />
            </div>
          </section>
          <Form action={path} method="post">
            <Button
              name="intent"
              size="sm"
              type="submit"
              value={archived ? "restore" : "archive"}
              variant="ghost"
            >
              {archived ? "Restore" : "Archive"}
            </Button>
          </Form>
        </aside>
      </div>
      {commenting && !readOnly ? (
        <CommentModal
          action={`${path}?comment=new`}
          closeHref={path}
          docId={doc.docId}
          refused={commentRefused}
          revision={doc.revision}
        />
      ) : null}
      {commentRefused && !commenting ? (
        <CommentModal
          action={`${path}?comment=new`}
          closeHref={path}
          docId={doc.docId}
          refused={commentRefused}
          revision={doc.revision}
        />
      ) : null}
    </ApplicationShell>
  );
}

export type { DocThread };
