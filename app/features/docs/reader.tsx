import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { Form, Link, useFetcher, useLocation, useNavigate } from "react-router";
import { useHydrated, ViaFetcher } from "~/components/editable";
import { Markdown } from "~/components/markdown";
import { MentionTitles } from "~/components/mention";
import { Modal } from "~/components/modal";
import { Button } from "~/components/ui/button";
import { anchorQuote } from "~/concepts/doc-text";
import type { DocThread } from "~/concepts/docs";
import { type Marker, rehypeDocMarkers } from "~/features/docs/markers";
import { ReaderBody } from "~/features/library/reader";
import {
  indexText,
  type Quote,
  type QuoteDocument,
  type QuoteNode,
  type QuoteRange,
  quoteOf,
  rangeOf,
} from "~/features/library/text-quote";

/**
 * The doc reader's moving parts, ADR-0029 "Interaction contract". The body
 * is server-rendered markdown with a numbered marker at the end of each
 * anchored quote; after hydration the quotes are tinted with the CSS Custom
 * Highlight API, which adds no node. Selecting text offers Comment, beside
 * the selection at 1024 pixels and wider and in a bar fixed to the bottom of
 * the visual viewport below that. Every write is also a plain form (P11).
 */

/** The longest quote a comment takes; `DOC_QUOTE_MAX`. */
export const QUOTE_MAX = 2000;
const PAINT = "valise-doc-quote";
const ACTIVE = "valise-doc-quote-active";
const WIDE = 1024;

type HighlightRegistry = {
  set(name: string, value: unknown): void;
  delete(name: string): void;
};
type HighlightConstructor = new (...ranges: QuoteRange[]) => unknown;
type Box = { top: number; bottom: number; left: number; width: number };
type ReaderDocument = QuoteDocument & {
  getSelection(): {
    isCollapsed: boolean;
    rangeCount: number;
    getRangeAt(index: number): QuoteRange;
    removeAllRanges(): void;
  } | null;
  addEventListener(type: "selectionchange", listener: () => void): void;
  removeEventListener(type: "selectionchange", listener: () => void): void;
  documentElement: {
    style: { setProperty(name: string, value: string): void };
  };
};
type ReaderRoot = QuoteNode & {
  ownerDocument: ReaderDocument;
  getBoundingClientRect(): Box;
};
type ViewportShape = {
  height: number;
  offsetTop: number;
  addEventListener(type: "resize" | "scroll", listener: () => void): void;
  removeEventListener(type: "resize" | "scroll", listener: () => void): void;
};
const browser = globalThis as unknown as {
  CSS?: { highlights?: HighlightRegistry };
  Highlight?: HighlightConstructor;
  visualViewport?: ViewportShape | null;
  innerHeight: number;
  innerWidth: number;
  scrollY: number;
  scrollTo?(options: { top: number; behavior: "smooth" }): void;
  requestAnimationFrame(callback: () => void): number;
  cancelAnimationFrame(handle: number): void;
  sessionStorage?: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
  };
  navigator?: { clipboard?: { writeText(text: string): Promise<void> } };
  ResizeObserver?: new (
    callback: () => void,
  ) => { observe(target: unknown): void; disconnect(): void };
  addEventListener(type: "resize", listener: () => void): void;
  removeEventListener(type: "resize", listener: () => void): void;
};

function registry() {
  const css = browser.CSS;
  const Highlight = browser.Highlight;
  return css?.highlights && Highlight
    ? { highlights: css.highlights, Highlight }
    : null;
}

/** The comment being written for one doc, kept across a reload. */
export type CommentDraft = Partial<Quote> & { body?: string };
const draftKey = (docId: string) => `valise:doc-comment:${docId}`;
export function readDraft(docId: string): CommentDraft | null {
  try {
    const raw = browser.sessionStorage?.getItem(draftKey(docId));
    return raw ? (JSON.parse(raw) as CommentDraft) : null;
  } catch {
    return null;
  }
}
export function writeDraft(docId: string, draft: CommentDraft | null) {
  try {
    if (draft)
      browser.sessionStorage?.setItem(draftKey(docId), JSON.stringify(draft));
    else browser.sessionStorage?.removeItem(draftKey(docId));
  } catch {
    // Storage refused (private mode): the draft lives only in the field.
  }
}

