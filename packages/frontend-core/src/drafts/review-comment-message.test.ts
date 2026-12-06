import { describe, expect, test } from "bun:test";
import type { InlineCommentDraft } from "./inline-comment-draft-store";
import {
  formatReviewCommentsBlock,
  readSentReviewComments,
  reviewCommentTarget,
} from "./review-comment-message";

const draft = (overrides: Partial<InlineCommentDraft>): InlineCommentDraft => ({
  id: "d1",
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
  revision: 1,
  submissionId: null,
  createdAt: 0,
  updatedAt: 0,
  status: "pending",
  ...overrides,
});

describe("readSentReviewComments", () => {
  test("reads back each comment that the writer puts into a message", () => {
    const block = formatReviewCommentsBlock([
      draft({}),
      draft({
        id: "d2",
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

describe("reviewCommentTarget", () => {
  test("names the file and its lines", () => {
    expect(reviewCommentTarget("src/auth/session.ts", 44, 42)).toBe("session.ts:42–44");
    expect(reviewCommentTarget("README.md", 7, 7)).toBe("README.md:7");
  });
});
