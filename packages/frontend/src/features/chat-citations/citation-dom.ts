/**
 * The citation text of a source is the visible text of its rendered Markdown, without UI chrome
 * such as copy buttons, icons, and code language labels. These helpers map between that text and
 * the DOM of the source root.
 */

/** The attribute of the root that holds the rendered Markdown of one citable source. */
export const CITATION_SOURCE_ATTRIBUTE = "data-citation-source";

/**
 * Elements whose text is UI chrome, not source text. The renderer makes the number of a footnote
 * reference and the back link of a footnote, so the Markdown citation text does not have them. A
 * Mermaid diagram adds no text, also when it shows an error. An image adds no text, also when it
 * shows a load status: the status element has `data-citation-skip`.
 */
const CHROME_SELECTOR = [
  "button",
  "svg",
  "[data-diagram-error]",
  "[aria-hidden='true']",
  "[data-citation-skip]",
  "[data-words-island-fallback]",
  "[data-markdown='code-header']",
  "[data-footnote-ref]",
  "[data-footnote-backref]",
].join(",");

/**
 * Math that the renderer draws as a picture. Its label holds its TeX source, which is its citation
 * text. A selection takes or leaves a formula whole.
 */
const MATH_SELECTOR = "svg[data-markdown='math'], svg[data-markdown='math-display']";

/**
 * An element that shows other text than its Markdown, such as a file link with a short label. Its
 * citation text is the value of this attribute. A selection takes or leaves the element whole.
 */
const CITATION_TEXT_ATTRIBUTE = "data-citation-text";

/** Elements that count as one unit of citation text. */
const UNIT_SELECTOR = `${MATH_SELECTOR}, [${CITATION_TEXT_ATTRIBUTE}]`;

const unitElementText = (element: Element): string =>
  (element.matches(MATH_SELECTOR)
    ? element.getAttribute("aria-label")
    : element.getAttribute(CITATION_TEXT_ATTRIBUTE)) ?? "";

/** A text node, or an element that counts as one unit, such as a formula. */
type CitationUnit = { node: Text | Element; start: number; text: string };

export type CitationText = { text: string; units: CitationUnit[] };

export const readCitationText = (root: Element): CitationText => {
  const units: CitationUnit[] = [];
  let text = "";
  const walker = root.ownerDocument.createTreeWalker(
    root,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode: (node) => {
        if (node instanceof Element) {
          return node.matches(UNIT_SELECTOR) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        }
        const parent = node.parentElement;
        if (parent?.closest(UNIT_SELECTOR)) return NodeFilter.FILTER_REJECT;
        const chrome = parent?.closest(CHROME_SELECTOR);
        return chrome && root.contains(chrome)
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT;
      },
    },
  );
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    // SAFETY: The walker accepts text nodes and unit elements only.
    const unit = node as Text | Element;
    const unitText = unit instanceof Element ? unitElementText(unit) : unit.data;
    units.push({ node: unit, start: text.length, text: unitText });
    text += unitText;
  }
  return { text, units };
};

/**
 * The offset of a DOM boundary point in the citation text. A point inside a unit element, such as
 * a formula, moves to the start of the element, or to its end for the end of a range.
 */
const offsetOf = (
  citation: CitationText,
  container: Node,
  offset: number,
  atEnd: boolean,
): number => {
  const point = container.ownerDocument?.createRange();
  if (!point) return 0;
  point.setStart(container, offset);
  for (const unit of citation.units) {
    if (unit.node === container) return unit.start + Math.min(offset, unit.text.length);
    if (unit.node instanceof Element && unit.node.contains(container)) {
      return atEnd ? unit.start + unit.text.length : unit.start;
    }
    // The first unit after the point starts the rest of the text.
    if (point.comparePoint(unit.node, 0) > 0) return unit.start;
  }
  return citation.text.length;
};

/** The start and end of a part of the citation text. */
export type CitationTextRange = { start: number; end: number };

/** The offsets of a DOM range in the citation text. */
export const readRangeOffsets = (citation: CitationText, range: Range): CitationTextRange => ({
  start: offsetOf(citation, range.startContainer, range.startOffset, false),
  end: offsetOf(citation, range.endContainer, range.endOffset, true),
});

type CitationPoint = { node: Text | Element; offset: number };

/** The DOM point of an offset. An offset inside a unit element gives the edge of the whole element. */
const pointAt = (citation: CitationText, offset: number, atEnd: boolean): CitationPoint | null => {
  for (const { node, start, text } of citation.units) {
    const end = start + text.length;
    if (atEnd ? offset <= end && offset > start : offset < end) {
      if (node instanceof Text) return { node, offset: offset - start };
      const parent = node.parentElement;
      if (!parent) return null;
      const index = Array.prototype.indexOf.call(parent.childNodes, node);
      return { node: parent, offset: atEnd ? index + 1 : index };
    }
  }
  return null;
};

/** The DOM range of a part of the citation text, or null for an empty part. */
export const toDomRange = (citation: CitationText, start: number, end: number): Range | null => {
  const from = pointAt(citation, start, false);
  const to = pointAt(citation, end, true);
  if (!from || !to) return null;
  const range = from.node.ownerDocument.createRange();
  range.setStart(from.node, from.offset);
  range.setEnd(to.node, to.offset);
  return range;
};

/** The source root that holds the node, or null. */
export const closestCitationRoot = (node: Node | null): HTMLElement | null => {
  const element = node instanceof Element ? node : (node?.parentElement ?? null);
  return element?.closest<HTMLElement>(`[${CITATION_SOURCE_ATTRIBUTE}]`) ?? null;
};
