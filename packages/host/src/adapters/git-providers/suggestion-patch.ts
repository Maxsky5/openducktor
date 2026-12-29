export const splitLines = (text: string): string[] =>
  text.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");

/** The lines of a suggestion block. An empty suggestion removes the lines. */
const replacementLines = (replacement: string): string[] =>
  replacement.length === 0 ? [] : splitLines(replacement);

/** The unified hunk that replaces `currentLines`, which start at `startLine`, with a suggestion. */
export const formatSuggestionPatch = (
  startLine: number,
  currentLines: readonly string[],
  replacement: string,
): string => {
  const nextLines = replacementLines(replacement);
  return [
    `@@ -${startLine},${currentLines.length} +${startLine},${nextLines.length} @@`,
    ...currentLines.map((line) => `-${line}`),
    ...nextLines.map((line) => `+${line}`),
  ].join("\n");
};

/** The hunk that replaces lines `startLine` to `endLine` of a file, or null outside the file. */
export const fileSuggestionPatch = (
  fileContent: string,
  startLine: number,
  endLine: number,
  replacement: string,
): string | null => {
  if (startLine < 1 || endLine < startLine) return null;
  const currentLines = splitLines(fileContent).slice(startLine - 1, endLine);
  return currentLines.length === endLine - startLine + 1
    ? formatSuggestionPatch(startLine, currentLines, replacement)
    : null;
};

// A suggestion that contains a code block has a longer fence. The block ends at a line with the
// same fence, so a shorter inner fence stays part of the suggestion.
const SUGGESTION_BLOCK = /^(`{3,})suggestion([^\r\n]*)\r?\n([\s\S]*?)^\1[ \t]*\r?$/gmu;
/** GitLab reads only this form, with the lines above and below, and shows any other block as code. */
export const GITLAB_SUGGESTION_BLOCK =
  /^(`{3,})suggestion((?::-\d+\+\d+)?[ \t]*)\r?\n([\s\S]*?)^\1[ \t]*\r?$/gmu;

export const hasSuggestion = (body: string, block = SUGGESTION_BLOCK): boolean =>
  body.search(block) !== -1;

/** Cuts the suggestion blocks out of a comment. `info` is the text after the word `suggestion`. */
export const extractSuggestions = (body: string, block = SUGGESTION_BLOCK) => {
  const blocks: { info: string; replacement: string }[] = [];
  const text = body
    .replace(block, (_block, _fence: string, info: string, replacement: string) => {
      blocks.push({ info: info.trim(), replacement: replacement.replace(/\r?\n$/u, "") });
      return "";
    })
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
  return { body: text, blocks };
};
