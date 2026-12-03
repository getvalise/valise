import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useFetcher, useLocation } from "react-router";
import {
  Editable,
  editKey,
  usePendingValue,
  ViaFetcher,
} from "~/components/editable";
import { Button } from "~/components/ui/button";
import {
  findQuote,
  indexText,
  type Quote,
  type QuoteDocument,
  type QuoteNode,
  type QuoteRange,
  quoteOf,
  rangeOf,
} from "~/features/library/text-quote";

/**
 * Highlighting in the reader, ADR-0015 amendment of 2026-12-03. Select text
 * in the notes or the article and a Highlight button appears at the
 * selection; the passage paints at once and the list under the text gains
 * it. Saved passages paint with the CSS Custom Highlight API, which adds no
 * node, so the Markdown the server rendered stays as it was. The list's
 * notes, Remove and Restore are form posts, so they work with scripting off
 * (P11); making a highlight needs a selection, so it needs scripting.
 */

export type ReaderHighlight = {
  highlightId: string;
  quote: string;
  prefix: string;
  suffix: string;
  note: string;
  removedAt: number | null;
};

const PAINT = "valise-highlight";
const ACTIVE = "valise-highlight-active";

type HighlightRegistry = {
  set(name: string, value: unknown): void;
  delete(name: string): void;
};
type HighlightConstructor = new (...ranges: QuoteRange[]) => unknown;

/* The browser this needs, by shape; the Worker's TypeScript has no lib.dom. */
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
};
type ReaderRoot = QuoteNode & {
  ownerDocument: ReaderDocument;
  getBoundingClientRect(): Box;
};
const browser = globalThis as unknown as {
  CSS?: { highlights?: HighlightRegistry };
  Highlight?: HighlightConstructor;
  requestAnimationFrame(callback: () => void): number;
  cancelAnimationFrame(handle: number): void;
  scrollTo?(options: { top: number; behavior: "smooth" }): void;
  scrollY: number;
  innerHeight: number;
};

/** The browser's highlight registry, or null where the API is missing. */
function registry(): {
  highlights: HighlightRegistry;
  Highlight: HighlightConstructor;
} | null {
  const css = browser.CSS;
  const Highlight = browser.Highlight;
  return css?.highlights && Highlight
    ? { highlights: css.highlights, Highlight }
    : null;
}

function scrollToRange(range: QuoteRange) {
  const box = range.getBoundingClientRect();
  browser.scrollTo?.({
    top: Math.max(0, browser.scrollY + box.top - browser.innerHeight / 3),
    behavior: "smooth",
  });
}

export function Highlighter({
  highlights,
  editing,
  action,
  children,
}: {
  /** Live and removed, oldest first; removed ones list with Restore. */
  highlights: ReaderHighlight[];
  /** The `?edit=` value, which opens one note's editor before hydration. */
  editing: string | undefined;
  /** The reader's own path, where every form posts. */
  action: string;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const element = () => root.current as unknown as ReaderRoot | null;
  const ranges = useRef(new Map<string, QuoteRange>());
  const location = useLocation();
  const create = useFetcher<{ error?: string }>({ key: "highlight-create" });
  const [offer, setOffer] = useState<{
    quote: Quote;
    top: number;
    left: number;
  } | null>(null);
  const [missing, setMissing] = useState<Set<string>>(new Set());

  // The posted quote paints before the save lands (P11).
  const posting = create.formData;
  const pending: ReaderHighlight | null =
    posting && posting.get("intent") === "highlight"
      ? {
          highlightId: "pending",
          quote: String(posting.get("quote") ?? ""),
          prefix: String(posting.get("prefix") ?? ""),
          suffix: String(posting.get("suffix") ?? ""),
          note: "",
          removedAt: null,
        }
      : null;
  const live = highlights.filter((h) => h.removedAt === null);
  const painted = pending ? [...live, pending] : live;
  const paintKey = painted
    .map((h) => `${h.highlightId}:${h.quote.length}:${h.prefix}`)
    .join("|");

  // Paint every live passage; note the ones the text no longer has.
  useEffect(() => {
    const api = registry();
    const at = element();
    if (!at) return;
    const index = indexText(at);
    const found = new Map<string, QuoteRange>();
    const lost = new Set<string>();
    for (const highlight of painted) {
      const place = findQuote(index, highlight);
      const range = place && rangeOf(index, place);
      if (range) found.set(highlight.highlightId, range);
      // With no text here at all (a page saved without its article),
      // nothing is "not found": the passage was never in Valise's copy.
      else if (highlight.highlightId !== "pending" && index.text.trim())
        lost.add(highlight.highlightId);
    }
    ranges.current = found;
    setMissing((before) =>
      before.size === lost.size && [...lost].every((id) => before.has(id))
        ? before
        : lost,
    );
    if (api) api.highlights.set(PAINT, new api.Highlight(...found.values()));
    return () => api?.highlights.delete(PAINT);
  }, [paintKey]);

  // A link to a passage (`#hl_…`, from the author page or the list) scrolls
  // to it in the text and marks it until another is chosen.
  const show = useCallback((id: string) => {
    const range = ranges.current.get(id);
    const api = registry();
    if (!range) return false;
    if (api) api.highlights.set(ACTIVE, new api.Highlight(range));
    scrollToRange(range);
    return true;
  }, []);
  useEffect(() => {
    const id = location.hash.slice(1);
    if (id.startsWith("hl_")) show(id);
    return () => registry()?.highlights.delete(ACTIVE);
  }, [location.hash, paintKey, show]);

  // Offer Highlight at a selection inside the text, and only there.
  useEffect(() => {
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
        // Below the selection: a phone's own selection menu sits above it.
        setOffer({
          quote,
          top: box.bottom - frameBox.top + 8,
          left: Math.max(
            0,
            Math.min(box.left - frameBox.left, frameBox.width - 120),
          ),
        });
      });
    };
    doc.addEventListener("selectionchange", update);
    return () => {
      browser.cancelAnimationFrame(frame);
      doc.removeEventListener("selectionchange", update);
    };
  }, []);

  const save = (quote: Quote) => {
    const form = new FormData();
    form.set("intent", "highlight");
    form.set("quote", quote.quote);
    form.set("prefix", quote.prefix);
    form.set("suffix", quote.suffix);
    form.set("via", "fetcher");
    create.submit(form, { method: "post", action, preventScrollReset: true });
    element()?.ownerDocument.getSelection()?.removeAllRanges();
    setOffer(null);
  };

  const error = create.state === "idle" ? create.data?.error : undefined;
  return (
    <>
      <div className="relative" data-highlight-root ref={root}>
        {children}
        {offer ? (
          <div
            className="reader-highlight-offer"
            style={{ top: offer.top, left: offer.left }}
          >
            <Button
              onClick={() => save(offer.quote)}
              // Keep the selection: a press on the button would clear it.
              onPointerDown={(event) => event.preventDefault()}
              onMouseDown={(event) => event.preventDefault()}
              size="sm"
              type="button"
            >
              Highlight
            </Button>
          </div>
        ) : null}
      </div>
      <p aria-live="polite" className="muted mt-3 mb-0">
        {error ? `The highlight was not saved: ${error}` : null}
      </p>
      <HighlightList
        action={action}
        editing={editing}
        highlights={highlights}
        missing={missing}
        onShow={show}
        pending={pending}
      />
    </>
  );
}

