import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { useSignals } from "~/concepts/library-use";
import {
  addHighlights,
  HIGHLIGHTS_PER_SOURCE,
  HighlightRefused,
  listHighlights,
  setHighlightNote,
  setHighlightRemoved,
} from "~/concepts/source-highlights";
import {
  deleteSource,
  saveSource,
  setSourceArchived,
} from "~/concepts/sources";
import { search } from "~/search/query";
import { reindex } from "~/search/reindex";

/**
 * Highlights on a source: the table, de-duplication, notes, remove and
 * restore, the search body they feed, and deletion with the source.
 * ADR-0015, amendment of 2026-12-03.
 */

const provenance = (userId = "local") => ({
  userId,
  agent: "vitest",
  client: "test",
  session: null,
});

afterEach(async () => {
  for (const table of [
    "search_docs",
    "source_highlights",
    "source_articles",
    "source_revision_assets",
    "source_revisions",
    "sources",
  ])
    await env.DB.prepare(`DELETE FROM ${table}`).run();
});

async function bookmark(userId = "local") {
  return saveSource(
    env,
    {
      kind: "bookmark",
      title: "Hedgerows",
      url: `https://hedges.example/${crypto.randomUUID()}`,
      notes: "Why hedges matter.",
    },
    provenance(userId),
  );
}

const hits = async (query: string, userId = "local") =>
  (await search(env, { query, userId, concepts: ["source"] })).map(
    (hit) => hit.docKey,
  );

describe("source highlights", () => {
  it("adds, skips a repeat, and keeps context cut to 64 characters", async () => {
    const source = await bookmark();
    const long = "x".repeat(200);
    const added = await addHighlights(
      env.DB,
      source.sourceId,
      [
        {
          quote: "  Hawthorn shelters bumblebees.  ",
          prefix: `${long} before`,
          suffix: `after ${long}`,
        },
        { quote: "Blackthorn flowers first.", note: "  early nectar " },
      ],
      provenance(),
      100,
    );
    expect(added).toHaveLength(2);
    expect(added[0]).toMatchObject({
      quote: "Hawthorn shelters bumblebees.",
      prefix: `${"x".repeat(57)} before`,
      suffix: `after ${"x".repeat(58)}`,
    });
    expect(added[1].note).toBe("early nectar");
    // The same quote and context again adds nothing.
    expect(
      await addHighlights(
        env.DB,
        source.sourceId,
        [{ quote: "Blackthorn   flowers first." }],
        provenance(),
        200,
      ),
    ).toEqual([]);
    expect(
      (await listHighlights(env.DB, "local", source.sourceId)).map(
        (h) => h.quote,
      ),
    ).toEqual(["Hawthorn shelters bumblebees.", "Blackthorn flowers first."]);
  });

  it("refuses an empty quote and more than the per-source cap", async () => {
    const source = await bookmark();
    await expect(
      addHighlights(
        env.DB,
        source.sourceId,
        [{ quote: "  " }],
        provenance(),
        1,
      ),
    ).rejects.toBeInstanceOf(HighlightRefused);
    await expect(
      addHighlights(
        env.DB,
        source.sourceId,
        Array.from({ length: HIGHLIGHTS_PER_SOURCE + 1 }, (_, n) => ({
          quote: `Passage ${n}`,
        })),
        provenance(),
        1,
      ),
    ).rejects.toBeInstanceOf(HighlightRefused);
    expect(await listHighlights(env.DB, "local", source.sourceId)).toEqual([]);
  });

  it("feeds search: a highlighted passage and its note find the source until removed", async () => {
    const source = await bookmark();
    expect(await hits("blackthorn")).toEqual([]);
    const [added] = await addHighlights(
      env.DB,
      source.sourceId,
      [{ quote: "Blackthorn flowers first." }],
      provenance(),
      100,
    );
    expect(await hits("blackthorn")).toEqual([`source:${source.sourceId}`]);
    await setHighlightNote(env.DB, "local", added.highlightId, "sloe gin", 101);
    expect(await hits("sloe")).toEqual([`source:${source.sourceId}`]);
    await setHighlightRemoved(env.DB, "local", added.highlightId, true, 102);
    expect(await hits("blackthorn")).toEqual([]);
    expect(await listHighlights(env.DB, "local", source.sourceId)).toEqual([]);
    const all = await listHighlights(env.DB, "local", source.sourceId, {
      removed: true,
    });
    expect(all[0].removedAt).toBe(102);
    // Restore is the same control: the row comes back as it was.
    await setHighlightRemoved(env.DB, "local", added.highlightId, false, 103);
    expect(await hits("blackthorn")).toEqual([`source:${source.sourceId}`]);
    // A rebuild of the index reads the same body.
    await env.DB.prepare("DELETE FROM search_docs").run();
    await reindex(env, ["source"]);
    expect(await hits("sloe")).toEqual([`source:${source.sourceId}`]);
  });

  it("is the owner's alone, stays out of an archived source's search, and goes with a deleted one", async () => {
    const source = await bookmark();
    const [added] = await addHighlights(
      env.DB,
      source.sourceId,
      [{ quote: "Blackthorn flowers first." }],
      provenance(),
      100,
    );
    expect(
      await setHighlightNote(env.DB, "someone-else", added.highlightId, "x", 1),
    ).toBeNull();
    expect(await hits("blackthorn", "someone-else")).toEqual([]);
    await setSourceArchived(env.DB, "local", source.sourceId, true);
    expect(await hits("blackthorn")).toEqual([]);
    await setHighlightNote(env.DB, "local", added.highlightId, "still", 2);
    expect(await hits("blackthorn")).toEqual([]);
    await deleteSource(env.DB, "local", source.sourceId);
    const left = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM source_highlights",
    ).first<{ n: number }>();
    expect(left?.n).toBe(0);
  });

  it("counts toward the use score", async () => {
    const source = await bookmark();
    await addHighlights(
      env.DB,
      source.sourceId,
      [{ quote: "One." }, { quote: "Two." }],
      provenance(),
      100,
    );
    const signals = await useSignals(env.DB, "local", [
      { concept: "source", conceptId: source.sourceId },
    ]);
    expect(signals.get(`source:${source.sourceId}`)?.highlights).toBe(2);
  });
});
