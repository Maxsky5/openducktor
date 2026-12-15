import { describe, expect, test } from "bun:test";
import { buildMessage } from "../../test-support/agent-chat-transcript-fixtures";
import { formatCitationsBlock } from "../../citations/chat-citation-block";
import { formatReviewCommentsBlock } from "../../drafts/review-comment-message";
import type { AgentUserMessageDisplayPart } from "@openducktor/core";
import {
  formatMessageContextText,
  formatSessionLink,
  SUBAGENT_RESULTS_HEADER,
  SUBAGENT_QUESTION_HEADER,
} from "@openducktor/contracts";
import {
  buildQueuedMessageContent,
  buildUserMessageContent,
  isUserMessageReferencePart,
  queuedMessagePreview,
  readUserMessageSummary,
  userMessageBlocks,
} from "./agent-chat-user-message-content";

const file = {
  kind: "file_reference" as const,
  file: { id: "f1", path: "src/app.ts", name: "app.ts", kind: "code" as const },
};
const skill = {
  kind: "skill_mention" as const,
  skill: { id: "s1", name: "review", path: "/skills/review" },
};

const nodesOf = (content: string, parts: AgentUserMessageDisplayPart[]) =>
  buildUserMessageContent(
    buildMessage("user", content, { meta: { kind: "user", state: "read", parts } }),
  ).nodes;

describe("user message content nodes", () => {
  test("keeps text and references in part order when the text has no markers", () => {
    const nodes = nodesOf("", [
      { kind: "text", text: "Read " },
      file,
      { kind: "text", text: " now" },
    ]);
    expect(nodes?.map((node) => node.kind)).toEqual(["text", "reference", "text"]);
    expect(nodes?.map((node) => node.key)).toEqual([
      "text-1",
      "reference-file_reference-1",
      "text-2",
    ]);
  });

  test("places references at their source text range", () => {
    const text = "Use $review on @app.ts";
    const nodes = nodesOf(text, [
      { kind: "text", text },
      { ...skill, sourceText: { value: "$review", start: 4, end: 11 } },
    ]);
    expect(nodes).toEqual([
      { kind: "text", key: "text-0", text: "Use " },
      {
        kind: "reference",
        key: "reference-4",
        part: expect.objectContaining({ kind: "skill_mention" }),
      },
      { kind: "text", key: "text-11", text: " on @app.ts" },
    ]);
  });

  test("gives inline and trailing reference chips different keys", () => {
    const secondFile = { ...file, file: { ...file.file, id: "f2", name: "main.ts" } };
    const nodes = nodesOf("ab $review", [
      { kind: "text", text: "ab $review" },
      skill,
      file,
      secondFile,
    ]);
    const keys = nodes?.map((node) => node.key) ?? [];
    expect(keys).toEqual(["text-0", "reference-3", "trailing-reference-0", "trailing-reference-1"]);
  });

  test("returns null for a message without text or references", () => {
    expect(nodesOf("", [])).toBeNull();
  });
});

describe("buildUserMessageContent", () => {
  test("splits attachments and reads the unread state of a queued message", () => {
    const content = buildUserMessageContent(
      buildMessage("user", "See image", {
        meta: {
          kind: "user",
          state: "queued",
          parts: [
            { kind: "text", text: "See image" },
            {
              kind: "attachment",
              attachment: { id: "a1", path: "/tmp/a.png", name: "a.png", kind: "image" },
            },
          ],
        },
      }),
    );
    expect(content.isUnread).toBe(true);
    expect(content.attachments.map((part) => part.attachment.name)).toEqual(["a.png"]);
    expect(content.nodes).toEqual([{ kind: "text", key: "text", text: "See image" }]);
  });

  test("shows a pending message as unread", () => {
    const content = buildUserMessageContent(
      buildMessage("user", "Hello", {
        meta: { kind: "user", state: "pending", parts: [{ kind: "text", text: "Hello" }] },
      }),
    );
    expect(content.isUnread).toBe(true);
  });

  test("names the automation that sent a prompt", () => {
    const content = buildUserMessageContent(
      buildMessage("user", "Check the build", {
        meta: {
          kind: "user",
          state: "read",
          origin: { kind: "automation", name: "Nightly check" },
        },
      }),
    );
    expect(content.origin).toEqual({ kind: "automation", name: "Nightly check" });
    expect(buildUserMessageContent(buildMessage("user", "Hello")).origin).toBeNull();
  });

  test("tells reference parts from other parts", () => {
    expect(isUserMessageReferencePart(file)).toBe(true);
    expect(isUserMessageReferencePart({ kind: "text", text: "x" })).toBe(false);
  });
});

