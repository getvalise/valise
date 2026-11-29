import {
  abortAllDurableObjects,
  applyD1Migrations,
  env,
  reset,
} from "cloudflare:test";
import { beforeAll } from "vitest";

/*
 * The d1 and mcp suites run with `isolate: false`, so one Workers runtime
 * serves every file a Vitest worker picks up. Starting a runtime per file
 * cost about 3.4 s of setup each on the CI runner, against 0.3–1 s for the
 * migrations, and 125 files paid it (vitest.d1.config.ts). In exchange
 * nothing resets storage between files, so every file starts here: drop
 * the D1 schema, empty R2 and KV, wipe Durable Object storage and
 * instances, then migrate from nothing. A file still sees what a fresh
 * runtime would give it.
 */
beforeAll(async () => {
  await abortAllDurableObjects();
  // Durable Object storage only: D1, R2 and KV survive it, so they are
  // cleared by hand below.
  await reset();
  await Promise.all([
    dropSchema(env.DB),
    emptyBucket(env.BUNDLES),
    emptyBucket(env.BACKUPS),
    emptyNamespace(env.OAUTH_KV),
  ]);
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

async function dropSchema(db: D1Database) {
  const names = (sql: string) =>
    db
      .prepare(sql)
      .all<{ type: string; name: string; sql: string | null }>()
      .then((r) => r.results);
  const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
  // FTS5 shadow tables go with their virtual table, so virtual tables,
  // views and triggers drop first and the plain tables are read after.
  const first = await names(
    `SELECT type, name, sql FROM sqlite_master
     WHERE type IN ('trigger', 'view')
        OR (type = 'table' AND sql LIKE 'CREATE VIRTUAL TABLE%')`,
  );
  const order = { trigger: 0, view: 1, table: 2 } as Record<string, number>;
  first.sort((a, b) => order[a.type] - order[b.type]);
  if (first.length > 0) {
    await db.batch(
      first.map((o) =>
        db.prepare(`DROP ${o.type.toUpperCase()} IF EXISTS ${quote(o.name)}`),
      ),
    );
  }
  const tables = await names(
    `SELECT type, name, sql FROM sqlite_master
     WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
       AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'`,
  );
  if (tables.length === 0) return;
  // Dropping a table runs its foreign keys, which fail once the parent is
  // gone, so a child always drops before the tables it references.
  // D1 refuses pragma_foreign_key_list(), so the edges come from the
  // REFERENCES clauses in each table's CREATE statement.
  const edges = tables.flatMap((t) =>
    [...(t.sql ?? "").matchAll(/REFERENCES\s+[`"[]?(\w+)/gi)]
      .map((m) => ({ child: t.name, parent: m[1] }))
      .filter((e) => e.parent !== e.child),
  );
  const left = new Set(tables.map((t) => t.name));
  const ordered: string[] = [];
  while (left.size > 0) {
    const leaves = [...left].filter(
      (name) => !edges.some((e) => e.parent === name && left.has(e.child)),
    );
    // A reference cycle has no leaf; drop the rest and let SQLite decide.
    const batch = leaves.length > 0 ? leaves : [...left];
    for (const name of batch) {
      left.delete(name);
      ordered.push(name);
    }
  }
  await db.batch(
    ordered.map((name) => db.prepare(`DROP TABLE IF EXISTS ${quote(name)}`)),
  );
}

async function emptyBucket(bucket: R2Bucket) {
  for (;;) {
    const page = await bucket.list({ limit: 1000 });
    if (page.objects.length === 0) return;
    await bucket.delete(page.objects.map((o) => o.key));
  }
}

async function emptyNamespace(kv: KVNamespace) {
  for (;;) {
    const page = await kv.list({ limit: 1000 });
    if (page.keys.length === 0) return;
    await Promise.all(page.keys.map((k) => kv.delete(k.name)));
  }
}
