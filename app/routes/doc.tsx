import { useRef } from "react";
import {
  data,
  Form,
  Link,
  redirect,
  type ShouldRevalidateFunctionArgs,
  useNavigate,
  useSearchParams,
} from "react-router";
import { Editable, editKey, openField } from "~/components/editable";
import { MentionCard, MentionHref, MentionTitles } from "~/components/mention";
import type { Measured } from "~/components/modal";
import { ProjectField } from "~/components/project-field";
import { TagInput, TagSet } from "~/components/tag-input";
import { ApplicationShell, ProjectChip, TagRow } from "~/components/ui";
import { Button } from "~/components/ui/button";
import { VersionHistory } from "~/components/version-history";
import { DocRefused, type DocThread, docIdOf, docRef } from "~/concepts/docs";
import { itemPath } from "~/concepts/item-path";
import { inspectable } from "~/concepts/mentions";
import {
  requireConsoleActor,
  requireSameOriginAction,
} from "~/console/context.server";
import { afterSave } from "~/console/forms.server";
import { readInspected } from "~/console/inspect.server";
import { DocInspector } from "~/features/docs/inspector";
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
 * it when the page is as wide as a 1024-pixel window gives it and under it
 * below that (a container query, so a pane beside the doc counts).
 * `?revision=n` reads an earlier revision with the threads taken up to it;
 * `?history=1`, `?comment=new`, `?edit=body` and `?reply=<thread>` open
 * what they name on the server, so each works without scripting (P3, P11).
 * `?open=<id>` opens a to-do or memory the doc names in the pane beside it
 * (amendment of 2026-12-13).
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
  const opened = inspectable(url.searchParams.get("open"));
  const [
    threads,
    resolvedCount,
    resolved,
    transcripts,
    revisions,
    inspected,
    vocabulary,
  ] = await Promise.all([
    actor.store.docs.openThreads(doc.docId, body, { upTo }),
    actor.store.docs.resolvedCount(doc.docId, upTo),
    showResolved
      ? actor.store.docs.resolvedThreads(doc.docId, body, 0, upTo)
      : null,
    actor.store.docs.transcripts(doc.docId),
    historyOpen ? actor.store.docs.revisions(doc.docId) : null,
    opened ? readInspected(actor.store, opened) : null,
    actor.store.vocabulary(),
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
    vocabulary,
    historyOpen,
    commenting: url.searchParams.get("comment") === "new",
    editing: url.searchParams.get("edit") ?? undefined,
    replying: url.searchParams.get("reply") ?? undefined,
    detached: Number.isInteger(detached) && detached > 0 ? detached : 0,
    inspected,
    now: Math.floor(Date.now() / 1000),
    serverMs: Date.now() - started,
  };
}

/**
 * Opening, switching or closing the pane beside the doc only rewrites
 * `?open=`; the doc on screen is unchanged, so its loader does not run and
 * the body does not re-render under the reader (P4). The pane fetches what
 * it shows from `/inspect`.
 */
