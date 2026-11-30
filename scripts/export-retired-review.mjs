#!/usr/bin/env node
// Exports the retired nightly memory review's rows from production before
// migration 0082 drops its tables (ADR-0025, amendment of 2026-11-30;
// todo:tdo_8b319d1b). Read-only: every query goes through
// scripts/prod-read.mjs, which refuses anything but one SELECT.
//
//   node scripts/export-retired-review.mjs <file.json>
//
// The file holds every row of the twelve tables, all accounts, as
// { exported_at, origin: "production", tables: { <name>: [rows] } }. That
// includes the review groups (the open proposals among them), their events
// and source provenance, and the settings, budgets and caps. Backup
// snapshots taken before 0082 hold the same rows until retention drops them
// (7 daily and 4 weekly, about five weeks, ADR-0019); this
// file is the copy that outlives them. Keep it where the owner keeps
// private data, or put it in the backups bucket. It is the owner's private
// text, so never in the repository.

import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RETIRED } from "./recovery-policy.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Production D1 was overloaded by a loop of reads on 2026-11-29, so this
 * reads one table at a time with a pause between statements, and refuses a
 * table bigger than it expects instead of reading it whole. On 2026-11-30
 * the largest of the twelve held 578 rows.
 */
const PAUSE_MS = 1000;
const MAX_ROWS = 5000;

/** One SELECT through prod-read, as rows. */
function select(sql) {
  const out = execFileSync(
    process.execPath,
    [path.join(here, "prod-read.mjs"), sql],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
  // wrangler --json prints an array with one result per statement.
  const start = out.indexOf("[");
  const parsed = JSON.parse(out.slice(start));
  return parsed[0]?.results ?? [];
}

function pause() {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, PAUSE_MS);
}

function main() {
  const file = process.argv[2];
  if (!file) {
    console.error("usage: node scripts/export-retired-review.mjs <file.json>");
    process.exit(2);
  }
  if (existsSync(file)) {
    console.error(`export-retired-review: ${file} exists; choose a new path`);
    process.exit(2);
  }
  const live = new Set(
    select("SELECT name FROM sqlite_master WHERE type = 'table'").map(
      (row) => row.name,
    ),
  );
  const tables = {};
  for (const table of RETIRED) {
    if (!live.has(table)) {
      console.error(`${table}: not in production (already dropped?)`);
      continue;
    }
    pause();
    const rows = select(`SELECT * FROM "${table}" LIMIT ${MAX_ROWS + 1}`);
    if (rows.length > MAX_ROWS) {
      console.error(
        `export-retired-review: ${table} has more than ${MAX_ROWS} rows; stopped without writing. Ask before raising MAX_ROWS.`,
      );
      process.exit(1);
    }
    tables[table] = rows;
    console.error(`${table}: ${rows.length} rows`);
  }
  writeFileSync(
    file,
    `${JSON.stringify({ exported_at: new Date().toISOString(), origin: "production", tables }, null, 2)}\n`,
    { mode: 0o600 },
  );
  console.error(`wrote ${file}`);
}

main();
