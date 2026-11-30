import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import {
  keepCount,
  keptSnapshots,
  originalKey,
  retain,
  snapshotKey,
} from "~/backup/snapshot";

/**
 * Retention keeps 7 daily and 4 weekly snapshots (owner decision of
 * 2026-11-30), and never drops an original that a snapshot the bucket lock
 * kept still names. ADR-0019.
 */

const name = (day: string) =>
  `snapshot-${day}T03-23-00.000Z-${crypto.randomUUID()}`;

/** Thirty nightly snapshots, 2026-11-01 (a Sunday) to 2026-11-30, newest first. */
const days = Array.from({ length: 30 }, (_, i) =>
  new Date(Date.UTC(2026, 10, 30 - i)).toISOString().slice(0, 10),
);

it("keeps the newest seven, then the newest of each of four earlier UTC weeks", () => {
  const names = days.map(name);
  const kept = keptSnapshots(names, { daily: 7, weekly: 4 });
  expect(kept.map((k) => k.slice(9, 19))).toEqual([
    // Daily: Tuesday 2026-11-24 to Monday 2026-11-30 (weeks of the 23rd and 30th).
    "2026-11-30",
    "2026-11-29",
    "2026-11-28",
    "2026-11-27",
    "2026-11-26",
    "2026-11-25",
    "2026-11-24",
    // Weekly: the Sunday ending each earlier week; the week of the 23rd is
    // already covered by a daily snapshot, so its Monday is not kept.
    "2026-11-22",
    "2026-11-15",
    "2026-11-08",
    "2026-11-01",
  ]);
  expect(keptSnapshots(names, { daily: 0, weekly: 0 })).toEqual([names[0]]);
  expect(keptSnapshots(names.slice(0, 3), { daily: 7, weekly: 4 })).toEqual(
    names.slice(0, 3),
  );
});

it("reads the daily and weekly counts with bounds and defaults", () => {
  expect(keepCount(undefined, undefined)).toEqual({ daily: 7, weekly: 4 });
  expect(keepCount("30", "0")).toEqual({ daily: 30, weekly: 0 });
  expect(keepCount("0", "-1")).toEqual({ daily: 7, weekly: 4 });
  expect(keepCount("1.5", "x")).toEqual({ daily: 7, weekly: 4 });
});

it("deletes what it does not keep, and keeps originals a locked snapshot names", async () => {
  const names = days.slice(0, 12).map(name);
  const hashOf = (i: number) => `${i}`.padStart(64, "0");
  for (const [i, snapshot] of names.entries()) {
    await env.BACKUPS.put(snapshotKey(snapshot, "database.sql"), "sql");
    await env.BACKUPS.put(
      snapshotKey(snapshot, "manifest.json"),
      JSON.stringify({ originals: [{ sha256: hashOf(i) }] }),
    );
    await env.BACKUPS.put(originalKey(hashOf(i)), "bytes");
  }
  // 2026-11-21 (index 9) is unkept and still locked: the bucket refuses its delete.
  const lockedPrefix = `snapshots/${names[9]}/`;
  const bucket = new Proxy(env.BACKUPS, {
    get(target, prop) {
      if (prop === "delete")
        return async (key: string) => {
          if (key.startsWith(lockedPrefix)) throw new Error("locked");
          return target.delete(key);
        };
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const later = Date.now() + 3 * 86_400_000;
  const result = await retain(
    { BACKUPS: bucket },
    names[0],
    { daily: 7, weekly: 4 },
    later,
  );
  // Kept: seven daily (indexes 0-6) and 2026-11-22 (index 8), the newest of
  // its week. 2026-11-23 is in a daily week; 2026-11-20 and 2026-11-19 share
  // the 22nd's week. Those three go; 2026-11-21 is locked and stays.
  expect(result).toMatchObject({ kept: 8, deleted: 3, locked: 1 });
  const present = async (snapshot: string) =>
    (await env.BACKUPS.head(snapshotKey(snapshot, "manifest.json"))) !== null;
  expect(await present(names[8])).toBe(true);
  expect(await present(names[7])).toBe(false);
  expect(await present(names[9])).toBe(true);
  expect(await env.BACKUPS.head(originalKey(hashOf(9)))).not.toBeNull();
  expect(await env.BACKUPS.head(originalKey(hashOf(7)))).toBeNull();
  expect(result.originalsDeleted).toBe(3);
});
