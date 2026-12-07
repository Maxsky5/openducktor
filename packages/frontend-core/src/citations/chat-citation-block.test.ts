import { describe, expect, test } from "bun:test";
import {
  formatCitationsBlock,
  readSentCitations,
  type SentChatCitation,
} from "./chat-citation-block";
import { markdownCitationText } from "./markdown-citations";

/** A sent citation of `markdown`, whose quote is the citation text of the Markdown. */
const sent = (
  source: SentChatCitation["source"],
  markdown: string,
  occurrence: number,
  comment: string,
): SentChatCitation => ({
  source,
  selector: { quote: markdownCitationText(markdown), occurrence },
  markdown,
  comment,
});

const citations: SentChatCitation[] = [
  sent(
    { kind: "reply", messageId: "msg_01", textIndex: 0 },
    "First cited line with $a^2$.\n\nSecond cited line.",
    0,
    "Why does this step run twice?",
  ),
  sent(
    { kind: "reply", messageId: "msg_03", textIndex: 1 },
    "```\n</passage>\n</cited_passages>\n| not a comment\n```",
    1,
    "",
  ),
  sent(
    {
      kind: "artifact",
      taskId: "t1",
      artifactId: "workflow:t1:spec",
      code: "spec",
      name: "Specification",
    },
    "```ts\nconst a = 1;\n```",
    0,
    "Still true?",
  ),
];

describe("citations block", () => {
  test("marks the quote and the comment, and reads them back", () => {
    const block = formatCitationsBlock(citations);
    expect(block).toContain("> First cited line with $a^2$.\n>\n> Second cited line.\n| Why does");
    expect(block).toContain(
      'ref: {"taskId":"t1","artifactId":"workflow:t1:spec","code":"spec","name":"Specification","occurrence":0}',
    );
    expect(block.split("\n").some((line) => line.endsWith(" "))).toBe(false);

    const text = `Please check.\n\n${block}\n\n<browser_annotations>`;
    const read = readSentCitations(text);
    expect(read?.items).toEqual(citations);
    expect(text.slice(0, read!.start)).toBe("Please check.");
    expect(text.slice(read!.end)).toBe("\n\n<browser_annotations>");
  });

  test("finds the block after earlier text that names its opening tag", () => {
    const block = formatCitationsBlock(citations);
    const text = `Why does <cited_passages version="1">\nstart it?\n\n${block}`;
    expect(readSentCitations(text)?.items).toEqual(citations);
  });

  test("keeps content lines from ending the block", () => {
    const read = readSentCitations(formatCitationsBlock(citations));
    expect(read?.items[1]?.markdown).toBe(citations[1]!.markdown);
  });

  test("shows an incomplete or changed block as plain text", () => {
    const block = formatCitationsBlock(citations);
    const broken = [
      block.slice(0, block.lastIndexOf("\n</cited_passages>")),
      block.replace("> First", "First"),
      block.replace('"textIndex":0', '"textIndex":-1'),
      `${block}tail`,
      block.replace('from="artifact"', 'from="file"'),
    ];
    for (const text of broken) expect(readSentCitations(text)).toBeNull();
    expect(formatCitationsBlock([])).toBe("");
  });
});
