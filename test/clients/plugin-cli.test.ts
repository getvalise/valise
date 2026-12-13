import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, test } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const { OUT, SKILL_COPIES, bundle } = (await import(
  path.join(ROOT, "scripts/build-plugin-cli.mjs")
)) as {
  OUT: string;
  SKILL_COPIES: [string, string][];
  bundle: () => Promise<string>;
};
const { exposeCli } = (await import(
  path.join(ROOT, "clients/valise/scripts/valise-hook.mjs")
)) as { exposeCli: (envFile: string | undefined, dir: string) => boolean };
const CLI = path.join(ROOT, OUT);
const scratch = mkdtempSync(path.join(tmpdir(), "valise-plugin-cli-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("the CLI bundled into the plugin", () => {
  test("is the current build of clients/valise-cli", async () => {
    expect(readFileSync(CLI, "utf8")).toBe(await bundle());
  });

  test("runs as a command from the plugin folder alone", () => {
    expect(statSync(CLI).mode & 0o111).not.toBe(0);
    const home = mkdtempSync(path.join(scratch, "home-"));
    const out = execFileSync(CLI, ["status", "--json"], {
      env: { ...process.env, VALISE_HOME: home, VALISE_TOKEN: "" },
      encoding: "utf8",
    });
    expect(JSON.parse(out)).toMatchObject({ signed_in: false });
  });
});

describe("the built-in skills the plugin carries", () => {
  test.each(SKILL_COPIES)("%s is copied to %s unchanged", (source, copy) => {
    expect(readFileSync(path.join(ROOT, copy), "utf8")).toBe(
      readFileSync(path.join(ROOT, source), "utf8"),
    );
  });
});

describe("SessionStart puts the bundled CLI on PATH", () => {
  function plugin() {
    const dir = mkdtempSync(path.join(scratch, "cli-"));
    writeFileSync(path.join(dir, "valise"), "#!/usr/bin/env node\n");
    return dir;
  }

  test("appends the folder after PATH once, below what the file holds", () => {
    const dir = plugin();
    const envFile = path.join(scratch, "env-a");
    writeFileSync(envFile, "export FOO=1");
    expect(exposeCli(envFile, dir)).toBe(true);
    expect(exposeCli(envFile, dir)).toBe(false);
    expect(readFileSync(envFile, "utf8")).toBe(
      `export FOO=1\nexport PATH="$PATH:${dir}"\n`,
    );
    const found = execFileSync(
      "bash",
      ["-c", `. "${envFile}"; command -v valise`],
      { encoding: "utf8", env: { ...process.env, PATH: "/usr/bin:/bin" } },
    );
    expect(found.trim()).toBe(path.join(dir, "valise"));
  });

  test("gives the file back its executable bit, and does nothing without an env file", () => {
    const dir = plugin();
    chmodSync(path.join(dir, "valise"), 0o644);
    expect(exposeCli(undefined, dir)).toBe(false);
    expect(exposeCli(path.join(scratch, "env-b"), dir)).toBe(true);
    expect(statSync(path.join(dir, "valise")).mode & 0o111).not.toBe(0);
    const empty = mkdtempSync(path.join(scratch, "empty-"));
    mkdirSync(path.join(empty, "cli"));
    expect(exposeCli(path.join(scratch, "env-c"), empty)).toBe(false);
  });
});

describe("client release version parity", () => {
  test("every client manifest and Info.plist carries the same version", async () => {
    const { checkVersions } = (await import(
      path.join(ROOT, "scripts/release.mjs")
    )) as {
      checkVersions: (opts?: { root?: string; tag?: string | null }) => {
        ok: boolean;
        version: string;
        errors: string[];
      };
    };
    const result = checkVersions();
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(checkVersions({ tag: `v${result.version}` }).ok).toBe(true);
    expect(checkVersions({ tag: "v99.0.0" }).ok).toBe(false);
  });

  test("setVersions updates every manifest, increments CFBundleVersion, and renderAppcast escapes XML", async () => {
    const {
      checkVersions,
      readMacBuildNumber,
      renderAppcast,
      setVersions,
      VERSION_FILES,
    } = (await import(path.join(ROOT, "scripts/release.mjs"))) as {
      VERSION_FILES: string[];
      checkVersions: (opts?: { root?: string; tag?: string | null }) => {
        ok: boolean;
        version: string;
        errors: string[];
      };
      readMacBuildNumber: (root?: string) => number;
      setVersions: (
        version: string,
        opts?: { root?: string },
      ) => { version: string; build: number };
      renderAppcast: (opts: {
        version: string;
        build: number;
        url: string;
        length: number;
        signature?: string | null;
      }) => string;
    };
    const copy = mkdtempSync(path.join(scratch, "release-"));
    for (const rel of VERSION_FILES) {
      const dest = path.join(copy, rel);
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, readFileSync(path.join(ROOT, rel), "utf8"));
    }
    const beforeBuild = readMacBuildNumber(copy);
    const updated = setVersions("0.16.0", { root: copy });
    expect(updated).toEqual({ version: "0.16.0", build: beforeBuild + 1 });
    expect(checkVersions({ root: copy, tag: "v0.16.0" }).ok).toBe(true);

    const xml = renderAppcast({
      version: "0.16.0",
      build: updated.build,
      url: "https://example.com/Valise.zip?a=1&b=2",
      length: 12345,
      signature: "sig==",
    });
    expect(xml).toContain(
      "<sparkle:shortVersionString>0.16.0</sparkle:shortVersionString>",
    );
    expect(xml).toContain(`url="https://example.com/Valise.zip?a=1&amp;b=2"`);
    expect(xml).toContain('sparkle:edSignature="sig=="');
  });
});
