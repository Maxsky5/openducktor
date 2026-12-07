import { describe, expect, test } from "bun:test";
import { resolveAgentChatRuntimePresentation } from "@openducktor/frontend-core/sessions/send/agent-chat-runtime-presentation";
import type { AgentChatTranscriptRow } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import { buildMessage } from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { documentCitationText } from "@/rich-content/markdown/citation-text";
import { parseMarkdownDocument } from "@/rich-content/markdown/markdown-document";
import { LONG_MESSAGE_CHARACTERS, messageParts } from "../transcript/transcript-message-parts";
import {
  type ChatCitationSelector,
  createCitationSelector,
} from "@openducktor/frontend-core/citations/chat-citations";
import {
  openCitation,
  pendingReplyCitation,
  pendingReplyPartsComment,
  replyCiteRequest,
  replyPassageRange,
  replyRowPartTexts,
  replyRowSource,
} from "./transcript-citations";

const { presentToolCall } = resolveAgentChatRuntimePresentation({
  runtimeDefinitions: [],
  runtimeKind: null,
});

const reply = (id: string, content: string): AgentChatMessage =>
  buildMessage("assistant", content, { id, meta: { kind: "assistant" } });

const rowsOf = (...messages: AgentChatMessage[]): AgentChatTranscriptRow[] =>
  messages.map((message) => ({ kind: "message", key: `row:${message.id}`, message }));

/** A reply long enough to show as parts, with `marker` in its last paragraph. */
const longReply = (marker: string): string => {
  const paragraph = `${"Plain words fill this paragraph. ".repeat(30).trim()}`;
  const count = Math.ceil(LONG_MESSAGE_CHARACTERS / paragraph.length) + 2;
  return [...Array.from({ length: count }, () => paragraph), `The ${marker} ends it.`].join("\n\n");
};

describe("replyCiteRequest", () => {
  test("gives the source and the citation text of a reply", () => {
    const rows = rowsOf(reply("a", "Use **bold** text.\n\n- one\n- two"));
    const request = replyCiteRequest(rows, "a", presentToolCall);
    expect(request?.source).toEqual({ kind: "reply", messageId: "a", textIndex: 0 });
    expect(request?.text).toBe("Use bold text.\n\none\ntwo");
    expect(request?.cite({ quote: "bold text.\n\none", occurrence: 0 })?.markdown).toBe(
      "**bold** text.\n\n- one",
    );
  });

  test("gives no request for a row that is not a reply", () => {
    const rows = rowsOf(buildMessage("user", "Question", { id: "u" }));
    expect(replyCiteRequest(rows, "u", presentToolCall)).toBeNull();
    expect(replyCiteRequest(rows, "missing", presentToolCall)).toBeNull();
  });

  test("joins the parts of a long reply as one text", () => {
    const content = longReply("marker");
    const rows = rowsOf(reply("long", content));
    const row = rows[0]!;
    expect(messageParts(row, presentToolCall)?.length).toBeGreaterThan(1);
    // Plain paragraphs show as they are, so the citation text is the reply text.
    expect(replyCiteRequest(rows, "long", presentToolCall)?.text).toBe(content);
  });
});

describe("openCitation", () => {
  test("opens the row of a reply and marks the passage", () => {
    const rows = rowsOf(reply("a", "First reply."), reply("b", "Second reply with a passage."));
    const opening = openCitation(
      rows,
      {
        source: { kind: "reply", messageId: "b", textIndex: 0 },
        selector: { quote: "a passage", occurrence: 0 },
      },
      presentToolCall,
    );
    expect(opening).toEqual({
      kind: "open",
      rowIndex: 1,
      mark: {
        kind: "reply",
        messageId: "b",
        selector: { quote: "a passage", occurrence: 0 },
        comment: "",
        range: { start: 18, end: 27 },
      },
    });
  });

  test("says when the row is missing or the passage is not in it", () => {
    const rows = rowsOf(reply("a", "Some reply."));
    const selector = { quote: "Some", occurrence: 0 };
    expect(
      openCitation(
        rows,
        { source: { kind: "reply", messageId: "gone", textIndex: 0 }, selector },
        presentToolCall,
      ),
    ).toEqual({ kind: "unavailable" });
    expect(
      openCitation(
        rows,
        {
          source: { kind: "reply", messageId: "a", textIndex: 0 },
          selector: { quote: "Some", occurrence: 1 },
        },
        presentToolCall,
      ),
    ).toEqual({ kind: "unavailable" });
  });

  test("opens the part of a long reply where the passage starts", () => {
    const rows = rowsOf(reply("long", longReply("marker")));
    const parts = messageParts(rows[0]!, presentToolCall)!;
    const opening = openCitation(
      rows,
      {
        source: { kind: "reply", messageId: "long", textIndex: 0 },
        selector: { quote: "marker ends", occurrence: 0 },
        comment: " Check this. ",
      },
      presentToolCall,
    );
    if (opening.kind !== "open" || opening.mark.kind !== "parts") {
      throw new Error("The passage did not open in the parts of the reply.");
    }
    const lastPart = parts.at(-1)!;
    expect(opening.mark.startPartKey).toBe(lastPart.key);
    const range = opening.mark.ranges.get(lastPart.key);
    const partText = documentCitationText(parseMarkdownDocument(lastPart.chunk.text, null)).text;
    expect(range && partText.slice(range.start, range.end)).toBe("marker ends");
    expect(opening.mark.ranges.size).toBe(1);
    // The last part shows the comment under the reply text.
    expect(opening.mark.comment).toBe("Check this.");
  });

  test("marks every part of a passage across parts, and starts at its first part", () => {
    const rows = rowsOf(reply("long", longReply("marker")));
    const parts = messageParts(rows[0]!, presentToolCall)!;
    const firstLength = documentCitationText(parseMarkdownDocument(parts[0]!.chunk.text, null)).text
      .length;
    // The last words of the first part and the first words of the second part.
    const { text } = replyCiteRequest(rows, "long", presentToolCall)!;
    const selector = createCitationSelector(text, firstLength - 20, firstLength + 14)!;
    const opening = openCitation(
      rows,
      { source: { kind: "reply", messageId: "long", textIndex: 0 }, selector },
      presentToolCall,
    );
    if (opening.kind !== "open" || opening.mark.kind !== "parts") {
      throw new Error("The passage did not open in the parts of the reply.");
    }
    expect(opening.mark.ranges.size).toBe(2);
    expect(opening.mark.startPartKey).toBe(parts[0]!.key);
  });
});

