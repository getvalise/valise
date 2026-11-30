#!/usr/bin/env node
// Builds the standard hook entries that need more than one file into one
// (ADR-0023, amendment of 2026-11-30). The runner caches each hook file on
// its own, so a hook cannot import a sibling; this bundles the source and
// what it imports (the Valise CLI's distiller and resume handshake) into a
// single readable file, committed beside the source. The owner reviews that
// file in full before approving it, so it is not minified.
//
//   node scripts/build-standard-hooks.mjs          write the bundles
//   node scripts/build-standard-hooks.mjs --check  exit 1 if one is stale

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const BUNDLES = [
  {
    source: "app/hooks/standard/transcript-upload.src.mjs",
    out: "app/hooks/standard/transcript-upload.mjs",
  },
];

const BANNER = (source) =>
  `#!/usr/bin/env node
// Generated from ${source} by scripts/build-standard-hooks.mjs; do not edit.
// It bundles the Valise CLI's distiller and resume handshake, so this one
// file is everything the hook runs.
`;

export async function bundle({ source }) {
  const result = await build({
    entryPoints: [path.join(root, source)],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    minify: false,
    legalComments: "none",
    write: false,
    logLevel: "silent",
  });
  const code = result.outputFiles[0].text;
  return `${BANNER(source)}${code}`;
}

async function main() {
  const check = process.argv.includes("--check");
  let stale = false;
  for (const entry of BUNDLES) {
    const text = await bundle(entry);
    const file = path.join(root, entry.out);
    let current = null;
    try {
      current = readFileSync(file, "utf8");
    } catch {}
    if (current === text) continue;
    if (check) {
      console.error(
        `${entry.out} is stale; run node scripts/build-standard-hooks.mjs`,
      );
      stale = true;
    } else {
      writeFileSync(file, text);
      console.log(`wrote ${entry.out}`);
    }
  }
  process.exitCode = stale ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
