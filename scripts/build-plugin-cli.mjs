#!/usr/bin/env node
// Bundles the Valise CLI (clients/valise-cli) into the plugin as one file,
// clients/valise/cli/valise. The marketplace installs clients/valise alone,
// so a session that has only the plugin, such as a Claude Code cloud VM, has
// no other copy of the CLI. The plugin's SessionStart hook puts cli/ on the
// session's PATH (ADR-0023, amendment of 2026-12-08). Not `bin/`: Claude
// Code would put that on PATH by itself, but claude.ai and Cowork refuse to
// install a plugin that has it, and cloud sessions get the plugin through
// claude.ai. The file is committed and not minified, so a reviewer can read
// what the plugin runs.
//
//   node scripts/build-plugin-cli.mjs          write the bundle
//   node scripts/build-plugin-cli.mjs --check  exit 1 if it is stale

import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const SOURCE = "clients/valise-cli/valise.mjs";
export const OUT = "clients/valise/cli/valise";

const BANNER = `#!/usr/bin/env node
// Generated from ${SOURCE} by scripts/build-plugin-cli.mjs; do not edit.
// The Valise CLI, bundled into the plugin so a session with only the plugin
// can run \`valise\`. cli/package.json makes this extensionless file ESM.
`;

export async function bundle() {
  const result = await build({
    entryPoints: [path.join(root, SOURCE)],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    minify: false,
    legalComments: "none",
    write: false,
    logLevel: "silent",
  });
  // esbuild keeps the entry's own `#!` line; the banner carries one instead.
  const code = result.outputFiles[0].text.replace(/^#![^\n]*\n/, "");
  return `${BANNER}${code}`;
}

async function main() {
  const text = await bundle();
  const file = path.join(root, OUT);
  let current = null;
  try {
    current = readFileSync(file, "utf8");
  } catch {}
  if (current === text) return;
  if (process.argv.includes("--check")) {
    console.error(`${OUT} is stale; run node scripts/build-plugin-cli.mjs`);
    process.exitCode = 1;
    return;
  }
  writeFileSync(file, text);
  chmodSync(file, 0o755);
  console.log(`wrote ${OUT}`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
