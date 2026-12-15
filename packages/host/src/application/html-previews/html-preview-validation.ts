// A tag name ends at whitespace, `/`, or `>`, so `<style-guide>` is not a `<style>` element. A
// quoted attribute value can hold `>`, as in `<style media="(width > 400px)">`.
const STYLE_ELEMENT = String.raw`<style(?=[\s/>]|$)(?:[^>"']|"[^"]*(?:"|$)|'[^']*(?:'|$))*(?:>|$)([\s\S]*?)(?:<\/style\s*>|$)`;
export const HTML_STYLE_ELEMENT = new RegExp(STYLE_ELEMENT, "dgi");
// Mask HTML comments, raw-text elements, and templates without shifting offsets so scans only
// inspect real stylesheets and attributes inside HTML start tags. A <style> element matches
// first and stays whole, so tag names or `<!--` in its CSS do not mask the rest of the page.
const NON_MARKUP_BLOCK = new RegExp(
  String.raw`${STYLE_ELEMENT}|<!--[\s\S]*?(?:-->|$)|<(script|textarea|title|xmp|iframe|noembed|noframes|noscript)(?=[\s/>]|$)[\s\S]*?(?:<\/\2\s*>|$)|<plaintext(?=[\s/>]|$)[\s\S]*$`,
  "gi",
);
const TEMPLATE_TAG = /<(\/?)template(?:\s[^>]*)?\/?>/gi;
export const HTML_START_TAG = /<[a-z][a-z0-9:-]*(?:\s+(?:[^"'>]|"[^"]*"|'[^']*')*)?>/dgi;
/** The frame height that viewport height units resolve to, in CSS pixels. */
const HTML_PREVIEW_VIEWPORT_HEIGHT_PX = 800;
// vb and vmax follow the frame height too; vmin stays, as the frame width caps it.
const VIEWPORT_HEIGHT_LENGTH = String.raw`(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?[sld]?v(?:h|b|max)`;
// In CSS, skip escapes, comments, strings, and unquoted url() bodies whole. The lookbehind skips
// base64 runs and identifiers such as `.h-100vh`.
const CSS_VIEWPORT_HEIGHT_LENGTH = new RegExp(
  String.raw`\\[\s\S][\w-]*|url\((?!\s*["'])[^)]*\)?|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\\r\n\f])*"?|'(?:\\[\s\S]|[^'\\\r\n\f])*'?|(?<![\w.+\\-])([+-]?${VIEWPORT_HEIGHT_LENGTH})(?![\w-])`,
  "gi",
);
// Tailwind arbitrary values join tokens with `-`, `+`, and `_`, as in `h-[calc(100vh-4rem)]`, so a
// sign before a length is an operator and stays. Skip custom property names such as `--h-100vh`.
const TAILWIND_VIEWPORT_HEIGHT_LENGTH = new RegExp(
  String.raw`--[\w-]*|(?<![a-z0-9.])(${VIEWPORT_HEIGHT_LENGTH})(?![a-z0-9])`,
  "gi",
);
// Tailwind height utilities with variants and `!`, like min-h-screen, md:h-dvh, lg:!h-[85vh].
const TAILWIND_HEIGHT_CLASS = /(^|:)(!?)(min-h|max-h|h)-(screen|[sld]vh|\[[^\]]*\])(!?)$/i;

export type HtmlTagAttribute = {
  name: string;
  value: string;
  valueStart: number;
  valueEnd: number;
};

const blank = (text: string): string => " ".repeat(text.length);

export const maskHtmlNonMarkup = (html: string): string => {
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
export const scanStartTagAttributes = (tag: string, tagOffset = 0): HtmlTagAttribute[] => {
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

// The sign stays as written, so `-0vh` becomes `-0px` and an operator such as `+20vh` keeps its `+`.
const viewportHeightToPixels = (length: string): string => {
  const sign = /^[+-]/.test(length) ? length.charAt(0) : "";
  const value = Number.parseFloat(length.slice(sign.length));
  const pixels = Number(((value * HTML_PREVIEW_VIEWPORT_HEIGHT_PX) / 100).toFixed(4));
  return `${sign}${pixels}px`;
};

const rewriteLength = (match: string, length: string | undefined): string =>
  length === undefined ? match : viewportHeightToPixels(length);

const rewriteCssViewportHeights = (css: string): string =>
  css.replace(CSS_VIEWPORT_HEIGHT_LENGTH, rewriteLength);

const rewriteTailwindClass = (className: string): string =>
  className.replace(
    TAILWIND_HEIGHT_CLASS,
    (
      _match,
      boundary: string,
      important: string,
      utility: string,
      value: string,
      suffix: string,
    ) => {
      const arbitrary = value.startsWith("[")
        ? value.replace(TAILWIND_VIEWPORT_HEIGHT_LENGTH, rewriteLength)
        : `[${HTML_PREVIEW_VIEWPORT_HEIGHT_PX}px]`;
      return `${boundary}${important}${utility}-${arbitrary}${suffix}`;
    },
  );

const rewriteTailwindClasses = (classes: string): string =>
  classes.replace(/\S+/g, rewriteTailwindClass);

type HtmlEdit = { start: number; end: number; text: string };

/**
 * Rewrites viewport height CSS units and Tailwind viewport height classes to fixed pixel heights
 * based on `HTML_PREVIEW_VIEWPORT_HEIGHT_PX`. The preview frame grows to fit its page, so a height
 * that follows the frame would make it grow again and again. Skips comments, scripts, templates,
 * and plain text.
 */
export const rewriteHtmlPreviewViewportHeights = (html: string): string => {
  const masked = maskHtmlNonMarkup(html);
  const edits: HtmlEdit[] = [];
  // Masking finds the ranges; the rewrite reads the original text, where masked spans stay intact.
  const edit = (start: number, end: number, rewrite: (text: string) => string) => {
    const text = html.slice(start, end);
    const rewritten = rewrite(text);
    if (rewritten !== text) edits.push({ start, end, text: rewritten });
  };

  for (const match of masked.matchAll(HTML_STYLE_ELEMENT)) {
    const body = match.indices?.[1];
    if (body) edit(body[0], body[1], rewriteCssViewportHeights);
  }

  // Mask <style> bodies before scanning start tags so CSS content cannot look like HTML tags.
  const tagsOnly = masked.replaceAll(HTML_STYLE_ELEMENT, blank);
  for (const tagMatch of tagsOnly.matchAll(HTML_START_TAG)) {
    for (const attribute of scanStartTagAttributes(tagMatch[0], tagMatch.index)) {
      if (attribute.name === "style") {
        edit(attribute.valueStart, attribute.valueEnd, rewriteCssViewportHeights);
      } else if (attribute.name === "class") {
        edit(attribute.valueStart, attribute.valueEnd, rewriteTailwindClasses);
      }
    }
  }

  if (edits.length === 0) return html;
  edits.sort((a, b) => a.start - b.start);
  const parts: string[] = [];
  let at = 0;
  for (const { start, end, text } of edits) {
    parts.push(html.slice(at, start), text);
    at = end;
  }
  parts.push(html.slice(at));
  return parts.join("");
};
