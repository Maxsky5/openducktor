import { tokenizer, TokenType } from "@csstools/css-tokenizer";
import { scanHtmlMarkup, spliceText, type TextEdit } from "./html-preview-markup";

/** The frame height that viewport height units resolve to, in CSS pixels. */
const HTML_PREVIEW_VIEWPORT_HEIGHT_PX = 800;
// vb and vmax follow the frame height too; vmin stays, as the frame width caps it.
const VIEWPORT_HEIGHT_UNIT = String.raw`[sld]?v(?:h|b|max)`;
const VIEWPORT_HEIGHT_UNIT_NAME = new RegExp(`^${VIEWPORT_HEIGHT_UNIT}$`, "i");
// Most CSS has no viewport height unit, so a quick check skips the tokenizer.
const MAY_HAVE_VIEWPORT_HEIGHT = new RegExp(VIEWPORT_HEIGHT_UNIT, "i");
const VIEWPORT_HEIGHT_LENGTH = String.raw`(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?${VIEWPORT_HEIGHT_UNIT}`;
// Tailwind arbitrary values join tokens with `-`, `+`, and `_`, as in `h-[calc(100vh-4rem)]`, so a
// sign before a length is an operator and stays. Skip custom property names such as `--h-100vh`.
const TAILWIND_VIEWPORT_HEIGHT_LENGTH = new RegExp(
  String.raw`--[\w-]*|(?<![a-z0-9.])(${VIEWPORT_HEIGHT_LENGTH})(?![a-z0-9])`,
  "gi",
);
// An unclosed bracket runs to the end of the class, so the scan stays linear.
const TAILWIND_ARBITRARY_VALUE = /\[[^\]]*\]?/g;
// Tailwind keyword utilities that mean 100vh, with variants and `!`, like md:h-dvh or !min-h-screen.
const TAILWIND_VIEWPORT_HEIGHT_KEYWORD = /(^|:)(!?)(min-h|max-h|h)-(?:screen|[sld]vh)(!?)$/i;

const toPixels = (magnitude: number): string =>
  `${Number(((magnitude * HTML_PREVIEW_VIEWPORT_HEIGHT_PX) / 100).toFixed(4))}px`;

/**
 * Rewrites viewport lengths of CSS. The tokenizer skips comments, strings, url() bodies, escapes, and
 * names such as `.h-100vh`. The sign stays as written, so `-0vh` becomes `-0px`. Collects the class
 * names of selectors into `selectorClasses` when given.
 */
const rewriteCssViewportHeights = (css: string, selectorClasses?: Set<string>): string => {
  if (!selectorClasses && !MAY_HAVE_VIEWPORT_HEIGHT.test(css)) return css;
  const edits: TextEdit[] = [];
  const lexer = tokenizer({ css });
  let afterDot = false;
  for (let token = lexer.nextToken(); token[0] !== TokenType.EOF; token = lexer.nextToken()) {
    if (afterDot && token[0] === TokenType.Ident) selectorClasses?.add(token[4].value);
    afterDot = token[0] === TokenType.Delim && token[4].value === ".";
    if (token[0] !== TokenType.Dimension || !VIEWPORT_HEIGHT_UNIT_NAME.test(token[4].unit))
      continue;
    const { signCharacter = "", value } = token[4];
    edits.push({
      start: token[2] + signCharacter.length,
      end: token[3] + 1,
      text: toPixels(Math.abs(value)),
    });
  }
  return spliceText(css, edits);
};

// Rewrite lengths in every arbitrary value, such as `mt-[100vh]` or `[height:100vh]`, as the CSS
// rewrite does for every property.
const rewriteTailwindClass = (className: string): string =>
  className
    .replace(TAILWIND_ARBITRARY_VALUE, (value) =>
      value.replace(TAILWIND_VIEWPORT_HEIGHT_LENGTH, (match, length: string | undefined) =>
        length === undefined ? match : toPixels(Number.parseFloat(length)),
      ),
    )
    .replace(
      TAILWIND_VIEWPORT_HEIGHT_KEYWORD,
      (_match, boundary: string, important: string, utility: string, suffix: string) =>
        `${boundary}${important}${utility}-[${HTML_PREVIEW_VIEWPORT_HEIGHT_PX}px]${suffix}`,
    );

/**
 * Rewrites viewport height CSS units and Tailwind viewport height classes to fixed pixel heights
 * based on `HTML_PREVIEW_VIEWPORT_HEIGHT_PX`. The preview frame grows to fit its page, so a height
 * that follows the frame would make it grow again and again. Skips comments, scripts, templates,
 * and plain text.
 */
export const rewriteHtmlPreviewViewportHeights = (html: string): string => {
  const edits: TextEdit[] = [];
  // Masking finds the ranges; the rewrite reads the original text, where masked spans stay intact.
  const edit = (start: number, end: number, rewrite: (text: string) => string) => {
    const text = html.slice(start, end);
    const rewritten = rewrite(text);
    if (rewritten !== text) edits.push({ start, end, text: rewritten });
  };

  // A class that a <style> rule defines stays, because the CSS rewrite already changes that rule.
  const selectorClasses = new Set<string>();
  scanHtmlMarkup(html, {
    styleBody: (start, end) =>
      edit(start, end, (css) => rewriteCssViewportHeights(css, selectorClasses)),
    startTag: (_tag, attributes) => {
      for (const { name, valueStart, valueEnd } of attributes) {
        if (name === "style") edit(valueStart, valueEnd, (css) => rewriteCssViewportHeights(css));
        else if (name === "class") {
          edit(valueStart, valueEnd, (classes) =>
            classes.replace(/\S+/g, (className) =>
              selectorClasses.has(className) ? className : rewriteTailwindClass(className),
            ),
          );
        }
      }
    },
  });

  return spliceText(html, edits);
};
