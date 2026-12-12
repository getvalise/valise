import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CHROME_EXTENSION_OPTIONAL_SCOPES,
  chromeExtensionGrant,
} from "../../app/auth/chrome-extension";
import {
  consentGrant,
  grantedScopes,
  normalizeMcpScopes,
} from "../../app/auth/scopes";

/**
 * A grant holding all of Valise's first seven scopes is read as the whole
 * case and widens as the vocabulary grows (ADR-0004, 2026-12-12). Each
 * first-party client that names its scopes must therefore never name all
 * seven, or it would silently get the whole case. These are the strings each
 * client sends, so a client that starts asking for `skills:write` fails here.
 */
/** A string constant as the client's source defines it. */
function constant(file: string, pattern: RegExp): string {
  return pattern.exec(readFileSync(file, "utf8"))?.[1] ?? "";
}
const CLI_SCOPES = constant(
  "clients/valise-cli/auth.mjs",
  /export const CLI_SCOPES =\s*"([^"]+)"/,
);
const WRITE_SCOPES = constant(
  "clients/valise-cli/auth.mjs",
  /export const WRITE_SCOPES =\s*"([^"]+)"/,
);
const macAppScopes = constant(
  "clients/valise-mac/Sources/ValiseCore/AppAPI.swift",
  /appScopes = "([^"]+)"/,
);

describe("first-party clients keep exactly the scopes they name", () => {
  it.each([
    ["valise login", CLI_SCOPES],
    ["valise login --write", `${CLI_SCOPES} ${WRITE_SCOPES}`],
    ["the Mac app", macAppScopes],
  ])("%s", (_client, requested) => {
    expect(requested).not.toMatch(/^ |^$| $/);
    const stored = consentGrant(requested.split(" "));
    expect(stored).toEqual(normalizeMcpScopes(requested.split(" ")));
    expect(grantedScopes(stored)).toEqual(stored);
  });

  it("the Chrome extension, with every optional scope", () => {
    const stored = chromeExtensionGrant(CHROME_EXTENSION_OPTIONAL_SCOPES);
    expect(grantedScopes(stored)).toEqual(stored);
  });
});
