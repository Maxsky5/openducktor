import type { PhrasingContent } from "mdast";
import type { MarkdownDefinitions } from "./markdown-document";

type Font = "body" | "strong" | "emphasis" | "link" | "linkCode" | "footnote" | "code";
type Run = { text: string; font: Font };

/** Keep the fonts of text before code. A link can contain monospace text with no background. */
export function inlineCodeRuns(
  nodes: readonly PhrasingContent[],
  definitions: MarkdownDefinitions,
  pad: string,
): Run[] {
  const runs: Run[] = [];
  function visit(children: readonly PhrasingContent[], font: Font, linked: boolean): void {
    for (const node of children) {
      switch (node.type) {
        case "inlineCode":
        case "inlineMath":
          runs.push(
            linked
              ? { text: node.value, font: "linkCode" }
              : { text: pad + node.value + pad, font: "code" },
          );
          break;
        case "strong":
        case "emphasis":
          visit(node.children, node.type, linked);
          break;
        case "link":
          visit(node.children, "link", true);
          break;
        case "linkReference":
          if (definitions.has(node.identifier)) visit(node.children, "link", true);
          else visit(node.children, font, linked);
          break;
        case "delete":
          visit(node.children, font, linked);
          break;
        case "footnoteReference":
          runs.push({ text: node.label ?? node.identifier, font: "footnote" });
          break;
        case "text":
        case "html":
          runs.push({ text: node.value, font });
      }
    }
  }
  visit(nodes, "body", false);
  return runs;
}

type Part = Run & { offset: number; first: boolean; last: boolean };

/** Split runs at the actual native line breaks, including breaks inside long identifiers. */
export function inlineCodeLines<T extends { text: string }>(
  lines: readonly T[],
  runs: readonly Run[],
) {
  const text = lines.map((line) => line.text).join("");
  let offset = 0;
  const spans = runs.flatMap(({ text: value, font }) => {
    const start = text.indexOf(value, offset);
    if (start < 0) return [];
    offset = start + value.length;
    return [{ start, end: offset, font }];
  });

  let next = 0;
  let position = 0;
  return lines.flatMap((line) => {
    const parts: Part[] = [];
    let cursor = position;
    const limit = position + line.text.length;
    let throughCode = 0;
    for (let span = spans[next]; span && span.start < limit; span = spans[++next]) {
      const start = Math.max(position, span.start);
      const end = Math.min(limit, span.end);
      if (cursor < start) {
        // Native text also includes the quote marks and image labels that surround Markdown.
        parts.push({
          offset: cursor,
          text: text.slice(cursor, start),
          font: "body",
          first: true,
          last: true,
        });
      }
      const first = start === span.start;
      const last = end === span.end;
      const code = span.font === "code";
      const content = text.slice(code && first ? start + 1 : start, code && last ? end - 1 : end);
      if (content) {
        parts.push({ offset: start, text: content, font: span.font, first, last });
        if (code) throughCode = parts.length;
      }
      cursor = end;
      if (!last) break;
    }
    position = limit;
    return throughCode ? [{ line, parts: parts.slice(0, throughCode) }] : [];
  });
}