describe("user message summary", () => {
  const summaryOf = (content: string, parts: AgentUserMessageDisplayPart[]) =>
    readUserMessageSummary(
      buildMessage("user", content, { meta: { kind: "user", state: "read", parts } }),
    );

  test("reads the first line with text and shortens a long line", () => {
    expect(summaryOf("\n  Fix the build  \nthen test", [])).toBe("Fix the build");
    expect(summaryOf("x".repeat(130), [])).toBe(`${"x".repeat(120)}…`);
  });

  test("names the attachments of a message without text", () => {
    const attachment = {
      kind: "attachment" as const,
      attachment: { id: "a1", path: "/tmp/shot.png", name: "shot.png", kind: "image" as const },
    };
    expect(summaryOf("", [attachment])).toBe("Attachments: shot.png");
    expect(summaryOf("", [])).toBe("");
  });
});

describe("goal command node", () => {
  test("shows a leading /goal as a goal node before the objective", () => {
    expect(nodesOf("/goal tell me some poems", [])).toEqual([
      { kind: "goal_command", key: "goal-command" },
      { kind: "text", key: "text", text: "tell me some poems" },
    ]);
    expect(nodesOf("/goal", [])).toEqual([{ kind: "goal_command", key: "goal-command" }]);
  });

  test("keeps the original /goal text in a delegated conversation", () => {
    const message = buildMessage("user", "/goal  review the change");
    expect(buildUserMessageContent(message, null, true).nodes).toMatchObject([
      { kind: "text", text: "/goal  review the change" },
    ]);
  });

  test("keeps other text that only starts like /goal", () => {
    expect(nodesOf("/goals are fun", [])?.map((node) => node.kind)).toEqual(["text"]);
    expect(nodesOf("Set a /goal", [])?.map((node) => node.kind)).toEqual(["text"]);
  });
});

describe("pull request references in user messages", () => {
  const LINK = "[PR #42: Bump @types/node](https://github.com/acme/app/pull/42)";
  const pullRequest = {
    number: 42,
    title: "Bump @types/node",
    url: "https://github.com/acme/app/pull/42",
  };

  test("shows reference text as a pull request chip with stable keys", () => {
    const text = `See ${LINK} now`;
    const nodes = nodesOf(text, [{ kind: "text", text }]);
    expect(nodes).toEqual([
      { kind: "text", key: "text-0", text: "See " },
      { kind: "pull_request", key: "text-pull-request-4", pullRequest },
      { kind: "text", key: `text-${4 + LINK.length}`, text: " now" },
    ]);
    expect(nodesOf(text, [{ kind: "text", text }])).toEqual(nodes);
  });

  test("names the pull request by its chip text in the message summary", () => {
    const text = `Review ${LINK} now`;
    const message = buildMessage("user", text, {
      meta: { kind: "user", state: "read", parts: [{ kind: "text", text }] },
    });
    expect(readUserMessageSummary(message)).toBe("Review #42 now");
  });

  test("drops a file reference that history found inside the pull request title", () => {
    const text = `See ${LINK}`;
    const start = text.indexOf("@types/node");
    const nodes = nodesOf(text, [
      { kind: "text", text },
      {
        ...file,
        file: { ...file.file, path: "types/node", name: "node" },
        sourceText: { value: "@types/node", start, end: start + "@types/node".length },
      },
    ]);
    expect(nodes?.map((node) => node.kind)).toEqual(["text", "pull_request"]);
  });
});