/**
 * Cmd+Enter, or Ctrl+Enter, sends the form a comment or reply is written
 * in, as the inline editors and the to-do composer do. A blank one is not
 * sent: `required` lets whitespace through.
 */
function sendOnModEnter(form: RefObject<HTMLFormElement | null>) {
  return (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    if (event.currentTarget.value.trim()) form.current?.requestSubmit();
  };
}

/**
 * How far the visual viewport's bottom sits above the layout viewport's, as
 * `--vv-bottom` on the root, so a bar fixed to the bottom clears a phone's
 * keyboard and its selection menu.
 */
function useVisualViewportInset() {
  useEffect(() => {
    const viewport = browser.visualViewport;
    const doc = (globalThis as unknown as { document?: ReaderDocument })
      .document;
    if (!viewport || !doc) return;
    const update = () =>
      doc.documentElement.style.setProperty(
        "--vv-bottom",
        `${Math.max(0, browser.innerHeight - viewport.height - viewport.offsetTop)}px`,
      );
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, []);
}

/**
 * The body with its markers, tinted after hydration, and Comment at a
 * selection. `commentHref` opens the comment modal.
 */
export function DocBody({
  docId,
  body,
  markers,
  threads,
  canComment,
  commentHref,
  children,
}: {
  docId: string;
  body: string;
  markers: Marker[];
  threads: DocThread[];
  canComment: boolean;
  commentHref: string;
  /** Above the text, inside its box: the pen. */
  children?: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const element = () => root.current as unknown as ReaderRoot | null;
  const location = useLocation();
  const navigate = useNavigate();
  const [offer, setOffer] = useState<{
    quote: Quote;
    top: number;
    left: number;
    wide: boolean;
  } | null>(null);
  useVisualViewportInset();

  const anchored = threads.filter(
    (thread) => thread.start !== null && thread.end !== null,
  );
  const paintKey = anchored
    .map((thread) => `${thread.threadId}:${thread.start}:${thread.end}`)
    .join("|");

  // The server's offsets are offsets into docText, which is the page's
  // indexText: the markers carry data-quote-skip, so they are not in it.
  useEffect(() => {
    const api = registry();
    const at = element();
    if (!api || !at) return;
    const index = indexText(at);
    const ranges = anchored
      .map((thread) => {
        // Placed again against the page's own text, by the server's rule,
        // so the tint lands where the marker does.
        const place = anchorQuote(index.text, thread);
        return place ? rangeOf(index, place) : null;
      })
      .filter((range): range is QuoteRange => range !== null);
    api.highlights.set(PAINT, new api.Highlight(...ranges));
    return () => api.highlights.delete(PAINT);
  }, [paintKey, body]);

  // A link to a card (#thread-…) marks its quote in the text.
  useEffect(() => {
    const api = registry();
    const at = element();
    const id = location.hash.startsWith("#thread-")
      ? location.hash.slice("#thread-".length)
      : location.hash.startsWith("#marker-")
        ? location.hash.slice("#marker-".length)
        : null;
    const thread = id ? anchored.find((t) => t.threadId === id) : undefined;
    if (!api || !at || !thread) return;
    const index = indexText(at);
    const place = anchorQuote(index.text, thread);
    const range = place ? rangeOf(index, place) : null;
    if (range) api.highlights.set(ACTIVE, new api.Highlight(range));
    return () => api.highlights.delete(ACTIVE);
  }, [location.hash, paintKey]);

  useEffect(() => {
    if (!canComment) return;
    const doc = element()?.ownerDocument;
    if (!doc) return;
    let frame = 0;
    const update = () => {
      browser.cancelAnimationFrame(frame);
      frame = browser.requestAnimationFrame(() => {
        const at = element();
        const selection = doc.getSelection();
        if (
          !at ||
          !selection ||
          selection.isCollapsed ||
          !selection.rangeCount
        ) {
          setOffer(null);
          return;
        }
        const range = selection.getRangeAt(0);
        const quote = quoteOf(indexText(at), at, range);
        if (!quote) {
          setOffer(null);
          return;
        }
        const box = range.getBoundingClientRect();
        const frameBox = at.getBoundingClientRect();
        setOffer({
          quote,
          wide: browser.innerWidth >= WIDE,
          // Below the selection: a phone's own menu sits above it.
          top: box.bottom - frameBox.top + 8,
          left: Math.max(
            0,
            Math.min(box.left - frameBox.left, frameBox.width - 220),
          ),
        });
      });
    };
    doc.addEventListener("selectionchange", update);
    return () => {
      browser.cancelAnimationFrame(frame);
      doc.removeEventListener("selectionchange", update);
    };
  }, [canComment]);

  const tooLong = offer ? offer.quote.quote.length > QUOTE_MAX : false;
  const start = () => {
    if (!offer || tooLong) return;
    const kept = readDraft(docId);
    writeDraft(docId, { ...offer.quote, body: kept?.body });
    element()?.ownerDocument.getSelection()?.removeAllRanges();
    setOffer(null);
    navigate(commentHref, { preventScrollReset: true });
  };
  const button = offer ? (
    <Button
      disabled={tooLong}
      onClick={start}
      // Keep the selection: a press on the button would clear it.
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => event.preventDefault()}
      size="sm"
      type="button"
    >
      {tooLong ? "Select up to 2,000 characters" : "Comment"}
    </Button>
  ) : null;

  return (
    <div className="doc-body relative" data-doc-body ref={root}>
      {children}
      <ReaderBody label="Doc text">
        <MentionTitles text={body}>
          <Markdown plugins={[[rehypeDocMarkers, { markers }]]}>
            {body}
          </Markdown>
        </MentionTitles>
      </ReaderBody>
      {offer && offer.wide ? (
        <div
          className="doc-comment-offer"
          data-quote-skip
          style={{ top: offer.top, left: offer.left }}
        >
          {button}
        </div>
      ) : null}
      {offer && !offer.wide ? (
        <div className="doc-bottom-bar" data-quote-skip>
          <span className="doc-bottom-bar-quote">
            “{offer.quote.quote.slice(0, 60)}
            {offer.quote.quote.length > 60 ? "…" : ""}”
          </span>
          {button}
        </div>
      ) : null}
    </div>
  );
}

type Card = {
  style: {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): string;
  };
  getAttribute(name: string): string | null;
  getBoundingClientRect(): Box;
};
type Rail = Card & { children: ArrayLike<Card>; ownerDocument: ReaderDocument };

