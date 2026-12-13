import { createContext, type ReactNode, useContext, useEffect } from "react";
import { Link, useFetcher } from "react-router";
import { Icon } from "~/components/icon";
import {
  type Mention,
  mentionedIds,
  mentionHref,
  mentionKind,
} from "~/concepts/mentions";

/**
 * The titles and states of the to-dos and memories a page's bodies mention.
 * `/todos` reads them in its loader, because its rows' previews need them;
 * anywhere else `MentionTitles` asks `/mentions` once the Markdown is on
 * screen.
 */
export const Mentions = createContext<Record<string, Mention>>({});

/**
 * Titles for the mentions in `text` that the page did not supply, fetched
 * after the first paint: a memory's, skill's or doc's pane, or a to-do opened
 * outside the loaded list. Until they land each card names its short id, at
 * the same height, so the paragraph does not move vertically (P4).
 */
export function MentionTitles({
  text,
  children,
}: {
  text: string;
  children: ReactNode;
}) {
  const known = useContext(Mentions);
  const missing = mentionedIds([text]).filter((id) => !(id in known));
  const query = missing.map((id) => `id=${encodeURIComponent(id)}`).join("&");
  const fetcher = useFetcher<{ mentions: Record<string, Mention> }>();
  const { load } = fetcher;
  useEffect(() => {
    if (query) load(`/mentions?${query}`);
  }, [query, load]);
  const fetched = fetcher.data?.mentions;
  // Always a provider, so the titles landing re-render the cards without
  // remounting the body around them.
  return (
    <Mentions.Provider value={fetched ? { ...known, ...fetched } : known}>
      {children}
    </Mentions.Provider>
  );
}

/**
 * Where a card links. `/todos?open=…` or `/memories?open=…` by default; a
 * doc opens the item in the pane beside it instead (ADR-0029, amendment of
 * 2026-12-13), so the doc stays where it was read.
 */
export const MentionHref = createContext<(id: string) => string>(mentionHref);

const KINDS = {
  todo: { icon: "todos", noun: "To-do" },
  memory: { icon: "memory", noun: "Memory" },
} as const;

/**
 * A to-do or memory named in prose, drawn as the thing it names: its icon,
 * its title and its state or type, linking to it, as Jira and Confluence
 * draw a ticket key. One line, never wider than its paragraph; a long title
 * truncates and keeps the whole of it in the tooltip. P7.
 */
export function MentionCard({ id }: { id: string }) {
  const mention = useContext(Mentions)[id];
  const href = useContext(MentionHref);
  const kind = mentionKind(id);
  const { icon, noun } = KINDS[kind];
  const at = id.indexOf("_") + 1;
  const title = mention?.title ?? `${noun} ${id.slice(at, at + 8)}`;
  return (
    <Link
      className="mention"
      data-kind={kind}
      // A card, not text: a quote taken from the page leaves it out, as
      // docText does. ADR-0029.
      data-quote-skip=""
      data-state={mention?.state}
      preventScrollReset
      title={mention ? `${mention.title} (${mention.state})` : id}
      to={href(id)}
    >
      <Icon name={icon} size={13} />
      <span className="mention-title">{title}</span>
      {mention ? <span className="mention-state">{mention.state}</span> : null}
    </Link>
  );
}
