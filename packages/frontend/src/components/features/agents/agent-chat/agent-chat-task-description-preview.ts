import { prepareMarkdownRenderContent } from "@/components/ui/markdown-render-content";

export const TASK_DESCRIPTION_PREVIEW_MAX_CHARACTERS = 480;

const IMAGE_TOKEN_START = "![";
const IMAGE_TOKEN_MAX_EXTENSION = 240;
const INDEX_NOT_FOUND = -1;

const isHighSurrogate = (codeUnit: number): boolean => codeUnit >= 0xd800 && codeUnit <= 0xdbff;

const isWhitespace = (character: string | undefined): boolean =>
  character === " " || character === "\t" || character === "\n" || character === "\r";

const findInlineImageEnd = (body: string, openIndex: number, limit: number): number => {
  let depth = 0;
  let titleDelimiter = "";
  let escaped = false;
  const stop = Math.min(limit, body.length);
  for (let index = openIndex; index < stop; index += 1) {
    const character = body[index];
    if (escaped) {
      escaped = false;
    } else if (character === "\\") {
      escaped = true;
    } else if (titleDelimiter !== "") {
      if (character === titleDelimiter) {
        titleDelimiter = "";
      }
    } else if ((character === '"' || character === "'") && isWhitespace(body[index - 1])) {
      titleDelimiter = character;
    } else if (character === "(") {
      depth += 1;
    } else if (character === ")") {
      depth -= 1;
      if (depth === 0) {
        return index + 1;
      }
    }
  }
  return INDEX_NOT_FOUND;
};

/** Where to cut the preview, so that it holds the last image completely or not at all. */
const findPreviewCut = (body: string, end: number): number => {
  const imageStart = body.slice(0, end).lastIndexOf(IMAGE_TOKEN_START);
  if (imageStart === INDEX_NOT_FOUND) return end;

  const limit = end + IMAGE_TOKEN_MAX_EXTENSION;
  const bounded = body.slice(0, limit);
  const altEnd = bounded.indexOf("]", imageStart + 2);
  // Without a closing bracket the token is no image, so it can be cut as text.
  if (altEnd === INDEX_NOT_FOUND) return end;

  const delimiter = body[altEnd + 1];
  let imageEnd = altEnd + 1;
  if (delimiter === "[") {
    const referenceEnd = bounded.indexOf("]", altEnd + 2);
    if (referenceEnd === INDEX_NOT_FOUND) return imageStart;
    imageEnd = referenceEnd + 1;
  } else if (delimiter === "(") {
    imageEnd = findInlineImageEnd(body, altEnd + 1, limit);
    if (imageEnd === INDEX_NOT_FOUND) return imageStart;
  }
  return Math.max(end, imageEnd);
};

export const buildTaskDescriptionPreviewMarkdown = (description: string): string => {
  const body = prepareMarkdownRenderContent(description, true);
  const limit = TASK_DESCRIPTION_PREVIEW_MAX_CHARACTERS;
  const end = isHighSurrogate(body.charCodeAt(limit - 1)) ? limit - 1 : limit;
  return body.slice(0, findPreviewCut(body, end));
};
