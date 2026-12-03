/**
 * Privacy, Terms and Support under the sign-in and invite forms. The
 * documents are getvalise.dev's (`/privacy/`, `/terms/`, `/support/`), since
 * they describe the hosted service and not the software: a Valise someone
 * else hosts would otherwise link its members to the operator's policy.
 * `LEGAL_ORIGIN` names the site; without it the links are not shown.
 * docs/operations/legal-pages.md.
 */

export type LegalLinks = { privacy: string; terms: string; support: string };

/** The three document URLs under `LEGAL_ORIGIN`, or null when it is unset or not an https origin. */
export function legalLinks(origin: string | undefined): LegalLinks | null {
  const value = origin?.trim();
  if (!value) return null;
  let base: URL;
  try {
    base = new URL(value);
  } catch {
    return null;
  }
  if (base.protocol !== "https:") return null;
  const at = (path: string) => new URL(path, base.origin).href;
  return {
    privacy: at("/privacy/"),
    terms: at("/terms/"),
    support: at("/support/"),
  };
}

export function LegalFooter({ links }: { links: LegalLinks | null }) {
  if (links === null) return null;
  return (
    <nav aria-label="Legal" className="legal-footer">
      <a href={links.privacy}>Privacy</a>
      <a href={links.terms}>Terms</a>
      <a href={links.support}>Support</a>
    </nav>
  );
}
