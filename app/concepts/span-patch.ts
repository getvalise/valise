/**
 * Span edits to a markdown body: each replaces one exact occurrence, in
 * order, all or nothing. `edit_memory` and `save_doc` take the same shape.
 */

export class SpanPatchRefused extends Error {}

/** One span edit: replace `old_text`'s one occurrence, or append without it. */
export type SpanPatch = { old_text?: string; new_text: string };

function occurrences(text: string, part: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1))
    found.push(at);
  return found;
}

/**
 * Applies span edits in order. `old_text` must occur exactly once in the body
 * as the earlier edits left it; `new_text: ""` removes it, and a whole line
 * removed takes its line break with it. Without `old_text`, `new_text` is
 * appended as a new line. Any edit that cannot apply refuses the whole list.
 */
export function applySpanPatch(
  body: string,
  patch: readonly SpanPatch[],
  {
    name,
    reread,
    whenEmpty,
    trimEdges = true,
  }: {
    /** What the body is, as the refusals name it: "the core memory". */
    name: string;
    /** How to read it again: "get_brief or fetch". */
    reread: string;
    /**
     * Trim the result's ends. A doc keeps them: leading spaces can make
     * its first block an indented code block.
     */
    trimEdges?: boolean;
    /** The refusal when the edits would leave nothing. */
    whenEmpty: string;
  },
): string {
  let text = body;
  patch.forEach((edit, index) => {
    const label = `patch[${index}]`;
    if (edit.old_text === undefined || edit.old_text === "") {
      if (edit.new_text.trim() === "")
        throw new SpanPatchRefused(
          `${label} has neither old_text nor new_text; send the line to add as new_text.`,
        );
      const trimmed = text.replace(/\s+$/, "");
      text = trimmed ? `${trimmed}\n${edit.new_text}` : edit.new_text;
      return;
    }
    const found = occurrences(text, edit.old_text);
    if (found.length === 0)
      throw new SpanPatchRefused(
        `${label}.old_text does not occur in ${name}${index > 0 ? " as the earlier edits left it" : ""}. Read it again with ${reread} and copy the text exactly.`,
      );
    if (found.length > 1)
      throw new SpanPatchRefused(
        `${label}.old_text occurs ${found.length} times in ${name}; include more of the surrounding text so it occurs once.`,
      );
    const start = found[0];
    let end = start + edit.old_text.length;
    let from = start;
    if (edit.new_text === "") {
      const lineStart = start === 0 || text[start - 1] === "\n";
      const lineEnd = end === text.length || text[end] === "\n";
      if (lineStart && lineEnd) {
        if (end < text.length) end += 1;
        else if (from > 0) from -= 1;
      }
    }
    text = text.slice(0, from) + edit.new_text + text.slice(end);
  });
  if (trimEdges) text = text.trim();
  if (text.trim() === "") throw new SpanPatchRefused(whenEmpty);
  return text;
}
