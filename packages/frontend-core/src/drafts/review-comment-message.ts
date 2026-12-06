import type { DiffScope } from "../types/diff-scope";
import type { InlineCommentDraft } from "./inline-comment-draft-store";

/**
 * The review comments that a sent message carries in the text that `formatReviewCommentsBlock`
 * writes. A client reads them back to show each comment as feedback, not as raw Markdown.
 */
export type SentReviewComment = {
  filePath: string;
  diffScope: DiffScope;
  change: "added" | "removed";
  startLine: number;
  endLine: number;
  /** The fence language of the code lines, or null for plain text. */
  language: string | null;
  codeLines: { lineNumber: number; text: string }[];
  comment: string;
};

const HEADING = "## Git Diff Comments";

const DIFF_SCOPE_LABELS = {
  uncommitted: "uncommitted changes",
  target: "branch changes",
} satisfies Record<DiffScope, string>;

/** The selected code lines, or all context lines when none is selected. */
const formatCodeLines = (codeContext: InlineCommentDraft["codeContext"]): string[] => {
  const selected = codeContext.filter((line) => line.isSelected);
  return (selected.length > 0 ? selected : codeContext).map(
    ({ lineNumber, text }) => `${lineNumber} | ${text}`,
  );
};

/**
 * The block of the Git diff comments that a message carries after the user text, or an empty
 * string when there are none. Runtime history keeps the block, so its text must not change.
 */
export const formatReviewCommentsBlock = (
  comments: readonly Pick<
    InlineCommentDraft,
    | "filePath"
    | "diffScope"
    | "side"
    | "startLine"
    | "endLine"
    | "codeContext"
    | "language"
    | "text"
  >[],
): string => {
  if (comments.length === 0) return "";
  const sections = comments.map((comment, index) => {
    const startLine = Math.min(comment.startLine, comment.endLine);
    const endLine = Math.max(comment.startLine, comment.endLine);
    const fence = comment.language && comment.language.length > 0 ? comment.language : "text";
    return [
      `### Comment ${index + 1}`,
      `File: \`${comment.filePath}\``,
      `Diff: ${DIFF_SCOPE_LABELS[comment.diffScope]}`,
      `Change: ${comment.side === "old" ? "removed" : "added"}`,
      `Lines: ${startLine === endLine ? startLine : `${startLine}-${endLine}`}`,
      ["Context:", `\`\`\`${fence}`, ...formatCodeLines(comment.codeContext), "```"].join("\n"),
      `Instruction: ${comment.text}`,
    ].join("\n");
  });
  return [HEADING, ...sections].join("\n\n");
};

const SECTION_HEAD =
  /^### Comment (\d+)\nFile: `([^`\n]*)`\nDiff: (uncommitted changes|branch changes)\nChange: (added|removed)\nLines: (\d+)(?:-(\d+))?\nContext:\n```([^\n]*)\n/;
const CODE_END = "\n```\nInstruction: ";
const CODE_LINE = /^(\d+) \| ([\s\S]*)$/;

const readCodeLines = (code: string): SentReviewComment["codeLines"] | null => {
  const lines: SentReviewComment["codeLines"] = [];
  for (const line of code.split("\n")) {
    const match = CODE_LINE.exec(line);
    if (!match?.[1] || match[2] === undefined) return null;
    lines.push({ lineNumber: Number(match[1]), text: match[2] });
  }
  return lines;
};

/** The review comments of a block body, or null when the body is not a whole block. */
const readSections = (body: string): SentReviewComment[] | null => {
  const comments: SentReviewComment[] = [];
  let rest = body;
  while (rest.length > 0) {
    const head = SECTION_HEAD.exec(rest);
    if (!head || Number(head[1]) !== comments.length + 1) return null;
    const [, , filePath = "", scope = "", change = "", start = "", end, fence = ""] = head;
    const afterHead = rest.slice(head[0].length);
    const codeEnd = afterHead.indexOf(CODE_END);
    if (codeEnd < 0) return null;
    const codeLines = readCodeLines(afterHead.slice(0, codeEnd));
    if (codeLines === null) return null;
    const afterCode = afterHead.slice(codeEnd + CODE_END.length);
    const next = afterCode.indexOf(`\n\n### Comment ${comments.length + 2}\n`);
    comments.push({
      filePath,
      diffScope: scope === "branch changes" ? "target" : "uncommitted",
      change: change === "removed" ? "removed" : "added",
      startLine: Number(start),
      endLine: Number(end ?? start),
      language: fence === "text" ? null : fence,
      codeLines,
      comment: next < 0 ? afterCode : afterCode.slice(0, next),
    });
    rest = next < 0 ? "" : afterCode.slice(next + 2);
  }
  return comments.length > 0 ? comments : null;
};

/**
 * The review comments block at the end of a message text, or null when the text does not end with
 * a whole block. `start` is the end of the text before the block without trailing whitespace.
 */
export const readSentReviewComments = (
  text: string,
): { start: number; end: number; items: SentReviewComment[] } | null => {
  const marker = `${HEADING}\n\n### Comment 1\n`;
  const blockStart = text.startsWith(marker) ? 0 : text.lastIndexOf(`\n${marker}`) + 1;
  if (blockStart === 0 && !text.startsWith(marker)) return null;
  const items = readSections(text.slice(blockStart + HEADING.length + 2));
  if (items === null) return null;
  return { start: text.slice(0, blockStart).trimEnd().length, end: text.length, items };
};

/** The short target of a review comment: the file name and its lines, such as `auth.ts:42–48`. */
export const reviewCommentTarget = (
  filePath: string,
  startLine: number,
  endLine: number,
): string => {
  const name = filePath.slice(filePath.lastIndexOf("/") + 1);
  const first = Math.min(startLine, endLine);
  const last = Math.max(startLine, endLine);
  return first === last ? `${name}:${first}` : `${name}:${first}–${last}`;
};
