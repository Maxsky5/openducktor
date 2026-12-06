import { describe, expect, test } from "bun:test";
import { buildMessage } from "../test-support/agent-chat-transcript-fixtures";
import type { AgentChatMessage } from "../types/agent-orchestrator";
import {
  citationChipText,
  createCitationSelector,
  findCitationSourceMessage,
  isCitationOfReply,
  readCitationSource,
  readCitationSources,
  resolveCitationSelector,
} from "./chat-citations";

const reply = (id: string, content: string, sourceMessageId?: string): AgentChatMessage => {
  const meta: Extract<AgentChatMessage["meta"], { kind: "assistant" }> = { kind: "assistant" };
  if (sourceMessageId) meta.sourceMessageId = sourceMessageId;
  return buildMessage("assistant", content, { id, meta });
};

const tool = (
  id: string,
  meta: Partial<Extract<AgentChatMessage["meta"], { kind: "tool" }>>,
): AgentChatMessage =>
  buildMessage("tool", "", {
    id,
    meta: {
      kind: "tool",
      partId: id,
      callId: `call-${id}`,
      tool: "odt_set_task_artifact",
      toolType: "workflow",
      status: "completed",
      ...meta,
    },
  });

describe("citation sources", () => {
  test("gives the same reply ID live and after a history reload", () => {
    const live = [reply("msg_x", "Final answer")];
    const history = [reply("text:msg_x:msg_x:text", "Final answer", "msg_x")];
    expect(readCitationSource(live, live[0]!)).toEqual({
      kind: "reply",
      messageId: "msg_x",
      textIndex: 0,
    });
    expect(readCitationSource(history, history[0]!)).toEqual(readCitationSource(live, live[0]!));
  });

  test("counts the reply rows of one runtime message and finds each row again", () => {
    const messages = [
      reply("a", "First part", "msg_1"),
      tool("t", { tool: "bash", toolType: "bash" }),
      reply("b", "Second part", "msg_1"),
    ];
    const source = readCitationSource(messages, messages[2]!);
    expect(source).toEqual({ kind: "reply", messageId: "msg_1", textIndex: 1 });
    expect(findCitationSourceMessage(messages, source!)?.id).toBe("b");
    expect(
      findCitationSourceMessage(messages, { kind: "reply", messageId: "msg_1", textIndex: 2 }),
    ).toBeNull();
  });

  test("reads the source of each row of a transcript in one pass", () => {
    const messages = [
      reply("a", "First part", "msg_1"),
      tool("t", { tool: "bash", toolType: "bash" }),
      reply("b", "Second part", "msg_1"),
      reply("c", "Other", "msg_2"),
    ];
    const sources = readCitationSources(messages);
    expect([...sources.keys()]).toEqual(["a", "b", "c"]);
    for (const message of messages) {
      expect(sources.get(message.id) ?? null).toEqual(readCitationSource(messages, message));
    }
  });

  test("matches a reply source to every row of its runtime message", () => {
    const source = { kind: "reply" as const, messageId: "msg_1", textIndex: 0 };
    expect(isCitationOfReply(source, reply("b", "Second part", "msg_1"))).toBe(true);
    expect(isCitationOfReply(source, reply("msg_1", "Live row"))).toBe(true);
    expect(isCitationOfReply(source, reply("c", "Other", "msg_2"))).toBe(false);
    const artifact = {
      kind: "artifact" as const,
      taskId: "t1",
      artifactId: "workflow:t1:spec",
      code: "spec",
      name: "Specification",
    };
    expect(isCitationOfReply(artifact, reply("msg_1", "Live row"))).toBe(false);
  });

  test("cites no tool row, so a plan is cited from its artifact", () => {
    const saved = tool("p", { input: { code: "plan", content: "# Plan\n\nStep one." } });
    expect(readCitationSource([saved], saved)).toBeNull();
  });
});

describe("citation selectors", () => {
  const text = "Run the step.\nThen run the step.\nDone.";

  test("marks the selected occurrence of a repeated quote", () => {
    const second = text.lastIndexOf("the step");
    const selector = createCitationSelector(text, second, second + "the step".length);
    expect(selector).toEqual({ quote: "the step", occurrence: 1 });
    expect(resolveCitationSelector(text, selector!)).toEqual({
      start: second,
      end: second + "the step".length,
    });
  });

  test("ignores whitespace that another renderer puts between blocks", () => {
    const start = text.indexOf("step.");
    const selector = createCitationSelector(text, start - 1, text.indexOf("Then") + 4);
    expect(selector).toEqual({ quote: "step.\nThen", occurrence: 0 });
    const other = "Run the step.Then run the step. Done.";
    expect(resolveCitationSelector(other, selector!)).toEqual({
      start: other.indexOf("step."),
      end: other.indexOf("Then") + 4,
    });
  });

  test("rejects a whitespace selection and an occurrence that the text lacks", () => {
    expect(createCitationSelector(text, 13, 14)).toBeNull();
    expect(resolveCitationSelector(text, { quote: "the step", occurrence: 2 })).toBeNull();
    expect(resolveCitationSelector(text, { quote: "missing", occurrence: 0 })).toBeNull();
  });
});

describe("citation chip text", () => {
  test("shows the comment, or the quote on one line without a comment", () => {
    const selector = { quote: " Run the\n  build. ", occurrence: 0 };
    expect(citationChipText({ comment: " Why? ", selector })).toBe("Why?");
    expect(citationChipText({ comment: "  ", selector })).toBe("Run the build.");
  });
});
