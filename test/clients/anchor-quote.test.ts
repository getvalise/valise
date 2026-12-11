import { describe, expect, it } from "vitest";
import { anchorQuote, docText, newAnchor } from "~/concepts/doc-text";
import { squash } from "~/features/library/text-quote";

// ADR-0029, "Anchoring". Fixtures only: no database, no bindings.
describe("docText", () => {
  it("reads markdown as the reader shows it: blocks on their own lines, syntax gone", () => {
    // The DOM keeps the same whitespace text nodes between blocks, and every
    // comparison collapses whitespace, so compare collapsed.
    expect(
      squash(
        docText(
          "# Title\n\nSome **bold** and `code` with [a link](https://x.y).\n\n- one\n- two",
        ),
      ).trim(),
    ).toBe("Title Some bold and code with a link. one two");
  });

  it("prints raw HTML as its literal text and skips a to-do mention", () => {
    const text = docText(
      "Saved <day> by todo:tdo_01234567-89ab-cdef-0123-456789abcdef today.",
    );
    expect(text).toBe("Saved <day> by  today.");
  });
});

describe("anchorQuote", () => {
  const text =
    "The first paragraph says the cache is warm before noon.\nThe second paragraph says the cache is cold after midnight.";
  const at = (quote: string, prefix: string, suffix: string) =>
    anchorQuote(text, { quote, prefix, suffix });

  it("anchors a unique quote whose context still matches", () => {
    const found = at(
      "is warm before",
      "The first paragraph says the cache ",
      " noon.",
    );
    expect(found && text.slice(found.start, found.end)).toBe("is warm before");
  });

  it("detaches when the quote is gone", () => {
    expect(at("is lukewarm", "the cache ", " before")).toBeNull();
  });

  it("detaches on a tie rather than taking the first occurrence", () => {
    expect(at("the cache", "", "")).toBeNull();
  });

  it("picks the occurrence whose context matches when it is the strict best", () => {
    const found = at(
      "the cache",
      "The second paragraph says ",
      " is cold after",
    );
    expect(found?.start).toBe(text.lastIndexOf("the cache"));
  });

  it("does not move a thread to a surviving copy of its phrase elsewhere", () => {
    // The thread was on "the cache" in a sentence that has since been deleted.
    const edited = "Something else entirely mentions the cache once.";
    expect(
      anchorQuote(edited, {
        quote: "the cache",
        prefix: "The first paragraph says ",
        suffix: " is warm before noon.",
      }),
    ).toBeNull();
  });

  it("accepts a context shorter than 16 characters when all of it matches", () => {
    const short = "Go now. Wait here.";
    const found = anchorQuote(short, {
      quote: "Wait",
      prefix: "now. ",
      suffix: "",
    });
    expect(found && short.slice(found.start, found.end)).toBe("Wait");
  });

  it("collapses whitespace, so a reflowed passage still anchors", () => {
    const found = anchorQuote("A   long\n\nline of words here and more", {
      quote: "long line of",
      prefix: "A ",
      suffix: " words here and more",
    });
    expect(found).not.toBeNull();
  });
});

describe("newAnchor", () => {
  const text = docText(
    "## Open questions\n\nShould the **cap** be 100,000 characters? The cap is a guess.",
  );

  it("stores what matched, with 64 characters of context from the text", () => {
    const made = newAnchor(text, {
      quote: "be 100,000 characters",
      prefix: "",
      suffix: "",
    });
    expect(made).toEqual({
      ok: true,
      quote: "be 100,000 characters",
      prefix: "Open questions\nShould the cap ".replace(/\s+/g, " "),
      suffix: "? The cap is a guess.",
    });
  });

  it("finds a quote sent with markdown syntax by reading it as inline markdown", () => {
    const made = newAnchor(text, {
      quote: "the **cap** be",
      prefix: "",
      suffix: "",
    });
    expect(made.ok && made.quote).toBe("the cap be");
  });

  it("refuses an ambiguous quote with its count, and a missing one", () => {
    expect(newAnchor(text, { quote: "cap", prefix: "", suffix: "" })).toEqual({
      ok: false,
      reason: "ambiguous",
      occurrences: 2,
    });
    expect(
      newAnchor(text, { quote: "cap", prefix: "", suffix: " is a guess" }).ok,
    ).toBe(true);
    expect(
      newAnchor(text, { quote: "not here", prefix: "", suffix: "" }),
    ).toEqual({
      ok: false,
      reason: "missing",
    });
  });
});

describe("review findings", () => {
  const two =
    "We use the cache for reads.\n\nLater we flush the cache for writes.";

  it("takes context sent without the space next to the quote", () => {
    for (const context of [
      { prefix: "We use" },
      { prefix: "We use " },
      { suffix: "for reads" },
      { suffix: " for reads" },
    ])
      expect(
        newAnchor(docText(two), {
          quote: "the cache",
          prefix: "",
          suffix: "",
          ...context,
        }),
      ).toMatchObject({ ok: true, prefix: "We use " });
  });

  it("keeps a thread on the opening words when they are pasted again later", () => {
    const before = docText("Summary of work so far.");
    const made = newAnchor(before, {
      quote: "Summary of work",
      prefix: "",
      suffix: "",
    });
    if (!made.ok) throw new Error("expected an anchor");
    const after = docText("Summary of work so far.\n\nSummary of work so far.");
    expect(anchorQuote(after, made)).toEqual({ start: 0, end: 15 });
  });

  it("refuses context longer than what is stored when only it tells passages apart", () => {
    const filler = "x".repeat(70);
    const text = docText(
      `alpha ${filler} the cache ${filler}\n\nbeta ${filler} the cache ${filler}`,
    );
    expect(
      newAnchor(text, {
        quote: "the cache",
        prefix: `beta ${filler}`,
        suffix: "",
      }),
    ).toMatchObject({ ok: false, reason: "ambiguous" });
  });
});
