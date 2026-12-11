/**
 * The remark step the console's Markdown renderer and `docText` share, so a
 * doc's text as the server reads it is the text the reader draws. A plain
 * module: the Worker imports it without React. ADR-0029.
 */
import { TODO_MENTION } from "~/concepts/todo-mentions";

export type MdastNode = {
  type: string;
  value?: string;
  url?: string;
  data?: { hProperties?: Record<string, unknown> };
  children?: MdastNode[];
};

/** A link the renderer above draws as a to-do's card. */
function mentionNode(id: string): MdastNode {
  return {
    type: "link",
    url: `/todos?open=${encodeURIComponent(id)}`,
    data: { hProperties: { dataMention: id } },
    children: [{ type: "text", value: id }],
  };
}

/**
 * `todo:tdo_…` in running text, or alone in inline code as agents often
 * write it, becomes a mention. Inside a link the id is that link's text and
 * stays it; fenced code is code.
 */
export function remarkTodoMentions() {
  return (tree: MdastNode): void => {
    const visit = (node: MdastNode): void => {
      if (!node.children || node.type === "link") return;
      node.children = node.children.flatMap((child) => {
        if (child.type === "inlineCode" && child.value) {
          const whole = child.value.match(TODO_MENTION);
          return whole?.[0] === child.value
            ? [mentionNode(child.value)]
            : [child];
        }
        if (child.type !== "text" || !child.value) {
          visit(child);
          return [child];
        }
        const parts: MdastNode[] = [];
        let at = 0;
        for (const match of child.value.matchAll(TODO_MENTION)) {
          const start = match.index ?? 0;
          if (start > at) {
            parts.push({ type: "text", value: child.value.slice(at, start) });
          }
          parts.push(mentionNode(match[0]));
          at = start + match[0].length;
        }
        if (!parts.length) return [child];
        if (at < child.value.length) {
          parts.push({ type: "text", value: child.value.slice(at) });
        }
        return parts;
      });
    };
    visit(tree);
  };
}