/**
 * Beside the body, each anchored card starts level with the first line of
 * its quote, or under the card above it when that one reaches further down
 * (ADR-0029, amendment of 2026-12-13). The cards keep `fetch`'s order, which
 * is document order after the whole-doc and detached ones, so placing them
 * only ever adds space above a card. Under the body, or with the body's
 * editor open, they stack. Placed again when the body, a card or the window
 * changes size, so an open reply pushes the cards under it down.
 */
function usePlacedBesideQuotes(
  list: RefObject<HTMLOListElement | null>,
  threads: DocThread[],
  enabled: boolean,
) {
  const key = threads
    .map((thread) => `${thread.threadId}:${thread.start}:${thread.end}`)
    .join("|");
  useEffect(() => {
    const rail = list.current as unknown as Rail | null;
    const doc = rail?.ownerDocument as
      | (ReaderDocument & { querySelector(selector: string): unknown })
      | undefined;
    if (!rail || !doc) return;
    const cards = () => Array.from(rail.children);
    const clear = () => {
      for (const card of cards()) card.style.removeProperty("--placed");
    };
    if (!enabled) return clear;
    const byId = new Map(threads.map((thread) => [thread.threadId, thread]));
    let frame = 0;
    const place = () => {
      const body = doc.querySelector("[data-doc-body]") as ReaderRoot | null;
      if (!body) return clear();
      // Under the body the stylesheet ignores the offsets, so they are kept
      // for when the rail is beside it again: a pane closing puts it back in
      // the same layout pass, before this runs. Measured rather than a
      // breakpoint, because a pane beside the doc narrows the page.
      if (
        rail.getBoundingClientRect().left <
        body.getBoundingClientRect().left + body.getBoundingClientRect().width
      )
        return;
      clear();
      // One read, then one write: each card's top is where it stacks plus
      // the shift carried down from the cards above, and the shift grows
      // to whatever this card's quote needs. A write per card would lay
      // the page out once per thread.
      const index = indexText(body);
      const wanted = cards().map((card) => {
        const thread = byId.get(card.getAttribute("data-thread") ?? "");
        if (!thread || thread.start === null || thread.end === null)
          return { card, need: 0 };
        const at = anchorQuote(index.text, thread);
        const range = at ? rangeOf(index, at) : null;
        return {
          card,
          need: range
            ? range.getBoundingClientRect().top -
              card.getBoundingClientRect().top
            : 0,
        };
      });
      let shift = 0;
      for (const { card, need } of wanted) {
        const margin = Math.round(Math.max(0, need - shift));
        if (margin) card.style.setProperty("--placed", `${margin}px`);
        shift += margin;
      }
    };
    const schedule = () => {
      browser.cancelAnimationFrame(frame);
      frame = browser.requestAnimationFrame(place);
    };
    place();
    const body = doc.querySelector("[data-doc-body]");
    const observer = browser.ResizeObserver
      ? new browser.ResizeObserver(schedule)
      : null;
    if (body) observer?.observe(body);
    for (const card of cards()) observer?.observe(card);
    browser.addEventListener("resize", schedule);
    return () => {
      browser.cancelAnimationFrame(frame);
      observer?.disconnect();
      browser.removeEventListener("resize", schedule);
      clear();
    };
  }, [key, enabled]);
}

