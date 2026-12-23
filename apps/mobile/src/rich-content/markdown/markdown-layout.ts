/** Layout facts of Markdown nodes that native views need. Each view memoizes them by node. */
import type { List, ListItem, Nodes, PhrasingContent, Table } from "mdast";
import { MARKDOWN_BODY, type MarkdownVariant } from "./markdown-context";
import type { MarkdownDefinitions } from "./markdown-document";

/** `prose ul` padding and `li` padding: the item text starts 30 points in, 28 in `compact`. */
export const MARKER_COLUMN = { document: 24, compact: 22 } as const;
export const MARKER_GAP = 6;

/** The characters of an ordered list number column: its longest number and a period. */
export const listNumberColumnCharacters = (list: List): number => {
  const start = list.start ?? 1;
  const last = start + list.children.length - 1;
  return Math.max(String(start).length, String(last).length) + 1;
};

/**
 * Width in points of a list marker column. Holds the bullet, checkbox, or the longest number of an
 * ordered list. A Space Grotesk digit is about 0.6 of the font size wide.
 */
export const listMarkerColumnWidth = (
  numberCharacters: number,
  variant: MarkdownVariant,
  fontScale: number,
): number =>
  Math.max(
    MARKER_COLUMN[variant],
    Math.ceil(numberCharacters * MARKDOWN_BODY[variant].fontSize * 0.6 * fontScale) + 4,
  );

export const plainText = (node: Nodes): string => {
  if ("value" in node) return node.value;
  if (node.type === "image" || node.type === "imageReference") return node.alt ?? "";
  if ("children" in node) return node.children.map(plainText).join("");
  return "";
};

export type ListItemMarker =
  | { kind: "checkbox"; checked: boolean }
  | { kind: "text"; text: string };

/**
 * The mark before a list item: the bullet or the number, or only the checkbox of a task item, as
 * GitHub and the desktop show it. `position` is the number of an ordered item.
 */
export const listItemMarker = (
  item: ListItem,
  ordered: boolean,
  position: number,
): ListItemMarker => {
  if (item.checked === true || item.checked === false) {
    return { kind: "checkbox", checked: item.checked };
  }
  return { kind: "text", text: ordered ? `${position}.` : "•" };
};

const MIN_COLUMN_WIDTH = 72;
const MAX_COLUMN_WIDTH = 260;
/** The desktop `prose` cell padding: 0.5714286em on each side, 8 points. */
const CELL_PADDING = 16;

/**
 * Column widths in points for a table that scrolls sideways. Each column fits its longest cell,
 * within limits, so all rows line up. Long cells wrap inside the limit.
 */
export const tableColumnWidths = (table: Table, characterWidth: number): number[] => {
  const columns = Math.max(
    table.align?.length ?? 0,
    ...table.children.map((row) => row.children.length),
  );
  return Array.from({ length: columns }, (_, column) => {
    const longest = Math.max(
      0,
      ...table.children.map((row) => {
        const cell = row.children[column];
        return cell === undefined ? 0 : plainText(cell).length;
      }),
    );
    const width = Math.ceil(longest * characterWidth) + CELL_PADDING;
    return Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, width));
  });
};

export type ParagraphSegment =
  | { readonly kind: "text"; readonly nodes: readonly PhrasingContent[] }
  | { readonly kind: "image"; readonly url: string; readonly alt: string };

/**
 * Splits a paragraph at its images, so each image shows as a block at the full width. Space
 * between two images does not make a text segment.
 */
export const paragraphSegments = (
  children: readonly PhrasingContent[],
  definitions: MarkdownDefinitions,
): ParagraphSegment[] => {
  const segments: ParagraphSegment[] = [];
  let run: PhrasingContent[] = [];
  const endRun = (): void => {
    if (run.some((node) => node.type !== "text" || node.value.trim().length > 0)) {
      segments.push({ kind: "text", nodes: run });
    }
    run = [];
  };
  for (const node of children) {
    const url =
      node.type === "image"
        ? node.url
        : node.type === "imageReference"
          ? definitions.get(node.identifier)?.url
          : undefined;
    if (url === undefined || (node.type !== "image" && node.type !== "imageReference")) {
      run.push(node);
      continue;
    }
    endRun();
    segments.push({ kind: "image", url, alt: node.alt ?? "" });
  }
  endRun();
  return segments;
};
