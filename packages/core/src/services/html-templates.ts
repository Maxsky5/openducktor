const TEMPLATE_TAG = /<(\/?)template(?:\s[^>]*)?\/?>/gi;

/**
 * Replaces each outermost template element of `text` with spaces, so offsets stay the same. A
 * caller can find the tags in `scan`, a copy of `text` that blanks more of it.
 */
export const blankHtmlTemplates = (text: string, scan = text): string => {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let at = 0;
  for (const match of scan.matchAll(TEMPLATE_TAG)) {
    if (!match[1]) {
      if (depth++ === 0) start = match.index;
    } else if (depth > 0 && --depth === 0) {
      const end = match.index + match[0].length;
      parts.push(text.slice(at, start), " ".repeat(end - start));
      at = end;
    }
  }
  if (depth > 0) {
    parts.push(text.slice(at, start), " ".repeat(text.length - start));
    at = text.length;
  }
  parts.push(text.slice(at));
  return parts.join("");
};