/** Threads in `fetch`'s order, as cards; a resolved one becomes a line (P5). */
export function ThreadList({
  docId,
  threads,
  markers,
  action,
  replying,
  readOnly,
  revisionHref,
  beside = false,
}: {
  docId: string;
  threads: DocThread[];
  markers: Marker[];
  action: string;
  replying: string | undefined;
  readOnly: boolean;
  revisionHref: (revision: number) => string;
  /** Place each anchored card level with its quote when beside the body. */
  beside?: boolean;
}) {
  const list = useRef<HTMLOListElement>(null);
  // The loader's order, which is `fetch`'s, so a thread written here lands
  // at its quote. A thread resolved here stays where it was, as one line,
  // until the page is left: the loader no longer lists it as open, and a
  // card that vanished on Resolve would move every card under it (P4, P5).
  const [shown, setShown] = useState(threads);
  useEffect(() => {
    setShown((before) => {
      const open = new Set(threads.map((thread) => thread.threadId));
      const next = [...threads];
      before.forEach((thread, index) => {
        if (open.has(thread.threadId)) return;
        // After the nearest card above it that is still shown.
        let at = 0;
        for (let above = index - 1; above >= 0; above -= 1) {
          const found = next.findIndex(
            (one) => one.threadId === before[above].threadId,
          );
          if (found >= 0) {
            at = found + 1;
            break;
          }
        }
        next.splice(at, 0, { ...thread, state: "resolved" as const });
      });
      return next;
    });
  }, [threads]);
  const number = new Map(
    markers.map((marker) => [marker.threadId, marker.number]),
  );
  usePlacedBesideQuotes(list, shown, beside && shown.length > 0);
  if (!shown.length) return null;
  return (
    <ol aria-label="Comments" className="doc-threads" ref={list}>
      {shown.map((thread) => (
        <ThreadCard
          action={action}
          docId={docId}
          key={thread.threadId}
          number={number.get(thread.threadId)}
          readOnly={readOnly}
          replying={replying === thread.threadId}
          revisionHref={revisionHref}
          thread={thread}
        />
      ))}
    </ol>
  );
}

