import { describe, expect, test } from "bun:test";
import { formatCitationsBlock } from "../../citations/chat-citation-block";
import { formatReviewCommentsBlock } from "../../drafts/review-comment-message";
import { readSentMessageBlocks } from "./sent-message-blocks";

const citation = {
  source: { kind: "reply" as const, messageId: "msg-1", textIndex: 0 },
  selector: { quote: "Run the build.", occurrence: 0 },
  markdown: "Run the build.",
  comment: "Which build?",
};
const CITATIONS = formatCitationsBlock([citation]);
const COMMENTS = formatReviewCommentsBlock([
  {
    filePath: "src/a.ts",
    diffScope: "uncommitted",
    side: "new",
    startLine: 2,
    endLine: 2,
    codeContext: [{ lineNumber: 2, text: "const a = 1;", isSelected: true }],
    language: "ts",
    text: "Rename a.",
  },
]);
const comments = [expect.objectContaining({ filePath: "src/a.ts", comment: "Rename a." })];

describe("readSentMessageBlocks", () => {
  test("reads the comments before the citations as one range, with text after it", () => {
    const text = `Look.\n\n${COMMENTS}\n\n${CITATIONS}\n\n<browser_annotations>`;
    const blocks = readSentMessageBlocks(text);
    expect(blocks).toEqual({
      start: "Look.".length,
      end: text.length - "\n\n<browser_annotations>".length,
      citations: [citation],
      reviewComments: comments,
    });
  });

  test("reads each block alone", () => {
    expect(readSentMessageBlocks(`Look.\n\n${COMMENTS}`)).toMatchObject({
      start: 5,
      citations: [],
      reviewComments: comments,
    });
    expect(readSentMessageBlocks(CITATIONS)).toMatchObject({
      start: 0,
      end: CITATIONS.length,
      reviewComments: [],
    });
    expect(readSentMessageBlocks("Look.")).toBeNull();
  });

  test("reads no comments that come after the citations", () => {
    const blocks = readSentMessageBlocks(`Look.\n\n${CITATIONS}\n\n${COMMENTS}`);
    expect(blocks).toMatchObject({ start: 5, reviewComments: [] });
    expect(blocks?.citations).toEqual([citation]);
  });
});
