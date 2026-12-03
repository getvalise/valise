import { describe, expect, it } from "vitest";
import { legalLinks } from "~/features/legal/legal-footer";

// The sign-in and invite forms link getvalise.dev's documents only when
// LEGAL_ORIGIN names an https origin. docs/operations/legal-pages.md.
describe("legalLinks", () => {
  it("builds the three document URLs under the origin", () => {
    expect(legalLinks("https://getvalise.dev")).toEqual({
      privacy: "https://getvalise.dev/privacy/",
      terms: "https://getvalise.dev/terms/",
      support: "https://getvalise.dev/support/",
    });
    expect(legalLinks(" https://getvalise.dev/some/path ")?.terms).toBe(
      "https://getvalise.dev/terms/",
    );
  });

  it("shows nothing for a Valise that does not name one", () => {
    expect(legalLinks(undefined)).toBeNull();
    expect(legalLinks("")).toBeNull();
    expect(legalLinks("   ")).toBeNull();
    expect(legalLinks("not a url")).toBeNull();
    expect(legalLinks("http://getvalise.dev")).toBeNull();
    expect(legalLinks("javascript:alert(1)")).toBeNull();
  });
});