describe("user message citations", () => {
  const citation = {
    source: { kind: "reply" as const, messageId: "msg-1", textIndex: 0 },
    selector: { quote: "Use @src/app.ts here.", occurrence: 0 },
    markdown: "Use @src/app.ts here.",
    comment: "Why this file?",
  };
  const block = formatCitationsBlock([citation]);
  const userMessage = (content: string, parts: AgentUserMessageDisplayPart[] = []) =>
    buildMessage("user", content, { meta: { kind: "user", state: "read", parts } });

  test("splits the block off the text and keeps text after it", () => {
    const content = buildUserMessageContent(userMessage(`Look.\n\n${block}\nAfter.`));
    expect(content.citations).toEqual([citation]);
    expect(content.nodes).toEqual([{ kind: "text", key: "text", text: "Look.\nAfter." }]);
  });

  test("drops references that the runtime read inside the quote", () => {
    const text = `Check it.\n\n${block}`;
    const start = text.indexOf("@src/app.ts");
    const content = buildUserMessageContent(
      userMessage(text, [
        { kind: "text", text },
        { ...file, sourceText: { value: "@src/app.ts", start, end: start + 11 } },
      ]),
    );
    expect(content.nodes).toEqual([{ kind: "text", key: "text", text: "Check it." }]);
    expect(content.citations).toHaveLength(1);
  });

  test("splits the review comments and the citations off the text", () => {
    const comments = formatReviewCommentsBlock([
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
    const content = buildUserMessageContent(userMessage(`Look.\n\n${comments}\n\n${block}`));
    expect(content.nodes).toEqual([{ kind: "text", key: "text", text: "Look." }]);
    expect(content.reviewComments.map((comment) => comment.comment)).toEqual(["Rename a."]);
    expect(content.citations).toEqual([citation]);
  });

  test("reads a terminal chip and review comments that end before the context envelope", () => {
    const comments = formatReviewCommentsBlock([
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
    const excerpt = { terminalName: "Build", firstRow: 1, lastRow: 1, text: "error" };
    const text = formatMessageContextText({
      sender: null,
      body: [
        { kind: "text", text: "Fix " },
        { kind: "context", context: { kind: "terminal", excerpt } },
        { kind: "text", text: `.\n\n${comments}` },
      ],
    });
    const content = buildUserMessageContent(userMessage(text));
    expect(content.reviewComments.map((comment) => comment.comment)).toEqual(["Rename a."]);
    expect(content.nodes?.map((node) => node.kind)).toEqual(["text", "terminal_excerpt", "text"]);
  });

  test("summarizes a message with only citations by its first quote", () => {
    const message = userMessage(block, [{ kind: "text", text: block }]);
    expect(buildUserMessageContent(message).nodes).toBeNull();
    expect(readUserMessageSummary(message)).toBe("Quote: Use @src/app.ts here.");
  });
});

describe("message context content", () => {
  const session = {
    workspaceId: "ws-1",
    kind: "workspace" as const,
    workspaceSessionId: "c-1",
  };
  const sent = formatMessageContextText({
    sender: {
      kind: "session",
      displayName: "Plan",
      sessionId: "chat:c-2",
      link: formatSessionLink({ ...session, workspaceSessionId: "c-2" }),
    },
    body: [
      { kind: "text", text: "Read " },
      { kind: "context", context: { kind: "session", session, title: "Login" } },
      { kind: "text", text: " then " },
    ],
  });

  test("shows attributed subagent replies and question notices without machine instructions", () => {
    const row = {
      subagentId: "one",
      runId: "first",
      title: "Review",
      session: formatSessionLink(session),
    };
    const tools = (text: string) =>
      buildMessage(
        "user",
        formatMessageContextText({
          sender: { kind: "tools" },
          body: [{ kind: "text", text }],
        }),
      );
    const question = tools(
      SUBAGENT_QUESTION_HEADER + "\n" + JSON.stringify({ ...row, requestId: "choose" }),
    );
    expect(readUserMessageSummary(question)).toBe("Review asked a question.");
    const results = tools(
      [
        SUBAGENT_RESULTS_HEADER,
        JSON.stringify({ ...row, outcome: "succeeded", answer: "OK" }),
        JSON.stringify({
          ...row,
          runId: "second",
          outcome: "failed",
          problem: { reason: "Offline.", correction: "Reconnect." },
        }),
      ].join("\n"),
    );
    const content = buildUserMessageContent(results);
    expect(content).toMatchObject({
      origin: { kind: "tools" },
      nodes: [
        { kind: "session", title: "Review", session },
        { kind: "text", text: " finished." },
        { kind: "text", text: "\nOK", subagentReply: true },
        { kind: "text", text: "\n\n" },
        { kind: "session", session },
        { kind: "text", text: " failed.\nOffline.\nReconnect." },
      ],
    });
    expect(userMessageBlocks(content.nodes ?? []).map(({ inline }) => inline[0]?.kind)).toEqual([
      "session",
      "session",
    ]);
    const incomplete = SUBAGENT_RESULTS_HEADER + "\n{";
    expect(buildUserMessageContent(tools(incomplete)).nodes).toMatchObject([
      { kind: "text", text: incomplete },
    ]);
    expect(
      readUserMessageSummary(
        buildMessage(
          "user",
          SUBAGENT_QUESTION_HEADER + "\n" + JSON.stringify({ ...row, requestId: "choose" }),
        ),
      ),
    ).toStartWith("A subagent has a question.");
  });

  test("links to the full reply below a cut preview, even before a sibling result", () => {
    const review = {
      subagentId: "one",
      runId: "first",
      title: "Review",
      session: formatSessionLink(session),
      outcome: "succeeded",
      answer: "First row",
      more: { messageId: "reply", textOffset: 9 },
    };
    const sibling = { subagentId: "two", runId: "second", title: "Notes", outcome: "cancelled" };
    const message = formatMessageContextText({
      sender: { kind: "tools" },
      body: [
        {
          kind: "text",
          text: [SUBAGENT_RESULTS_HEADER, JSON.stringify(review), JSON.stringify(sibling)].join(
            "\n",
          ),
        },
      ],
    });
    const { nodes } = buildUserMessageContent(buildMessage("user", message));
    const blocks = userMessageBlocks(nodes ?? []);
    expect(blocks[0]?.reply).toContain("First row");
    expect(blocks[1]?.inline).toMatchObject([
      { kind: "text", text: "\nFull reply in " },
      { kind: "session", title: "Review", session },
      { kind: "text", text: "\n\n" },
      { kind: "text", text: "Notes" },
      { kind: "text", text: " was cancelled." },
    ]);
  });

  test("shows inline chips and the sender of an agent message", () => {
    const content = buildUserMessageContent(
      buildMessage("user", sent, {
        meta: { kind: "user", state: "read", parts: [{ kind: "text", text: sent }] },
      }),
    );
    expect(content.nodes?.map((node) => node.kind)).toEqual(["text", "session", "text"]);
    expect(content.nodes?.[1]).toMatchObject({ kind: "session", session, title: "Login" });
    expect(content.origin).toEqual({
      kind: "session",
      session: { ...session, workspaceSessionId: "c-2" },
      sessionId: "chat:c-2",
      displayName: "Plan",
    });
  });

  test("resolves markers of a text part whose envelope ends another part", () => {
    const text = formatMessageContextText({
      sender: null,
      body: [
        { kind: "context", context: { kind: "session", session, title: "Login" } },
        { kind: "text", text: " and " },
      ],
    });
    const markerEnd = text.indexOf("]") + 1;
    const nodes = nodesOf(text, [
      { kind: "text", text: text.slice(0, markerEnd) },
      file,
      { kind: "text", text: text.slice(markerEnd) },
    ]);
    expect(nodes?.map((node) => node.kind)).toEqual(["session", "reference", "text"]);
  });

  test("shows a session link in plain text as a session chip", () => {
    const link = formatSessionLink(session);
    const nodes = nodesOf(`See [the plan](${link}).`, []);
    expect(nodes?.map((node) => node.kind)).toEqual(["text", "session", "text"]);
    expect(nodes?.[1]).toMatchObject({ session, title: "the plan" });
  });

  test("reads queued message parts in the same way", () => {
    const content = buildQueuedMessageContent([
      { kind: "text", text: sent },
      { kind: "file_reference", file: file.file },
    ]);
    expect(content.items.map((item) => item.kind)).toEqual(["text", "session", "text", "part"]);
    expect(content.origin?.kind).toBe("session");
    expect(content).toMatchObject({ fromAgent: true, hasBody: true });
  });

  test("previews a queued message on one line, after its sender, without the envelope", () => {
    const preview = queuedMessagePreview(buildQueuedMessageContent([{ kind: "text", text: sent }]));
    expect(preview).toBe("From Plan: Read Login then");
  });

  test("puts the space between a command and its argument into the queued items", () => {
    const content = buildQueuedMessageContent([
      {
        kind: "slash_command",
        command: { id: "review", trigger: "review", title: "review", hints: [] },
      },
      { kind: "text", text: "main" },
    ]);
    expect(content.items.map((item) => (item.kind === "text" ? item.text : item.kind))).toEqual([
      "part",
      " ",
      "main",
    ]);
  });

  test("summarizes the visible text with chip labels", () => {
    expect(
      readUserMessageSummary(
        buildMessage("user", sent, { meta: { kind: "user", state: "read", parts: [] } }),
      ),
    ).toBe("Read Login then");
  });
});
