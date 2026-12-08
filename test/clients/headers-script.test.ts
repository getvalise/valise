import { execFile } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

const PLUGIN = path.resolve(__dirname, "../../clients/valise");
const SCRIPT = path.join(PLUGIN, "scripts/valise-headers.mjs");
const VERSION = JSON.parse(
  readFileSync(path.join(PLUGIN, ".claude-plugin/plugin.json"), "utf8"),
).version as string;

/**
 * The script reads the session of its parent process. Spawned with
 * `execFile`, the parent is this test runner, so its pid names the file.
 */
function headers(
  configDir: string,
  env: Record<string, string> = {},
): Promise<Record<string, string>> {
  const { VALISE_TOKEN: _, ...inherited } = process.env;
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [SCRIPT],
      { env: { ...inherited, CLAUDE_CONFIG_DIR: configDir, ...env } },
      (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout))),
    );
  });
}

const dirs: string[] = [];

function configDir(session?: Record<string, unknown>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "valise-headers-"));
  dirs.push(dir);
  if (session) {
    mkdirSync(path.join(dir, "sessions"));
    writeFileSync(
      path.join(dir, "sessions", `${process.pid}.json`),
      JSON.stringify(session),
    );
  }
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});

describe("valise-headers.mjs", () => {
  test("names the Claude Code session that spawned it", async () => {
    const sent = await headers(
      configDir({ pid: process.pid, sessionId: "ddd24d1a", name: "valise-34" }),
    );
    expect(sent).toMatchObject({
      "X-Valise-Plugin": `valise/${VERSION}`,
      "X-Valise-Session": "ddd24d1a",
      "X-Valise-Session-Name": "valise-34",
    });
    expect(sent["X-Valise-Host"]).not.toBe("");
  });

  test("falls back to pid@host when Claude Code left no session file", async () => {
    const sent = await headers(configDir());
    expect(sent["X-Valise-Session"]).toBe(
      `${process.pid}@${sent["X-Valise-Host"]}`,
    );
    expect(sent).not.toHaveProperty("X-Valise-Session-Name");
  });

  // A cloud VM has no browser for OAuth; Claude Code skips OAuth for a
  // server whose helper prints Authorization.
  test("signs the connector in with VALISE_TOKEN when it is set, and not otherwise", async () => {
    const token = `vls_${"a".repeat(43)}`;
    const signed = await headers(configDir(), { VALISE_TOKEN: ` ${token}\n` });
    expect(signed.Authorization).toBe(`Bearer ${token}`);
    expect(await headers(configDir())).not.toHaveProperty("Authorization");
    expect(
      await headers(configDir(), { VALISE_TOKEN: "two words" }),
    ).not.toHaveProperty("Authorization");
  });

  test("keeps a non-ASCII session name a legal header value", async () => {
    const sent = await headers(
      configDir({ sessionId: "s", name: "café-ünïcode" }),
    );
    expect(sent["X-Valise-Session-Name"]).toBe("caf?-?n?code");
  });
});

describe("the Codex manifest", () => {
  const read = (file: string) =>
    JSON.parse(readFileSync(path.join(PLUGIN, file), "utf8"));

  // Codex reads its own manifest and MCP file, so the version is written in
  // three places. A release that bumps one and not the others reports a
  // plugin version on the logs tab that no install has.
  test("carries the same version as the Claude Code manifest", () => {
    const codex = read(".codex-plugin/plugin.json");
    const server = read(".codex.mcp.json").mcpServers.valise;
    expect(codex.version).toBe(VERSION);
    expect(server.http_headers["X-Valise-Plugin"]).toBe(`valise/${VERSION}`);
  });

  // Codex expands no `${VAR:-default}`; a placeholder is a URL that never
  // resolves.
  test("names the endpoint without a placeholder", () => {
    const server = read(".codex.mcp.json").mcpServers.valise;
    expect(server.url).toMatch(/^https:\/\/[^$]+\/mcp$/);
  });
});

describe("the Antigravity plugin", () => {
  const read = (file: string) =>
    JSON.parse(readFileSync(path.join(PLUGIN, file), "utf8"));

  test("carries the same version as the Claude Code manifest", () => {
    const manifest = read(".antigravity-plugin/plugin.json");
    const server = read("mcp_config.json").mcpServers.valise;
    expect(manifest.version).toBe(VERSION);
    expect(server.headers["X-Valise-Plugin"]).toBe(`valise/${VERSION}`);
  });

  // Antigravity takes `serverUrl` or `url`, refuses `httpUrl`, and checks the
  // URL against the server's resource, so no trailing slash or placeholder.
  test("names the endpoint as serverUrl, exactly", () => {
    const server = read("mcp_config.json").mcpServers.valise;
    expect(server.serverUrl).toMatch(/^https:\/\/[^$]+\/mcp$/);
  });

  // Plugin hooks run with the plugin root as their directory, and
  // Antigravity's input names no event, so each command passes its own.
  test("runs the shared hook script by relative path, naming the event", () => {
    const groups = Object.values(read("hooks.json")) as Record<
      string,
      { command: string }[]
    >[];
    const commands = groups.flatMap((group) =>
      Object.entries(group).flatMap(([event, handlers]) =>
        handlers.map((handler) => [event, handler.command]),
      ),
    );
    expect(commands).toEqual([
      [
        "SessionStart",
        "node ./scripts/valise-hook.mjs --antigravity SessionStart",
      ],
      ["Stop", "node ./scripts/valise-hook.mjs --antigravity Stop"],
    ]);
  });

  // The published schema refuses unknown top-level keys.
  test("keeps the manifest to fields the schema knows", () => {
    const allowed = new Set([
      "$schema",
      "name",
      "displayName",
      "description",
      "version",
      "logo",
      "suggestedPrompts",
      "skills",
      "disabled",
      "author",
      "homepage",
      "repository",
      "license",
      "keywords",
      "extensions",
    ]);
    const manifest = read(".antigravity-plugin/plugin.json");
    expect(Object.keys(manifest).filter((k) => !allowed.has(k))).toEqual([]);
    expect(manifest.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });
});
