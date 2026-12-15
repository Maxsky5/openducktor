import {
  HTML_START_TAG,
  HTML_STYLE_ELEMENT,
  maskHtmlNonMarkup,
  maskHtmlStyleElements,
  scanStartTagAttributes,
} from "./html-preview-markup";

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
const TAILWIND_ARBITRARY_VALUE = /\[[^\]]*\]/g;
// Tailwind keyword utilities that mean 100vh, with variants and `!`, like md:h-dvh or !min-h-screen.
const TAILWIND_VIEWPORT_HEIGHT_KEYWORD = /(^|:)(!?)(min-h|max-h|h)-(?:screen|[sld]vh)(!?)$/i;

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

// Rewrite lengths in every arbitrary value, such as `mt-[100vh]` or `[height:100vh]`, as the CSS
// rewrite does for every property.
const rewriteTailwindClass = (className: string): string =>
  className
    .replace(TAILWIND_ARBITRARY_VALUE, (value) =>
      value.replace(TAILWIND_VIEWPORT_HEIGHT_LENGTH, rewriteLength),
    )
    .replace(
      TAILWIND_VIEWPORT_HEIGHT_KEYWORD,
      (_match, boundary: string, important: string, utility: string, suffix: string) =>
        `${boundary}${important}${utility}-[${HTML_PREVIEW_VIEWPORT_HEIGHT_PX}px]${suffix}`,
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
  const tagsOnly = maskHtmlStyleElements(masked);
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
