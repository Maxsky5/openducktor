import type { GitDiffScope } from "./git-schemas";

/**
 * The codec of the Git diff comments that a message carries after the text of the user. Every
 * client and the host read them back from the runtime history.
 */

/** A diff comment as a client keeps it before the send. */
export type ReviewComment = {
  filePath: string;
  diffScope: GitDiffScope;
  startLine: number;
  endLine: number;
  side: "old" | "new";
  text: string;
  codeContext: readonly { lineNumber: number; text: string; isSelected: boolean }[];
  language: string | null;
  /**
   * The folder of the diff, for a comment that the user wrote on a session draft. A comment without
   * it belongs to the current folder of its owner.
   */
  workingDirectory?: string | undefined;
};

/** True when the comment belongs to the diff of the folder. */
export const isReviewCommentInFolder = (
  comment: Pick<ReviewComment, "workingDirectory">,
  folder: string | null | undefined,
): boolean => comment.workingDirectory === undefined || comment.workingDirectory === folder;

/**
 * The review comments that a sent message carries in the text that `formatReviewCommentsBlock`
 * writes. A client reads them back to show each comment as feedback, not as raw Markdown.
 */
export type SentReviewComment = {
  filePath: string;
  /** The folder of the change, or null when it is the folder of the session. */
  folder: string | null;
  diffScope: GitDiffScope;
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
} satisfies Record<GitDiffScope, string>;

/** The selected code lines, or all context lines when none is selected. */
export const reviewCommentCodeLines = (
  codeContext: ReviewComment["codeContext"],
): SentReviewComment["codeLines"] => {
  const selected = codeContext.filter((line) => line.isSelected);
  return (selected.length > 0 ? selected : codeContext).map(({ lineNumber, text }) => ({
    lineNumber,
    text,
  }));
};

/**
 * The block of the Git diff comments that a message carries after the user text, or an empty
 * string when there are none. Runtime history keeps the block, so its text must not change. A
 * comment names its folder when it is not `sessionFolder`, so the agent looks in the right place.
 * A null `sessionFolder` is a folder that does not exist yet.
 */
export const formatReviewCommentsBlock = (
  comments: readonly ReviewComment[],
  sessionFolder: string | null = null,
): string => {
  if (comments.length === 0) return "";
  const sections = comments.map((comment, index) => {
    const startLine = Math.min(comment.startLine, comment.endLine);
    const endLine = Math.max(comment.startLine, comment.endLine);
    const fence = comment.language && comment.language.length > 0 ? comment.language : "text";
    const codeLines = reviewCommentCodeLines(comment.codeContext).map(
      ({ lineNumber, text }) => `${lineNumber} | ${text}`,
    );
    return [
      `### Comment ${index + 1}`,
      `File: \`${comment.filePath}\``,
      ...(isReviewCommentInFolder(comment, sessionFolder)
        ? []
        : [`Folder: \`${comment.workingDirectory}\``]),
      `Diff: ${DIFF_SCOPE_LABELS[comment.diffScope]}`,
      `Change: ${comment.side === "old" ? "removed" : "added"}`,
      `Lines: ${startLine === endLine ? startLine : `${startLine}-${endLine}`}`,
      ["Context:", `\`\`\`${fence}`, ...codeLines, "```"].join("\n"),
      `Instruction: ${comment.text}`,
    ].join("\n");
  });
  return [HEADING, ...sections].join("\n\n");
};

const SECTION_HEAD =
  /^### Comment (\d+)\nFile: `([^`\n]*)`(?:\nFolder: `([^`\n]*)`)?\nDiff: (uncommitted changes|branch changes)\nChange: (added|removed)\nLines: (\d+)(?:-(\d+))?\nContext:\n```([^\n]*)\n/;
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
    const [, , filePath = "", folder = null, scope = "", change = "", start = "", end, fence = ""] =
      head;
    const afterHead = rest.slice(head[0].length);
    const codeEnd = afterHead.indexOf(CODE_END);
    if (codeEnd < 0) return null;
    const codeLines = readCodeLines(afterHead.slice(0, codeEnd));
    if (codeLines === null) return null;
    const afterCode = afterHead.slice(codeEnd + CODE_END.length);
    const next = afterCode.indexOf(`\n\n### Comment ${comments.length + 2}\n`);
    comments.push({
      filePath,
      folder,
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
