import { extractSuggestions, formatSuggestionPatch } from "../../suggestion-patch";

type GithubReviewCommentContentInput = {
  body: string;
  diffHunk: string | null;
  lineRanges: GithubReviewCommentLineRange[];
};

export type GithubReviewCommentLineRange = {
  startLine: number;
  endLine: number;
};

type GithubReviewCommentContent = {
  body: string;
  suggestionPatches: string[];
  suggestionWarning: string | null;
};

const DIFF_HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u;

const selectedRightSideLines = (
  diffHunk: string,
  startLine: number,
  endLine: number,
): string[] | null => {
  const selectedLines: string[] = [];
  let rightLineNumber: number | null = null;

  for (const line of diffHunk.split(/\r?\n/u)) {
    const hunkHeader = DIFF_HUNK_HEADER.exec(line);
    if (hunkHeader) {
      rightLineNumber = Number.parseInt(hunkHeader[1] ?? "", 10);
      continue;
    }
    if (rightLineNumber === null || line.startsWith("\\")) {
      continue;
    }
    const prefix = line.at(0);
    if (prefix === "-") {
      continue;
    }
    if (prefix !== "+" && prefix !== " ") {
      continue;
    }
    if (rightLineNumber >= startLine && rightLineNumber <= endLine) {
      selectedLines.push(line.slice(1));
    }
    rightLineNumber += 1;
  }

  const expectedLineCount = endLine - startLine + 1;
  if (selectedLines.length !== expectedLineCount) {
    return null;
  }
  return selectedLines;
};

export const parseGithubReviewCommentContent = ({
  body,
  diffHunk,
  lineRanges,
}: GithubReviewCommentContentInput): GithubReviewCommentContent => {
  const { body: markdownBody, blocks } = extractSuggestions(body);

  if (blocks.length === 0) {
    return { body: markdownBody, suggestionPatches: [], suggestionWarning: null };
  }
  if (!diffHunk || lineRanges.length === 0) {
    return { body: body.trim(), suggestionPatches: [], suggestionWarning: null };
  }

  for (const { startLine, endLine } of lineRanges) {
    const currentLines = selectedRightSideLines(diffHunk, startLine, endLine);
    if (currentLines) {
      return {
        body: markdownBody,
        suggestionPatches: blocks.map(({ replacement }) =>
          formatSuggestionPatch(startLine, currentLines, replacement),
        ),
        suggestionWarning: null,
      };
    }
  }

  return {
    body: body.trim(),
    suggestionPatches: [],
    suggestionWarning: "GitHub suggestion lines could not be located in the review diff hunk.",
  };
};
