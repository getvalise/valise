import type { ReactNode } from "react";

/**
 * The public documents the stores ask for: /privacy, /terms and /support.
 * They are read signed out, by store reviewers as much as by members, so they
 * have no loader, no sidebar and no session. docs/operations/legal-pages.md
 * holds the interaction contract and the file behind every claim.
 */

export const LEGAL_LINKS = [
  { href: "/privacy", label: "Privacy" },
  { href: "/terms", label: "Terms" },
  { href: "/support", label: "Support" },
] as const;

/**
 * A fact only the owner can supply: the legal entity, an address, a contact
 * address, the governing law. Rendered as a visible bracketed marker so an
 * unfilled one cannot pass for text. `grep -rn "<Owner>" app` lists them.
 */
export function Owner({ children }: { children: string }) {
  return <mark className="owner-placeholder">[OWNER: {children}]</mark>;
}

export function LegalPage({
  title,
  lede,
  children,
}: {
  title: string;
  lede: ReactNode;
  children: ReactNode;
}) {
  return (
    <article className="legal card">
      <header className="legal-header">
        <p className="eyebrow">
          <a href="/">Valise</a>
        </p>
        <h1>{title}</h1>
        <p className="lead">{lede}</p>
        <p className="muted">
          Last updated <Owner>effective date</Owner>
        </p>
      </header>
      {children}
      <LegalFooter current={title} />
    </article>
  );
}

/** The three documents and the way back in, under every one of them and the sign-in form. */
export function LegalFooter({ current }: { current?: string }) {
  return (
    <nav aria-label="Legal" className="legal-footer">
      {LEGAL_LINKS.map((link) => (
        <a
          aria-current={
            current?.toLowerCase().startsWith(link.label.toLowerCase())
              ? "page"
              : undefined
          }
          href={link.href}
          key={link.href}
        >
          {link.label}
        </a>
      ))}
    </nav>
  );
}