describe("pendingReplyCitation", () => {
  const citation = (messageId: string, quote: string, textIndex = 0) => ({
    source: { kind: "reply" as const, messageId, textIndex },
    selector: { quote, occurrence: 0 },
  });
  const pendingOf = (
    rows: readonly AgentChatTranscriptRow[],
    message: AgentChatMessage,
    citations: ReturnType<typeof citation>[],
  ) => pendingReplyCitation(message, replyRowSource(rows, message.id), citations);

  test("finds the comment on a passage of the reply and the range of the passage", () => {
    const message = reply("msg-1", "First line.\n\nThe **second** line.");
    const passage = citation("msg-1", "second line");
    const found = pendingOf(rowsOf(message), message, [citation("other", "First line."), passage]);
    expect(found).toBe(passage);
    expect(replyPassageRange(message, passage.selector)).toEqual({ start: 17, end: 28 });
  });

  test("gives no comment when the row does not have the passage", () => {
    const message = reply("msg-1", "First line.");
    expect(pendingOf(rowsOf(message), message, [citation("msg-1", "Another line")])).toBeNull();
  });

  test("gives each reply row of one runtime message only its own comment", () => {
    const textOf = (id: string) =>
      buildMessage("assistant", "Same line.", {
        id,
        meta: { kind: "assistant", sourceMessageId: "msg-1" },
      });
    const first = textOf("a");
    const second = textOf("b");
    const rows = rowsOf(first, second);
    const secondComment = citation("msg-1", "Same line.", 1);
    expect(pendingOf(rows, first, [secondComment])).toBeNull();
    expect(pendingOf(rows, second, [secondComment])).toBe(secondComment);
  });
});

describe("pendingReplyPartsComment", () => {
  const rows = rowsOf(reply("long", longReply("marker")));
  const source = { kind: "reply" as const, messageId: "long", textIndex: 0 };
  const parts = replyRowPartTexts(rows, "long", presentToolCall)!;
  const pendingOf = (citations: { source: typeof source; selector: ChatCitationSelector }[]) =>
    pendingReplyPartsComment(replyRowSource(rows, "long"), citations, () => parts);

  test("marks each part that holds a piece of the passage", () => {
    // The last words of the first part and the first words of the second part.
    const { text } = replyCiteRequest(rows, "long", presentToolCall)!;
    const firstLength = parts[0]!.text.length;
    const passage = {
      source,
      selector: createCitationSelector(text, firstLength - 20, firstLength + 14)!,
    };
    const other = { source: { ...source, messageId: "other" }, selector: passage.selector };
    const found = pendingOf([other, passage]);
    expect(found?.citation).toBe(passage);
    expect([...(found?.ranges.keys() ?? [])]).toEqual([parts[0]!.key, parts[1]!.key]);
    const marked = parts.map((part) => {
      const range = found?.ranges.get(part.key);
      return range ? part.text.slice(range.start, range.end) : "";
    });
    expect(marked.join(" ").trim()).toBe(passage.selector.quote.replace(/\s+/g, " "));
    // The rows of the reply read the same result, so a store selector keeps it.
    expect(pendingOf([other, passage])).toBe(found);
  });

  test("gives no comment when the parts do not have the passage", () => {
    expect(
      pendingOf([{ source, selector: { quote: "Not in the reply", occurrence: 0 } }]),
    ).toBeNull();
  });
});
