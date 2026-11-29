import { otelPrefix } from "./export";

/**
 * Telemetry of a removed member goes the night after the removal. Removing a
 * member deletes their `users` row; every `user=<id>` prefix under `otel/`
 * whose id has no row is deleted here, by the nightly cron. Everything else
 * under `otel/` expires through the bucket's 90-day lifecycle rule on the
 * `otel/` prefix, which this code does not set. ADR-0024.
 *
 * `user=anonymous` holds spans of calls refused before a member was known;
 * it has no row by design and is left to the lifecycle rule.
 */

const SIGNALS = ["traces", "logs", "metrics"] as const;
const SOURCES = ["agent", "valise"] as const;
const ANONYMOUS = "anonymous";

export type OtelRetentionReport = {
  members: number;
  objects: number;
  errors: string[];
};

export async function purgeRemovedMembers(env: {
  DB: D1Database;
  BUNDLES: R2Bucket;
}): Promise<OtelRetentionReport> {
  const report: OtelRetentionReport = { members: 0, objects: 0, errors: [] };
  const prefixes = new Map<string, string[]>();
  for (const signal of SIGNALS) {
    for (const source of SOURCES) {
      const parent = `otel/${signal}/source=${source}/`;
      for (const prefix of await listPrefixes(env.BUNDLES, parent)) {
        const userId = prefix.slice(`${parent}user=`.length, -1);
        if (!userId || userId === ANONYMOUS) continue;
        const known = prefixes.get(userId) ?? [];
        known.push(`${otelPrefix(signal, source, userId)}/`);
        prefixes.set(userId, known);
      }
    }
  }
  if (prefixes.size === 0) return report;

  const { results } = await env.DB.prepare(
    "SELECT user_id FROM users WHERE user_id IN (SELECT value FROM json_each(?))",
  )
    .bind(JSON.stringify([...prefixes.keys()]))
    .all<{ user_id: string }>();
  const present = new Set(results.map((row) => row.user_id));

  for (const [userId, owned] of prefixes) {
    if (present.has(userId)) continue;
    report.members++;
    for (const prefix of owned) {
      try {
        report.objects += await deletePrefix(env.BUNDLES, prefix);
      } catch (error) {
        report.errors.push(`${prefix}: ${String(error)}`);
      }
    }
  }
  return report;
}

async function listPrefixes(bucket: R2Bucket, prefix: string) {
  const prefixes: string[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await bucket.list({ prefix, delimiter: "/", cursor });
    prefixes.push(...page.delimitedPrefixes);
    if (!page.truncated) return prefixes;
    cursor = page.cursor;
  }
}

/** R2 lists and deletes at most 1,000 keys a call. */
async function deletePrefix(bucket: R2Bucket, prefix: string) {
  let deleted = 0;
  for (;;) {
    const page = await bucket.list({ prefix, limit: 1000 });
    if (page.objects.length === 0) return deleted;
    await bucket.delete(page.objects.map((object) => object.key));
    deleted += page.objects.length;
    if (!page.truncated) return deleted;
  }
}