function ThreadCard({
  thread,
  number,
  action,
  replying,
  readOnly,
  revisionHref,
}: {
  docId: string;
  thread: DocThread;
  number: number | undefined;
  action: string;
  replying: boolean;
  readOnly: boolean;
  revisionHref: (revision: number) => string;
}) {
  const state = useFetcher<{ saved?: boolean; error?: string }>();
  const reply = useFetcher<{ saved?: boolean; error?: string }>();
  const hydrated = useHydrated();
  const [open, setOpen] = useState(replying);
  const [text, setText] = useState("");
  const replyForm = useRef<HTMLFormElement>(null);
  const posted = state.formData?.get("intent");
  const resolved =
    posted === "resolve"
      ? true
      : posted === "reopen"
        ? false
        : thread.state === "resolved";
  useEffect(() => {
    if (reply.state === "idle" && reply.data?.saved) {
      setOpen(false);
      setText("");
    }
  }, [reply.state, reply.data]);
  const id = `thread-${thread.threadId}`;
  if (resolved)
    return (
      <li
        className="doc-thread doc-thread-resolved"
        data-thread={thread.threadId}
        id={id}
      >
        <state.Form action={action} method="post" preventScrollReset>
          <input name="thread" type="hidden" value={thread.threadId} />
          <ViaFetcher />
          <span className="muted">
            {thread.quote ? `“${clip(thread.quote, 48)}” · ` : ""}Resolved
            {thread.resolvedBy === "agent" ? " by an agent" : " by you"}
          </span>
          {readOnly ? null : (
            <>
              {" · "}
              <Button name="intent" type="submit" value="reopen" variant="link">
                Reopen
              </Button>
            </>
          )}
        </state.Form>
      </li>
    );
  const shownComments = thread.comments;
  return (
    <li
      className="doc-thread"
      data-thread={thread.threadId}
      data-waiting={thread.waitingOn ?? undefined}
      id={id}
    >
      {thread.anchored === false ? (
        <p className="doc-thread-detached">
          No longer in the text · from{" "}
          <Link to={revisionHref(thread.revision)}>
            revision {thread.revision}
          </Link>
        </p>
      ) : null}
      {thread.quote ? (
        <blockquote className="doc-thread-quote">
          {number !== undefined ? (
            <span aria-hidden className="doc-thread-number">
              {number}
            </span>
          ) : null}
          {thread.quote}
        </blockquote>
      ) : null}
      {thread.olderComments ? (
        <p className="muted text-sm">
          {thread.olderComments} earlier{" "}
          {thread.olderComments === 1 ? "comment" : "comments"}
        </p>
      ) : null}
      {shownComments.map((comment) => (
        <div className="doc-comment" key={comment.commentId}>
          <Markdown>{comment.body}</Markdown>
          <p className="doc-comment-by">
            {comment.by} ·{" "}
            <time dateTime={new Date(comment.at * 1000).toISOString()}>
              {stamp(comment.at)}
            </time>
          </p>
        </div>
      ))}
      {readOnly ? null : (
        <div className="doc-thread-actions">
          {open ? null : hydrated ? (
            <Button onClick={() => setOpen(true)} type="button" variant="link">
              + Reply
            </Button>
          ) : (
            <Link preventScrollReset to={`?reply=${thread.threadId}#${id}`}>
              + Reply
            </Link>
          )}
          <state.Form
            action={action}
            className="contents"
            method="post"
            preventScrollReset
          >
            <input name="thread" type="hidden" value={thread.threadId} />
            <ViaFetcher />
            <Button name="intent" type="submit" value="resolve" variant="link">
              Resolve
            </Button>
          </state.Form>
          {number !== undefined ? (
            <a href={`#marker-${thread.threadId}`}>Show in text</a>
          ) : null}
        </div>
      )}
      {open && !readOnly ? (
        <reply.Form
          action={action}
          className="doc-reply"
          method="post"
          preventScrollReset
          ref={replyForm}
        >
          <input name="intent" type="hidden" value="reply" />
          <input name="thread" type="hidden" value={thread.threadId} />
          <ViaFetcher />
          <textarea
            aria-label="Reply"
            autoFocus={hydrated}
            name="body"
            onChange={(event) => setText(event.target.value)}
            onKeyDown={sendOnModEnter(replyForm)}
            required
            rows={3}
            value={hydrated ? text : undefined}
          />
          {reply.data?.error && reply.state === "idle" ? (
            <p role="alert">{reply.data.error}</p>
          ) : null}
          <div className="doc-form-actions">
            <Button disabled={hydrated && !text.trim()} size="sm" type="submit">
              Reply
            </Button>
            {hydrated ? (
              <Button
                onClick={() => {
                  setOpen(false);
                  setText("");
                }}
                size="sm"
                type="button"
                variant="ghost"
              >
                Cancel
              </Button>
            ) : (
              <Link to={`#${id}`}>Cancel</Link>
            )}
          </div>
        </reply.Form>
      ) : null}
    </li>
  );
}

