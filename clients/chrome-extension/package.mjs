#!/usr/bin/env node
/**
 * Build the extension and zip it for the Chrome Web Store upload:
 *
 *   npm run css:build
 *   node clients/chrome-extension/package.mjs [out-dir]
 *
 * It writes release/valise-capture-<version>.zip at the repository root. The
 * zip is reproducible (scripts/zip.mjs), so the printed SHA-256 names exactly
 * what was uploaded. It refuses a manifest the store would
 * reject or that would publish the wrong thing: a `key` field, a missing icon,
 * or a version Chrome cannot parse. docs/operations/chrome-web-store.md.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { zip } from "../../scripts/zip.mjs";

/** Problems that would make the store refuse the upload or ship a wrong build. */
export function manifestProblems(manifest, files) {
  const problems = [];
  if (manifest.manifest_version !== 3)
    problems.push("manifest_version must be 3.");
  // One to four dot-separated integers, each 0 to 65535, no leading zeros.
  if (
    typeof manifest.version !== "string" ||
    !/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){0,3}$/.test(manifest.version) ||
    manifest.version.split(".").some((part) => Number(part) > 65535)
  )
    problems.push(`version "${manifest.version}" is not a Chrome version.`);
  if ("key" in manifest)
    problems.push(
      "manifest has a key field; the store assigns the published key.",
    );
  if (
    typeof manifest.description !== "string" ||
    manifest.description.length > 132
  )
    problems.push("description must be at most 132 characters.");
  const icons = { ...manifest.icons, ...manifest.action?.default_icon };
  if (!manifest.icons?.["128"]) problems.push("icons must include 128.");
  for (const path of Object.values(icons))
    if (!files.includes(path))
      problems.push(`icon ${path} is not in the build.`);
  return problems;
}

function walk(root, dir = root) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory()
      ? walk(root, path)
      : [relative(root, path).split(sep).join("/")];
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const here = new URL(".", import.meta.url).pathname;
  const out = resolve(process.argv[2] ?? join(here, "../../release"));
  const build = mkdtempSync(join(tmpdir(), "valise-capture-"));
  try {
    execFileSync(process.execPath, [join(here, "build.mjs"), build], {
      stdio: ["ignore", "ignore", "inherit"],
    });
    const files = walk(build);
    const manifest = JSON.parse(
      readFileSync(join(build, "manifest.json"), "utf8"),
    );
    const problems = manifestProblems(manifest, files);
    if (problems.length) {
      for (const problem of problems) console.error(`package: ${problem}`);
      process.exit(1);
    }
    const bytes = zip(
      files.map((path) => [path, readFileSync(join(build, path))]),
    );
    await mkdir(out, { recursive: true });
    const target = join(out, `valise-capture-${manifest.version}.zip`);
    await writeFile(target, bytes);
    const sha = createHash("sha256").update(bytes).digest("hex");
    console.log(
      `${relative(process.cwd(), target)}  ${files.length} files  ${bytes.length} bytes`,
    );
    console.log(`sha256 ${sha}`);
  } finally {
    rmSync(build, { recursive: true, force: true });
  }
}
