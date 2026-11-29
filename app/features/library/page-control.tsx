import { useId, useState } from "react";
import { Form } from "react-router";
import { Icon } from "~/components/icon";
import { ButtonGroup } from "~/components/ui/button-group";

export type PageState = { visibility: "public" | "private"; url: string };

const CHOICES = [
  { value: "off", label: "Off" },
  { value: "private", label: "Private" },
  { value: "public", label: "Public" },
] as const;

/**
 * An HTML file's page, ADR-0026: one control with three values. Choosing
 * Private or Public publishes at once and Off takes the page down, so the
 * control that did it undoes it (P12). Each value is a submit button, so it
 * works before hydration.
 */
export function PageControl({
  action,
  id,
  title,
  page,
}: {
  action: string;
  id: string;
  title: string;
  page: PageState | null;
}) {
  const heading = useId();
  const current = page?.visibility ?? "off";
  return (
    <section aria-labelledby={heading} className="stack library-page">
      <h4 className="library-page-heading" id={heading}>
        Page
      </h4>
      <Form action={action} method="post" preventScrollReset>
        <input name="intent" type="hidden" value="asset-page" />
        <input name="id" type="hidden" value={id} />
        <ButtonGroup aria-label={`Page for ${title}`}>
          {CHOICES.map((choice) => (
            <button
              aria-pressed={current === choice.value}
              className={
                current === choice.value ? "button small" : "ghost small"
              }
              key={choice.value}
              name="visibility"
              type="submit"
              value={choice.value}
            >
              {choice.label}
            </button>
          ))}
        </ButtonGroup>
      </Form>
      {page === null ? (
        <p className="muted">
          Private opens only for you. Public opens for anyone with the link.
        </p>
      ) : page.visibility === "private" ? (
        <p className="row library-page-line">
          <span className="muted">Only you, signed in.</span>
          <a href={page.url} rel="noopener" target="_blank">
            Open page
          </a>
        </p>
      ) : (
        <div className="row library-page-line">
          <code className="library-page-url">{page.url}</code>
          <CopyLink url={page.url} />
          <a href={page.url} rel="noopener noreferrer" target="_blank">
            Open page
          </a>
        </div>
      )}
      {page ? (
        <p className="muted">
          Off removes the link; publishing again makes a new one.
        </p>
      ) : null}
    </section>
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
