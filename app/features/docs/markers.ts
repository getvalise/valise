/**
 * The reader's thread markers: for each anchored open thread, a numbered
 * link to its card at the end of its quote, placed while the body is
 * rendered on the server, so a marker and its link work without scripting.
 * The offsets are `anchorQuote`'s over `docText`, and this walks the tree
 * with the same `hastText`, so an offset names the same character here.
 * A marker carries `data-quote-skip`, so it never enters the text a quote
 * is taken from. ADR-0029, "How a quote is marked".
 */
import { type HastNode, hastText } from "~/concepts/doc-text";

export type Marker = { threadId: string; number: number; end: number };

export function rehypeDocMarkers({ markers }: { markers: Marker[] }) {
  return (tree: HastNode): void => {
    if (!markers.length) return;
    const { segments } = hastText(tree);
    // From the last offset back, so a split never moves an offset still due.
    for (const marker of [...markers].sort(
      (a, b) => b.end - a.end || b.number - a.number,
    )) {
      const at = segments.find(
        (s) =>
          s.start < marker.end &&
          marker.end <= s.start + (s.node.value ?? "").length,
      );
      if (!at) continue;
      const link = markerNode(marker);
      // A quote that ends inside a link: after the link, never an anchor
      // inside an anchor.
      const outer = at.path.findIndex(
        (node) => node.type === "element" && node.tagName === "a",
      );
      if (outer > 0) {
        const parent = at.path[outer - 1];
        const children = parent.children ?? [];
        children.splice(children.indexOf(at.path[outer]) + 1, 0, link);
        continue;
      }
      const parent = at.path.at(-1);
      if (!parent?.children) continue;
      const value = at.node.value ?? "";
      const cut = marker.end - at.start;
      const tail = value.slice(cut);
      at.node.value = value.slice(0, cut);
      const index = parent.children.indexOf(at.node);
      parent.children.splice(
        index + 1,
        0,
        link,
        ...(tail ? [{ type: at.node.type, value: tail }] : []),
      );
    }
  };
}

function markerNode({ threadId, number }: Marker): HastNode {
  return {
    type: "element",
    tagName: "a",
    properties: {
      href: `#thread-${threadId}`,
      id: `marker-${threadId}`,
      className: ["doc-marker"],
      dataQuoteSkip: "",
      dataMarker: threadId,
      ariaLabel: `Comment ${number}`,
    },
    children: [
      {
        type: "element",
        tagName: "span",
        properties: {},
        children: [{ type: "text", value: String(number) }],
      },
    ],
  };
}
