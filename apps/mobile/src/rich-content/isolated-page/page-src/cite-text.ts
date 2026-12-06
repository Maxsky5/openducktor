/**
 * The Cite page. It shows the citation text of a reply or a plan as one plain text node, so the
 * user can select a passage with the native touch handles of the WebView. React Native cannot
 * read a selection in native text. The page sends each selection change to the app as offsets in
 * the citation text, at most once per frame.
 */
// Installs the built-ins that older WebViews lack, before any other page module runs.
import "./shared/page-globals";
import { CITE_PAGE_CHANNEL, type CitePageInbound } from "../cite-page-messages";
import { pageDocument, startPageChannel } from "./shared/page-runtime";

// The app type check has no DOM library, so the page declares the DOM members that it reads.
type PageNode = { readonly nodeType: number };
type CiteRoot = PageNode & { textContent: string | null; readonly firstChild: PageNode | null };
type PageRange = {
  readonly startContainer: PageNode;
  readonly startOffset: number;
  readonly endContainer: PageNode;
  readonly endOffset: number;
  selectNodeContents(node: PageNode): void;
  setEnd(node: PageNode, offset: number): void;
  comparePoint(node: PageNode, offset: number): number;
  toString(): string;
};
declare const document: {
  getElementById(id: string): CiteRoot | null;
  createRange(): PageRange;
  getSelection(): {
    readonly rangeCount: number;
    getRangeAt(index: number): PageRange;
    removeAllRanges(): void;
  } | null;
  addEventListener(type: "selectionchange", listener: () => void): void;
};
declare function requestAnimationFrame(callback: (time: number) => void): number;

const MAX_ERROR_LENGTH = 4_000;

const findRoot = (): CiteRoot => {
  const element = document.getElementById("root");
  if (element === null) throw new Error("The isolated page template has no #root element.");
  return element;
};

const root = findRoot();
let textNode: PageNode | null = null;
let textLength = 0;
let lastStart = -1;
let lastEnd = -1;
let framePending = false;

const fail = (message: string): void => {
  post({ type: "cite_error", message: message.slice(0, MAX_ERROR_LENGTH) || "The page failed." });
};

const show = (message: CitePageInbound): void => {
  const style = pageDocument.documentElement.style;
  style.setProperty("--text", message.colors.text);
  style.setProperty("--selection", message.colors.selection);
  style.setProperty("--font-size", `${message.fontSize}px`);
  style.setProperty("--line-height", String(message.lineHeight / message.fontSize));
  style.setProperty("--font-scale", String(message.fontScale));
  document.getSelection()?.removeAllRanges();
  // The page shows the text as one text node, so a selection offset in it is a citation offset.
  root.textContent = message.text;
  textNode = root.firstChild;
  textLength = message.text.length;
  lastStart = -1;
  lastEnd = -1;
  report();
};

/** The offset in the citation text of a selection point. Points outside the text clamp to it. */
const offsetOf = (container: PageNode, offset: number): number => {
  if (container === textNode) return offset;
  // A point in another node, such as the root after Select All, needs a measure.
  const probe = document.createRange();
  probe.selectNodeContents(root);
  const position = probe.comparePoint(container, offset);
  if (position < 0) return 0;
  if (position > 0) return textLength;
  probe.setEnd(container, offset);
  return probe.toString().length;
};

const report = (): void => {
  const selection = document.getSelection();
  let start = 0;
  let end = 0;
  if (selection !== null && selection.rangeCount > 0 && textNode !== null) {
    const range = selection.getRangeAt(0);
    start = offsetOf(range.startContainer, range.startOffset);
    end = Math.max(start, offsetOf(range.endContainer, range.endOffset));
  }
  if (start === lastStart && end === lastEnd) return;
  lastStart = start;
  lastEnd = end;
  post({ type: "cite_selection", start, end });
};

const post = startPageChannel(CITE_PAGE_CHANNEL, { onMessage: show, onFailure: fail });

// A drag of a selection handle changes the selection on each move, so the page reports the
// latest selection once per frame.
document.addEventListener("selectionchange", () => {
  if (framePending) return;
  framePending = true;
  requestAnimationFrame(() => {
    framePending = false;
    report();
  });
});
