import { describe, expect, test } from "bun:test";
import {
  formatReviewCommentsBlock,
  readSentReviewComments,
  type ReviewComment,
} from "./review-comment-message";

const draft = (overrides: Partial<ReviewComment>): ReviewComment => ({
  filePath: "src/auth/session.ts",
  diffScope: "uncommitted",
  startLine: 42,
  endLine: 44,
  side: "new",
  text: "Handle the missing email.",
  codeContext: [
    { lineNumber: 41, text: "const user = await find();", isSelected: false },
    { lineNumber: 42, text: "if (!user.email) {", isSelected: true },
    { lineNumber: 43, text: "  return null; // | not a separator", isSelected: true },
    { lineNumber: 44, text: "}", isSelected: true },
  ],
  language: "ts",
  ...overrides,
});

describe("readSentReviewComments", () => {
  test("reads back each comment that the writer puts into a message", () => {
    const block = formatReviewCommentsBlock([
      draft({}),
      draft({
        filePath: "README.md",
        diffScope: "target",
        side: "old",
        startLine: 7,
        endLine: 7,
        text: "Keep this line.\n\n### Not a new comment",
        codeContext: [{ lineNumber: 7, text: "Old text", isSelected: true }],
        language: null,
      }),
    ]);
    const sent = readSentReviewComments(`Please fix these.\n\n${block}`);
    expect(sent?.start).toBe("Please fix these.".length);
    expect(sent?.end).toBe(`Please fix these.\n\n${block}`.length);
    expect(sent?.items).toEqual([
      {
        filePath: "src/auth/session.ts",
        folder: null,
        diffScope: "uncommitted",
        change: "added",
        startLine: 42,
        endLine: 44,
        language: "ts",
        codeLines: [
          { lineNumber: 42, text: "if (!user.email) {" },
          { lineNumber: 43, text: "  return null; // | not a separator" },
          { lineNumber: 44, text: "}" },
        ],
        comment: "Handle the missing email.",
      },
      {
        filePath: "README.md",
        folder: null,
        diffScope: "target",
        change: "removed",
        startLine: 7,
        endLine: 7,
        language: null,
        codeLines: [{ lineNumber: 7, text: "Old text" }],
        comment: "Keep this line.\n\n### Not a new comment",
      },
    ]);
  });

  test("names the folder of a comment only when the session works in another folder", () => {
    const comment = draft({ workingDirectory: "/repo" });
    expect(formatReviewCommentsBlock([comment], "/repo")).not.toContain("Folder:");
    // The worktree of the session does not exist before the first message.
    const block = formatReviewCommentsBlock([comment], null);
    expect(block).toContain("File: `src/auth/session.ts`\nFolder: `/repo`\nDiff:");
    expect(readSentReviewComments(block)?.items).toMatchObject([
      { filePath: "src/auth/session.ts", folder: "/repo", startLine: 42 },
    ]);
    // A comment of a session diff has no folder of its own.
    expect(formatReviewCommentsBlock([draft({})], null)).not.toContain("Folder:");
  });

  test("reads a message that has only review comments", () => {
    expect(readSentReviewComments(formatReviewCommentsBlock([draft({})]))?.start).toBe(0);
  });

  test("leaves text without a whole block as it is", () => {
    expect(readSentReviewComments("## Git Diff Comments are great")).toBeNull();
    const block = formatReviewCommentsBlock([draft({})]);
    expect(readSentReviewComments(block.replace("Lines: 42-44", "Lines: soon"))).toBeNull();
    expect(readSentReviewComments(block.replace("### Comment 1", "### Comment 2"))).toBeNull();
  });
});
