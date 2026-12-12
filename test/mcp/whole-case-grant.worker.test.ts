import { describe, expect, it } from "vitest";
import { mcpPrincipal } from "~/auth/principal";
import { type McpScope, WHOLE_CASE_SCOPES } from "~/auth/scopes";

/**
 * A whole-case consent covers scopes added after it (owner decision of
 * 2026-12-12, ADR-0004): the grant is read with today's whole case, so a new
 * tool needs no second consent. A client that named its scopes keeps them.
 */

/** An OAuth request's context as the provider hands it to the Worker. */
function oauthContext(scope: readonly string[]): ExecutionContext {
  return {
    auth: { scope: [...scope], clientId: "client-a" },
    props: { userId: "local", chromeExtensionId: null },
  } as unknown as ExecutionContext;
}

/** The whole case as a consent stored it before docs existed. */
const BEFORE_DOCS = WHOLE_CASE_SCOPES.filter(
  (scope) => scope !== "docs:read" && scope !== "docs:write",
);

describe("a whole-case grant", () => {
  it("covers scopes added after its consent", () => {
    const principal = mcpPrincipal(oauthContext(BEFORE_DOCS));
    expect(principal?.scopes).toContain("docs:write");
    expect(principal?.scopes).toEqual([...WHOLE_CASE_SCOPES]);
  });

  it("covers them for the oldest grant, the seven scopes Valise started with", () => {
    const principal = mcpPrincipal(
      oauthContext([
        "search:read",
        "todos:read",
        "todos:write",
        "memories:read",
        "memories:write",
        "skills:read",
        "skills:write",
      ]),
    );
    expect(principal?.scopes).toEqual([...WHOLE_CASE_SCOPES]);
  });

  it("never gains the scopes a client holds only by naming them", () => {
    const principal = mcpPrincipal(oauthContext(BEFORE_DOCS));
    expect(principal?.scopes).not.toContain("hooks:exec");
    expect(principal?.scopes).not.toContain("telemetry:write");
  });
});

describe("a grant that named its scopes", () => {
  it.each<[string, McpScope[]]>([
    ["the CLI", ["transcripts:write"]],
    [
      "the CLI with --write",
      [
        "todos:read",
        "todos:write",
        "memories:read",
        "memories:write",
        "assets:read",
        "assets:write",
        "sources:read",
        "sources:write",
        "docs:read",
        "docs:write",
      ],
    ],
    ["the Chrome extension", ["assets:read", "assets:write", "sources:write"]],
    ["the hook runner", ["hooks:exec"]],
  ])("keeps exactly what %s named", (_client, named) => {
    expect(mcpPrincipal(oauthContext(named))?.scopes).toEqual(named);
  });
});