/**
 * The comment modal, `?comment=new` (P15): the quote the owner selected, or
 * none for a comment on the whole doc, and one field. Without scripting
 * there is no selection, so a quote field takes a pasted passage instead.
 */
export function CommentModal({
  docId,
  action,
  revision,
  closeHref,
  refused,
}: {
  docId: string;
  action: string;
  revision: number;
  closeHref: string;
  refused: { error: string; draft: CommentDraft } | null;
}) {
  const navigate = useNavigate();
  const hydrated = useHydrated();
  const form = useRef<HTMLFormElement>(null);
  const [draft, setDraft] = useState<CommentDraft>(refused?.draft ?? {});
  useEffect(() => {
    // Sending cleared the stored draft; a refusal hands it back, and the
    // reload its message asks for must find it (ADR-0029, failure states).
    if (refused) writeDraft(docId, refused.draft);
    else setDraft(readDraft(docId) ?? {});
  }, [docId, refused]);
  const update = (change: CommentDraft) => {
    const next = { ...draft, ...change };
    setDraft(next);
    writeDraft(docId, next);
  };
  const close = () => {
    writeDraft(docId, null);
    navigate(closeHref, { replace: true, preventScrollReset: true });
  };
  return (
    <Modal
      closeHref={closeHref}
      mobileSheet
      onClose={close}
      open
      title="Comment"
    >
      <Form
        action={action}
        className="grid gap-3 *:m-0"
        method="post"
        // Sent, the draft is the server's: a refusal hands it back, and a
        // saved comment must not reopen in the next one.
        onSubmit={() => writeDraft(docId, null)}
        preventScrollReset
        ref={form}
      >
        <input name="intent" type="hidden" value="comment" />
        <input name="revision" type="hidden" value={revision} />
        {refused ? <p role="alert">{refused.error}</p> : null}
        {hydrated ? (
          <>
            {draft.quote ? (
              <blockquote className="doc-thread-quote">
                {draft.quote}
              </blockquote>
            ) : (
              <p className="muted">
                On the whole doc. To comment on a passage, select it in the
                text.
              </p>
            )}
            <input name="quote" type="hidden" value={draft.quote ?? ""} />
            <input name="prefix" type="hidden" value={draft.prefix ?? ""} />
            <input name="suffix" type="hidden" value={draft.suffix ?? ""} />
          </>
        ) : (
          <label className="grid gap-1">
            <span>Passage (optional)</span>
            <textarea
              defaultValue={refused?.draft.quote}
              name="quote"
              placeholder="Paste the words you mean, from one paragraph"
              rows={2}
            />
          </label>
        )}
        <label className="grid gap-1">
          <span className="sr-only">Comment</span>
          <textarea
            aria-label="Comment"
            autoFocus
            defaultValue={hydrated ? undefined : refused?.draft.body}
            name="body"
            onChange={
              hydrated
                ? (event) => update({ body: event.target.value })
                : undefined
            }
            onKeyDown={sendOnModEnter(form)}
            required
            rows={5}
            value={hydrated ? (draft.body ?? "") : undefined}
          />
        </label>
        <div className="doc-form-actions">
          <Button disabled={hydrated && !draft.body?.trim()} type="submit">
            Comment
          </Button>
          {hydrated ? (
            <Button onClick={close} type="button" variant="ghost">
              Cancel
            </Button>
          ) : (
            <Link to={closeHref}>Cancel</Link>
          )}
        </div>
      </Form>
    </Modal>
  );
}

