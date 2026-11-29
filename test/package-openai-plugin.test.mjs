import assert from "node:assert/strict";
import { test } from "node:test";
import {
  directoryEntries,
  directoryProblems,
} from "../scripts/package-openai-plugin.mjs";
import { zip } from "../scripts/zip.mjs";

test("the directory package has no hooks, no scripts and no headers", () => {
  const { manifest, servers, entries } = directoryEntries();
  assert.deepEqual(directoryProblems(manifest, servers), []);
  const paths = entries.map(([path]) => path).sort();
  assert.ok(!paths.some((path) => /^(hooks|scripts)\//.test(path)), paths);
  assert.ok(paths.includes(".mcp.json"));
  assert.ok(paths.includes(manifest.interface.logo.replace(/^\.\//, "")));
  assert.equal(manifest.mcpServers, "./.mcp.json");
  assert.deepEqual(servers, {
    mcpServers: {
      valise: { type: "http", url: "https://app.valise.run/mcp" },
    },
  });
});

test("a header, a missing interface field or a long name is refused", () => {
  const { manifest, servers } = directoryEntries();
  const headed = {
    mcpServers: {
      valise: { ...servers.mcpServers.valise, headers: { "X-A": "1" } },
    },
  };
  assert.match(directoryProblems(manifest, headed).join("\n"), /refuses/);
  const bare = {
    ...manifest,
    interface: {
      ...manifest.interface,
      displayName: "A display name well over thirty characters",
      termsOfServiceURL: "http://example.com",
    },
  };
  const problems = directoryProblems(bare, servers).join("\n");
  assert.match(problems, /displayName is over 30/);
  assert.match(problems, /termsOfServiceURL must be an https URL/);
});

test("the package is the same bytes each time", () => {
  const { entries } = directoryEntries();
  assert.deepEqual(zip(entries), zip([...entries].reverse()));
});
