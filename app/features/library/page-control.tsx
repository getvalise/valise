import { useId, useState } from "react";
import { Form } from "react-router";
import { Icon } from "~/components/icon";
import { Button } from "~/components/ui/button";

export type PageState = { visibility: "public" | "private"; url: string };

/**
 * An HTML file's sharing, ADR-0026 amendment of 2026-11-30. Every HTML file
 * already opens for its owner; this control only shares it at a public link
 * or stops sharing it. One button in one place, reversed by itself (P12);
 * each is a submit button, so it works before hydration.
 */
export function PageSharing({
  action,
  id,
  title,
  page,
}: {
  action: string;
  id: string;
  title: string;
  /** The public link when shared; null when not. */
  page: PageState | null;
}) {
  const heading = useId();
  const shared = page?.visibility === "public" ? page : null;
  return (
    <section aria-labelledby={heading} className="stack library-page">
      <h4 className="library-page-heading" id={heading}>
        Sharing
      </h4>
      {shared ? (
        <code className="library-page-url">{shared.url}</code>
      ) : (
        <p className="muted m-0">Not shared. Only you can open it.</p>
      )}
      <Form
        action={action}
        className="row library-page-line"
        method="post"
        preventScrollReset
      >
        <input name="intent" type="hidden" value="asset-page" />
        <input name="id" type="hidden" value={id} />
        {shared ? <CopyLink url={shared.url} /> : null}
        <button
          aria-label={`${shared ? "Stop sharing" : "Share a link to"} ${title}`}
          className="ghost small"
          name="visibility"
          type="submit"
          value={shared ? "private" : "public"}
        >
          {shared ? "Stop sharing" : "Share link"}
        </button>
      </Form>
    </section>
  );
}

/** Open page: the owner's view of any HTML file, in a new tab. */
export function OpenPage({
  assetId,
  title,
  primary = false,
}: {
  assetId: string;
  title: string;
  primary?: boolean;
}) {
  return (
    <Button
      asChild
      className="library-page-open"
      size="sm"
      variant={primary ? "default" : "outline"}
    >
      <a href={`/library/page/${assetId}`} rel="noopener" target="_blank">
        Open page
        <Icon name="external" size={12} />
        <span className="sr-only"> {title}</span>
      </a>
    </Button>
  );
}

/** Kind, size, version above 1 and when the current version was stored. */
export function PageMeta({
  kind,
  size,
  version,
  children,
}: {
  kind: string;
  size: string;
  version: number | null;
  /** The dated element, rendered by the caller's Day. */
  children: React.ReactNode;
}) {
  return (
    <p className="muted library-file-meta">
      {kind} · {size}
      {version !== null && version > 1 ? ` · v${version}` : ""}
      {" · "}
      {children}
    </p>
  );
}

/** Copies the link; without scripting the link is already on screen. */
function CopyLink({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="ghost small gap-1.5"
      onClick={() => {
        const clipboard = (
          globalThis as {
            navigator?: {
              clipboard?: { writeText(text: string): Promise<void> };
            };
          }
        ).navigator?.clipboard;
        if (!clipboard) return;
        void clipboard.writeText(url).then(
          () => setCopied(true),
          () => setCopied(false),
        );
      }}
      type="button"
    >
      <Icon name="copy" />
      {copied ? "Copied" : "Copy link"}
    </button>
  );
}