/**
 * The body's editor, standing in the body's box at its width and at least
 * its rendered height (P6). Save posts the body and the revision it was
 * opened on, nothing else (P2).
 */
export function BodyEditor({
  action,
  body,
  revision,
  cancelHref,
  refused,
}: {
  action: string;
  body: string;
  revision: number;
  cancelHref: string;
  refused: {
    error: string;
    draft: string;
    current: number;
    currentHref: string;
  } | null;
}) {
  const location = useLocation();
  const height = (location.state as { bodyHeight?: number } | null)?.bodyHeight;
  useVisualViewportInset();
  return (
    <Form
      action={action}
      className="doc-editor"
      method="post"
      preventScrollReset
    >
      <input name="intent" type="hidden" value="body" />
      <input name="revision" type="hidden" value={revision} />
      {refused ? (
        <p className="doc-alert" role="alert">
          {refused.error}{" "}
          <a href={refused.currentHref} rel="noreferrer" target="_blank">
            Open revision {refused.current}
          </a>
        </p>
      ) : null}
      <textarea
        aria-label="Body"
        autoFocus
        className="doc-editor-text"
        defaultValue={refused?.draft ?? body}
        name="value"
        style={height ? { minHeight: height } : undefined}
      />
      <div className="doc-editor-actions">
        <Button disabled={Boolean(refused)} type="submit">
          Save
        </Button>
        <Link preventScrollReset to={cancelHref}>
          Cancel
        </Link>
      </div>
    </Form>
  );
}

/** The pen: a link to `?edit=body`, carrying the body's height when it can. */
export function EditBodyLink({ href }: { href: string }) {
  const navigate = useNavigate();
  return (
    <Link
      className="doc-pen"
      data-quote-skip
      onClick={(event) => {
        const box = (
          event.currentTarget as unknown as {
            parentElement: {
              getBoundingClientRect(): { height: number };
            } | null;
          }
        ).parentElement?.getBoundingClientRect();
        event.preventDefault();
        navigate(href, {
          preventScrollReset: true,
          state: box ? { bodyHeight: Math.round(box.height) } : undefined,
        });
      }}
      preventScrollReset
      to={href}
    >
      ✎ Edit
    </Link>
  );
}

export function CopyText({ value }: { value: string }) {
  const hydrated = useHydrated();
  const [copied, setCopied] = useState<boolean | null>(null);
  if (!hydrated) return null;
  return (
    <>
      <Button
        onClick={async () => {
          try {
            await browser.navigator?.clipboard?.writeText(value);
            setCopied(true);
          } catch {
            setCopied(false);
          }
        }}
        size="sm"
        type="button"
        variant="outline"
      >
        {copied ? "Copied" : "Copy"}
      </Button>
      {copied === false ? (
        <p className="muted" role="status">
          Copy was refused. Select the prompt and copy it.
        </p>
      ) : null}
    </>
  );
}

function clip(text: string, length: number): string {
  return text.length > length ? `${text.slice(0, length)}…` : text;
}

/** "11 Dec 14:02", UTC so the server's render matches the browser's. */
export function stamp(seconds: number): string {
  const at = new Date(seconds * 1000);
  return `${at.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })} ${at.toISOString().slice(11, 16)}`;
}