function HighlightList({
  highlights,
  pending,
  missing,
  editing,
  action,
  onShow,
}: {
  highlights: ReaderHighlight[];
  pending: ReaderHighlight | null;
  missing: Set<string>;
  editing: string | undefined;
  action: string;
  onShow: (id: string) => boolean;
}) {
  const shown = pending ? [...highlights, pending] : highlights;
  return (
    <section
      aria-labelledby="reader-highlights"
      className="reader-highlights mt-8 border-t border-border pt-4"
    >
      <h3 className="eyebrow mt-0 mb-2" id="reader-highlights">
        Highlights
      </h3>
      {shown.length ? (
        <ol aria-label="Highlights" className="m-0 list-none p-0">
          {shown.map((highlight) => (
            <HighlightRow
              action={action}
              editing={editing === editKey(highlight.highlightId, "note")}
              highlight={highlight}
              key={highlight.highlightId}
              missing={missing.has(highlight.highlightId)}
              onShow={onShow}
            />
          ))}
        </ol>
      ) : (
        <p className="muted m-0">
          None yet. Select a passage in the text above and choose Highlight.
        </p>
      )}
    </section>
  );
}

function HighlightRow({
  highlight,
  missing,
  editing,
  action,
  onShow,
}: {
  highlight: ReaderHighlight;
  missing: boolean;
  editing: boolean;
  action: string;
  onShow: (id: string) => boolean;
}) {
  const toggle = useFetcher();
  const posted = toggle.formData?.get("intent");
  const removed =
    posted === "highlight-remove"
      ? true
      : posted === "highlight-restore"
        ? false
        : highlight.removedAt !== null;
  const id = highlight.highlightId;
  const editHref = `${action}?edit=${encodeURIComponent(editKey(id, "note"))}`;
  const pendingNote = usePendingValue(editHref);
  const note = pendingNote ?? highlight.note;
  const saving = id === "pending";
  return (
    <li
      className="reader-highlight border-b border-border py-3 last:border-b-0"
      data-removed={removed || undefined}
      id={saving ? undefined : id}
    >
      <blockquote className="m-0 border-l-2 border-[var(--highlight)] pl-3">
        <a
          className="reader-highlight-quote text-foreground no-underline"
          href={`#${id}`}
          onClick={(event) => {
            if (onShow(id)) event.preventDefault();
          }}
        >
          {highlight.quote}
        </a>
      </blockquote>
      {saving ? (
        <p className="muted mt-1 mb-0 pl-[calc(0.75rem+2px)]">Saving…</p>
      ) : (
        <div className="mt-1 flex flex-wrap items-baseline gap-x-3 pl-[calc(0.75rem+2px)] text-sm">
          {removed ? null : (
            <Editable
              action={action}
              cancelHref={action}
              className="reader-highlight-note min-w-0 flex-1"
              defaultValue={highlight.note}
              editHref={editHref}
              editing={editing}
              empty={note ? undefined : "Add note"}
              hidden={{ intent: "highlight-note", id }}
              label="Note"
              multiline
              rows={3}
              save="optimistic"
            >
              <p className="m-0 whitespace-pre-line text-muted-foreground">
                {note}
              </p>
            </Editable>
          )}
          {missing && !removed ? (
            <span className="text-muted-foreground">
              Not found in the current text
            </span>
          ) : null}
          <toggle.Form action={action} method="post" preventScrollReset>
            <input name="id" type="hidden" value={id} />
            <ViaFetcher />
            <Button
              className="h-6 px-1"
              name="intent"
              size="sm"
              type="submit"
              value={removed ? "highlight-restore" : "highlight-remove"}
              variant="ghost"
            >
              {removed ? "Restore" : "Remove"}
            </Button>
          </toggle.Form>
        </div>
      )}
    </li>
  );
}
