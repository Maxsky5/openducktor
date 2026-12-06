/**
 * The mark of a cited passage in a block page. The page lines up the citation text of the app with
 * the text that it draws, so text that only one of them has, such as an image label or a footnote
 * number, cannot move the passage. It puts a wash under each line of the passage, and the app
 * reads the place of the first line, so the list can bring the passage into view.
 */
import type { BlockRenderMessage } from "../../block-page-messages";
import { alignTextRange } from "../../text-alignment";
import { type PageElement, pageDocument } from "./page-runtime";

// The app type check has no DOM library, so this module declares the DOM members that it reads.
type MarkRect = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};
type MarkText = { readonly parentElement: PageElement | null; readonly data: string };
type MarkRange = {
  setStart(node: MarkText, offset: number): void;
  setEnd(node: MarkText, offset: number): void;
  getClientRects(): ArrayLike<MarkRect>;
};
declare const document: {
  createRange(): MarkRange;
  createTreeWalker(root: PageElement, whatToShow: number): { nextNode(): MarkText | null };
};

const SHOW_TEXT = 4;

/** Elements that the reader does not see as text: math pictures, hidden markup, and the mark. */
const NOT_TEXT = [
  "svg",
  "math",
  "annotation",
  ".katex-mathml",
  "[aria-hidden='true']",
  // `block-page.css` hides these.
  "[data-markdown='code-header']",
  "[data-footnotes]",
  "[data-block-mark]",
].join(", ");

/** Where the first line of a marked passage is, in points from the top of the root. */
export type BlockMarkPlace = { top: number; height: number };

type TextPart = { node: MarkText; start: number };

/** The text that the page draws, and the text node of each part of it. */
type DrawnText = { text: string; parts: TextPart[] };

const readText = (root: PageElement): DrawnText => {
  const walker = document.createTreeWalker(root, SHOW_TEXT);
  const parts: TextPart[] = [];
  let text = "";
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node.parentElement?.closest(NOT_TEXT)) continue;
    parts.push({ node, start: text.length });
    text += node.data;
  }
  return { text, parts };
};

const pointAt = (parts: readonly TextPart[], offset: number, atEnd: boolean) => {
  for (const { node, start } of parts) {
    const end = start + node.data.length;
    if (atEnd ? offset > start && offset <= end : offset >= start && offset < end) {
      return { node, offset: offset - start };
    }
  }
  return null;
};

/**
 * Marks the passage in `root` with a wash of `color`, and gives the place of its first line. Null
 * when the drawn text does not show the passage.
 */
export const markBlockPassage = (
  root: PageElement,
  passage: NonNullable<BlockRenderMessage["mark"]>,
  color: string,
): BlockMarkPlace | null => {
  const { text, parts } = readText(root);
  const match = alignTextRange(passage.text, passage, text);
  if (match === null) return null;
  const from = pointAt(parts, match.start, false);
  const to = pointAt(parts, match.end, true);
  if (from === null || to === null) return null;
  const range = document.createRange();
  range.setStart(from.node, from.offset);
  range.setEnd(to.node, to.offset);
  const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0);
  const first = rects[0];
  if (first === undefined) return null;
  const origin = root.getBoundingClientRect();
  // The wash sits under the text, so the text keeps its color.
  const layer = pageDocument.createElement("div");
  layer.setAttribute("data-block-mark", "");
  for (const rect of rects) {
    const wash = pageDocument.createElement("div");
    wash.style.setProperty("left", `${rect.left - origin.left}px`);
    wash.style.setProperty("top", `${rect.top - origin.top}px`);
    wash.style.setProperty("width", `${rect.width}px`);
    wash.style.setProperty("height", `${rect.height}px`);
    wash.style.setProperty("background-color", color);
    layer.append(wash);
  }
  root.append(layer);
  return { top: first.top - origin.top, height: first.height };
};