export function shouldRevalidate({
  currentUrl,
  nextUrl,
  formMethod,
  defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs) {
  if (formMethod || currentUrl.pathname !== nextUrl.pathname)
    return defaultShouldRevalidate;
  const rest = (url: URL) => {
    const params = new URLSearchParams(url.search);
    params.delete("open");
    return params.toString();
  };
  return rest(currentUrl) === rest(nextUrl) ? false : defaultShouldRevalidate;
}

/**
 * The card a click opened the pane from, by its link and its place among
 * the cards with that link. Not the element: a re-render remounts the
 * Markdown's links, so the one clicked is gone by the time the pane opens.
 */
type ClickedCard = { href: string; index: number };
type Found = Measured & {
  closest?(selector: string): Found | null;
  querySelector?(selector: string): { textContent: string | null } | null;
  getAttribute(name: string): string | null;
  querySelectorAll(selector: string): ArrayLike<Found>;
};

function cardAt(frame: Found, target: Found): ClickedCard | null {
  const card = target.closest?.("a.mention");
  const href = card?.getAttribute("href");
  if (!card || !href) return null;
  const same = Array.from(frame.querySelectorAll("a.mention")).filter(
    (one) => one.getAttribute("href") === href,
  );
  return { href, index: same.indexOf(card) };
}

/**
 * The id a card opens and the title it shows, so the pane can carry that
 * title on the click's own frame, before `/inspect` answers.
 */
function cardTitle(target: Found): [string, string] | null {
  const card = target.closest?.("a.mention");
  const href = card?.getAttribute("href");
  const id = href ? new URLSearchParams(href.split("?")[1]).get("open") : null;
  const title = card?.querySelector?.(".mention-title")?.textContent;
  return id && title ? [id, title] : null;
}

function findCard(
  frame: unknown,
  clicked: ClickedCard | null,
): Measured | null {
  if (!frame || !clicked) return null;
  const same = Array.from(
    (frame as Found).querySelectorAll("a.mention"),
  ).filter((one) => one.getAttribute("href") === clicked.href);
  return same[clicked.index] ?? null;
}

/** The parameters the pane's links carry: what the doc column shows. */
const KEPT = ["revision", "resolved"];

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
  const [params] = useSearchParams();
  // The card a click opened the pane from, held in place as it opens and
  // closes (P4).
  const clicked = useRef<ClickedCard | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  // The title each clicked card showed, by the id it opens.
  const titles = useRef<Record<string, string>>({});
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
    vocabulary,
    historyOpen,
    commenting,
    editing,
    replying,
    detached,
  } = loaderData;
  const path = `/docs/${doc.docId}`;
  const docHref = (open?: string) => {
    const next = new URLSearchParams();
    for (const name of KEPT) {
      const value = params.get(name);
      if (value) next.set(name, value);
    }
    if (open) next.set("open", open);
    const query = next.toString();
    return query ? `${path}?${query}` : path;
  };
  const inspecting = inspectable(params.get("open"));
  // Showing or hiding resolved threads keeps the pane open; every other
  // doc link opens something of the doc's own and closes it.
  const withOpen = (href: string) =>
    inspecting
      ? `${href}${href.includes("?") ? "&" : "?"}open=${encodeURIComponent(inspecting)}`
      : href;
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
  const projectHref = doc.project
    ? `/docs?project=${encodeURIComponent(doc.project)}`
    : undefined;
  // A to-do or memory ref is its card, and opens in the pane beside the doc.
  const isCard = (value: string) => /^(?:todo:tdo|memory:mem)_/.test(value);
  const cardRefs = doc.refs.filter((ref) => isCard(ref.value));
  const otherRefs = doc.refs.filter((ref) => !isCard(ref.value));

  return (
    <ApplicationShell title="Docs" lede={<Link to="/docs">All docs</Link>}>
      <MentionHref.Provider value={docHref}>
        {/* Around the doc and the pane, so a card in either names its title. */}
        <div
          className="contents"
          onClickCapture={(event) => {
            const found = cardTitle(event.target as unknown as Found);
            if (found) titles.current[found[0]] = found[1];
          }}
        >
          <div
            className="doc-frame"
            ref={frame}
            onClickCapture={(event) => {
              clicked.current = cardAt(
                event.currentTarget as unknown as Found,
                event.target as unknown as Found,
              );
            }}
          >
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
                  <dl className="facts doc-facts">
                    <div>
                      <dt>Project</dt>
                      <dd>
                        {readOnly ? (
                          doc.project ? (
                            <ProjectChip
                              href={projectHref}
                              project={doc.project}
                            />
                          ) : (
                            "—"
                          )
                        ) : (
                          <ProjectField
                            {...fieldProps("project")}
                            href={projectHref}
                            project={doc.project}
                            projects={vocabulary.projects}
                          />
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>Tags</dt>
                      <dd>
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
                                options={vocabulary.tags}
                              />
                            }
                            label="Tags"
                            noPen
                          >
                            <TagSet
                              action={path}
                              chipHref={(tag) =>
                                `/docs?tag=${encodeURIComponent(tag)}`
                              }
                              editHref={fieldProps("tags").editHref}
                              hidden={fieldProps("tags").hidden}
                              options={vocabulary.tags}
                              tags={doc.tags}
                            />
                          </Editable>
                        )}
                      </dd>
                    </div>
                  </dl>
                  {cardRefs.length || otherRefs.length ? (
                    <ul className="doc-refs" aria-label="Refs">
                      <MentionTitles
                        text={cardRefs.map((ref) => ref.value).join(" ")}
                      >
                        {cardRefs.map((ref) => (
                          <li key={ref.value}>
                            <MentionCard id={ref.value} />
                          </li>
                        ))}
                      </MentionTitles>
                      {otherRefs.map((ref) => (
                        <li key={`${ref.kind}:${ref.value}`}>
                          <span className="muted">{ref.kind}</span>{" "}
                          {/^https?:\/\//.test(ref.value) ? (
                            <a
                              href={ref.value}
                              rel="noreferrer"
                              target="_blank"
                            >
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
                    {detached === 1 ? "comment" : "comments"} out; they are
                    listed under Detached.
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
                    body={
                      doc.revision === (viewing ?? doc.revision) ? body : body
                    }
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
                    {readOnly ? null : (
                      <EditBodyLink href={`${path}?edit=body`} />
                    )}
                  </DocBody>
                )}
              </article>
              <aside aria-labelledby="doc-comments" className="doc-aside">
                <h2 className="eyebrow" id="doc-comments">
                  Comments
                </h2>
                {readOnly ? null : (
                  <p className="doc-add">
                    <Link preventScrollReset to={`${path}?comment=new`}>
                      + Add comment
                    </Link>
                  </p>
                )}
                <ThreadList
                  action={path}
                  beside={!editingBody}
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
                    <section
                      aria-label="Resolved comments"
                      className="grid gap-2"
                    >
                      <p className="muted m-0">
                        {resolvedCount} resolved ·{" "}
                        <Link
                          preventScrollReset
                          to={withOpen(
                            viewing ? `${path}?revision=${viewing}` : path,
                          )}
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
                        revisionHref={(revision) =>
                          `${path}?revision=${revision}`
                        }
                        threads={resolved}
                      />
                    </section>
                  ) : (
                    <p className="m-0">
                      <Link
                        preventScrollReset
                        to={withOpen(
                          `${path}?${viewing ? `revision=${viewing}&` : ""}resolved=1`,
                        )}
                      >
                        {resolvedCount} resolved
                      </Link>
                    </p>
                  )
                ) : null}
                <div className="doc-history">
                  <VersionHistory
                    closeHref={path}
                    count={doc.revision}
                    href={`${path}?history=1`}
                    lastSavedAt={doc.updatedAt}
                    onClose={() => {
                      // A row's link already left the modal for ?revision=n; the
                      // dialog's close event must not send the page back.
                      const now = (
                        globalThis as { location?: { search: string } }
                      ).location?.search;
                      if (new URLSearchParams(now ?? "").get("history") === "1")
                        navigate(path, {
                          replace: true,
                          preventScrollReset: true,
                        });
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
                  <section
                    aria-labelledby="doc-sessions"
                    className="grid gap-1"
                  >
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
                          <span className="muted">
                            · {stamp(transcript.lastAt)}
                          </span>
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
          </div>
          {inspecting ? (
            <DocInspector
              closeHref={docHref()}
              holdTarget={() => findCard(frame.current, clicked.current)}
              id={inspecting}
              loaded={loaderData.inspected}
              now={loaderData.now}
              titleHint={titles.current[inspecting]}
            />
          ) : null}
        </div>
      </MentionHref.Provider>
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
