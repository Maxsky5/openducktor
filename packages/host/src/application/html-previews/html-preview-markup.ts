// A tag name ends at whitespace, `/`, or `>`, so `<style-guide>` is not a `<style>` element. A
// quoted attribute value can hold `>`, as in `<style media="(width > 400px)">`.
const STYLE_ELEMENT = String.raw`<style(?=[\s/>]|$)(?:[^>"']|"[^"]*(?:"|$)|'[^']*(?:'|$))*(?:>|$)([\s\S]*?)(?:<\/style\s*>|$)`;
const HTML_STYLE_ELEMENT = new RegExp(STYLE_ELEMENT, "dgi");
// Mask HTML comments, raw-text elements, and templates without shifting offsets so scans only
// inspect real stylesheets and attributes inside HTML start tags. A <style> element matches
// first and stays whole, so tag names or `<!--` in its CSS do not mask the rest of the page.
const NON_MARKUP_BLOCK = new RegExp(
  String.raw`${STYLE_ELEMENT}|<!--[\s\S]*?(?:-->|$)|<(script|textarea|title|xmp|iframe|noembed|noframes|noscript)(?=[\s/>]|$)[\s\S]*?(?:<\/\2\s*>|$)|<plaintext(?=[\s/>]|$)[\s\S]*$`,
  "gi",
);
const TEMPLATE_TAG = /<(\/?)template(?:\s[^>]*)?\/?>/gi;
const HTML_START_TAG = /<[a-z][a-z0-9:-]*(?:\s+(?:[^"'>]|"[^"]*"|'[^']*')*)?>/dgi;
type HtmlTagAttribute = {
  name: string;
  value: string;
  valueStart: number;
  valueEnd: number;
};

const blank = (text: string): string => " ".repeat(text.length);

const maskHtmlNonMarkup = (html: string): string => {
  const masked = html.replaceAll(NON_MARKUP_BLOCK, (match, styleBody: string | undefined) =>
    styleBody === undefined ? blank(match) : match,
  );
  // Template tags in CSS text are not markup.
  const outsideStyles = masked.replaceAll(HTML_STYLE_ELEMENT, blank);
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let at = 0;
  for (const match of outsideStyles.matchAll(TEMPLATE_TAG)) {
    if (!match[1]) {
      if (depth++ === 0) start = match.index;
    } else if (depth > 0 && --depth === 0) {
      const end = match.index + match[0].length;
      parts.push(masked.slice(at, start), " ".repeat(end - start));
      at = end;
    }
  }
  if (depth > 0) {
    parts.push(masked.slice(at, start), " ".repeat(masked.length - start));
    at = masked.length;
  }
  parts.push(masked.slice(at));
  return parts.join("");
};

/**
 * Parses attributes of one HTML start tag sequentially so quoted values of other attributes cannot
 * match as target attributes and valid adjacent HTML5 attributes (`alt="x"src="..."`) are read.
 */
const scanStartTagAttributes = (tag: string, tagOffset = 0): HtmlTagAttribute[] => {
  const attributes: HtmlTagAttribute[] = [];
  let cursor = 1;
  while (cursor < tag.length && !/[\s/>]/.test(tag.charAt(cursor))) cursor += 1;

  while (cursor < tag.length) {
    while (cursor < tag.length && /[\s/]/.test(tag.charAt(cursor))) cursor += 1;
    if (cursor >= tag.length || tag.charAt(cursor) === ">") break;

    const nameStart = cursor;
    while (cursor < tag.length && !/[\s=/>"']/.test(tag.charAt(cursor))) cursor += 1;
    if (cursor === nameStart) {
      cursor += 1;
      continue;
    }
    const name = tag.slice(nameStart, cursor).toLowerCase();

    while (cursor < tag.length && /\s/.test(tag.charAt(cursor))) cursor += 1;
    if (tag.charAt(cursor) !== "=") continue;
    cursor += 1;
    while (cursor < tag.length && /\s/.test(tag.charAt(cursor))) cursor += 1;

    const quote = tag.charAt(cursor);
    let valueStart: number;
    let valueEnd: number;
    if (quote === '"' || quote === "'") {
      cursor += 1;
      valueStart = cursor;
      const closeIndex = tag.indexOf(quote, cursor);
      valueEnd = closeIndex === -1 ? tag.length : closeIndex;
      cursor = closeIndex === -1 ? tag.length : closeIndex + 1;
    } else {
      valueStart = cursor;
      while (cursor < tag.length && !/[\s>]/.test(tag.charAt(cursor))) cursor += 1;
      valueEnd = cursor;
    }

    attributes.push({
      name,
      value: tag.slice(valueStart, valueEnd),
      valueStart: tagOffset + valueStart,
      valueEnd: tagOffset + valueEnd,
    });
  }

  return attributes;
};

export type HtmlMarkupVisitor = {
  /** The body of a `<style>` element, as offsets into the HTML. */
  styleBody: (start: number, end: number) => void;
  /** A start tag outside `<style>` elements, with attribute offsets into the HTML. */
  startTag: (tag: string, attributes: HtmlTagAttribute[]) => void;
};

/**
 * Visits the stylesheets and start tags of real markup in document order of each kind. Skips
 * comments, raw-text elements, and templates.
 */
export const scanHtmlMarkup = (html: string, visitor: HtmlMarkupVisitor): void => {
  const masked = maskHtmlNonMarkup(html);
  for (const match of masked.matchAll(HTML_STYLE_ELEMENT)) {
    const body = match.indices?.[1];
    if (body) visitor.styleBody(body[0], body[1]);
  }

  // Mask <style> elements before scanning start tags so CSS content cannot look like HTML tags.
  const tagsOnly = masked.replaceAll(HTML_STYLE_ELEMENT, blank);
  for (const tagMatch of tagsOnly.matchAll(HTML_START_TAG)) {
    visitor.startTag(tagMatch[0], scanStartTagAttributes(tagMatch[0], tagMatch.index));
  }
};

export type TextEdit = { start: number; end: number; text: string };

/** Replaces each span of `text` with its edit. Edits must not overlap. */
export const spliceText = (text: string, edits: readonly TextEdit[]): string => {
  if (edits.length === 0) return text;
  const parts: string[] = [];
  let at = 0;
  for (const edit of edits.toSorted((left, right) => left.start - right.start)) {
    parts.push(text.slice(at, edit.start), edit.text);
    at = edit.end;
  }
  parts.push(text.slice(at));
  return parts.join("");
};
