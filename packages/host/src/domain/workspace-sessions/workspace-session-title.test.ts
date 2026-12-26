import { expect, test } from "bun:test";
import {
  type AcceptedAgentUserMessage,
  appendWorkflowEditorContext,
  formatBrowserAnnotationsBlock,
  formatMessageContextParts,
  formatReviewCommentsBlock,
  formatModelMention,
  formatMessageContextText,
} from "@openducktor/contracts";
import {
  acceptedMessageInput,
  buildWorkspaceSessionTitle,
  planRuntimeTitleRename,
  runtimeTitle,
  runtimeTitleWithManualTitle,
  visibleMessageText,
} from "./workspace-session-title";

const titleOf = (accepted: AcceptedAgentUserMessage) =>
  buildWorkspaceSessionTitle(acceptedMessageInput(accepted));

const message = (parts: AcceptedAgentUserMessage["parts"]): AcceptedAgentUserMessage => ({
  type: "user_message",
  externalSessionId: "session",
  timestamp: "2026-09-07T00:00:00Z",
  messageId: "message",
  message: "not used as a title",
  parts,
  state: "read",
});

test("uses visible text, reference labels, and attachment names without hidden instructions", () => {
  expect(
    titleOf(
      message([
        { kind: "text", text: "  Review\n " },
        { kind: "text", text: "Hidden prompt", synthetic: true },
        {
          kind: "file_reference",
          file: { id: "file", path: "/private/full/path/main.ts", name: "main.ts", kind: "code" },
        },
        {
          kind: "attachment",
          attachment: {
            id: "image",
            path: "/private/picture.png",
            name: "picture.png",
            kind: "image",
          },
        },
      ]),
    ),
  ).toBe("Review main.ts picture.png");
});

test("names a chat and its branch without the hidden open workflow context", () => {
  const context = {
    workflowId: "bug-fix",
    name: "Bug fix",
    source: "custom" as const,
    hasDraft: true,
    version: null,
  };
  const parts = [
    { kind: "text" as const, text: appendWorkflowEditorContext("Add a state", context) },
  ];
  expect(titleOf(message(parts))).toBe("Add a state");
  expect(visibleMessageText(parts)).toBe("Add a state");
  // A block that is not a valid context stays visible text.
  const invalid = "Explain <openducktor_workflow_context>{}</openducktor_workflow_context>";
  expect(visibleMessageText([{ kind: "text", text: invalid }])).toBe(invalid);
});

test("uses readable model names before it cuts the first message into a title", () => {
  const target = formatModelMention({
    runtimeKind: "codex",
    runtimeProfileId: "codex",
    providerId: "codex",
    modelId: "gpt-6-luna",
  });
  const second = formatModelMention({
    runtimeKind: "opencode",
    runtimeProfileId: "opencode",
    providerId: "openai",
    modelId: "gpt-6-luna",
  });
  const text = `Please ask ${target} and ${second} for a poem`;
  expect(titleOf(message([{ kind: "text", text }]))).toBe(
    "Please ask @gpt-6-luna:codex and @gpt-6-luna:opencode for a poem",
  );
});

test("limits titles at a word boundary with a complete ellipsis", () => {
  const title = titleOf(
    message([
      {
        kind: "text",
        text: "Investigate all Workspace Session creation failures in the host and preserve the full session title in the header during runtime startup and shutdown.",
      },
    ]),
  );
  expect(title).toBe(
    "Investigate all Workspace Session creation failures in the host and preserve the full session title in the header…",
  );
  expect(title!.length).toBeLessThanOrEqual(120);
});

test("retains exact-limit titles and safely cuts long single words and emoji", () => {
  const exact = titleOf(message([{ kind: "text", text: "a".repeat(120) }]));
  expect(exact).toBe("a".repeat(120));
  expect(exact!.length).toBe(120);
  const singleWord = titleOf(message([{ kind: "text", text: "a".repeat(121) }]));
  expect(singleWord).toBe(`${"a".repeat(119)}…`);
  expect(singleWord!.length).toBe(120);
  const emoji = titleOf(message([{ kind: "text", text: "😀".repeat(65) }]));
  expect(emoji).toBe(`${"😀".repeat(59)}…`);
  expect(emoji!.length).toBeLessThanOrEqual(120);
});

test("does not invent a title for empty visible content", () => {
  expect(titleOf(message([{ kind: "text", text: "hidden", synthetic: true }]))).toBeNull();
});

test("prefers the manual title, falls back to the generated title, and stays undefined without a title", () => {
  expect(runtimeTitleWithManualTitle({ generatedTitle: "Generated" }, "Manual")).toBe("Manual");
  expect(runtimeTitleWithManualTitle({ generatedTitle: "Generated" }, null)).toBe("Generated");
  expect(runtimeTitleWithManualTitle({ generatedTitle: "Generated" }, "  ")).toBe("Generated");
  expect(runtimeTitle({ generatedTitle: null, manualTitle: null })).toBeNull();
  expect(runtimeTitle({ generatedTitle: "Generated", manualTitle: "Stored" })).toBe("Stored");
  expect(runtimeTitle({ generatedTitle: "Generated", manualTitle: null })).toBe("Generated");
});

test("plans a runtime rename only for a changed title on a bound session", () => {
  expect(
    planRuntimeTitleRename(
      { externalSessionId: "native", generatedTitle: null, manualTitle: null },
      "Manual",
    ),
  ).toEqual({ externalSessionId: "native", title: "Manual" });
  expect(
    planRuntimeTitleRename(
      { externalSessionId: "native", generatedTitle: null, manualTitle: "Manual" },
      "Manual",
    ),
  ).toBeNull();
  expect(
    planRuntimeTitleRename(
      { externalSessionId: null, generatedTitle: null, manualTitle: null },
      "Manual",
    ),
  ).toBeNull();
  expect(
    planRuntimeTitleRename(
      { externalSessionId: "native", generatedTitle: null, manualTitle: "Manual" },
      null,
    ),
  ).toBeNull();
});

test("names a /goal message by its objective", () => {
  expect(titleOf(message([{ kind: "text", text: "/goal Ship the feature" }]))).toBe(
    "Ship the feature",
  );
});

test("names a pull request reference by its number without its URL", () => {
  expect(
    titleOf(
      message([
        {
          kind: "text",
          text: "Review [PR #42: Fix \\[login\\]](https://github.com/acme/app/pull/42) and [PR #7: Docs](https://github.com/acme/app/pull/7) now",
        },
      ]),
    ),
  ).toBe("Review #42 and #7 now");
});

test("names a chat by the chip labels of its Message Context", () => {
  const text = formatMessageContextText({
    sender: null,
    body: [
      { kind: "text", text: "Use the decision of " },
      {
        kind: "context",
        context: {
          kind: "session",
          title: "Login fix · Builder",
          session: {
            workspaceId: "ws",
            kind: "task",
            taskId: "odt-1",
            role: "build",
            externalSessionId: "ses",
          },
        },
      },
    ],
  });
  expect(titleOf(message([{ kind: "text", text }]))).toBe(
    "Use the decision of Login fix · Builder",
  );
});

test("names a chat by a chip whose envelope ends a later text part", () => {
  const file = {
    kind: "file_reference" as const,
    file: { id: "f1", path: "docs/notes.md", name: "notes.md", kind: "default" as const },
  };
  const parts = formatMessageContextParts({
    sender: null,
    body: [
      {
        kind: "context",
        context: {
          kind: "session",
          title: "Login decision",
          session: { workspaceId: "ws", kind: "workspace", workspaceSessionId: "chat-1" },
        },
      },
      { kind: "text", text: " " },
      { kind: "opaque", value: file },
    ],
  }).map((part) =>
    part.kind === "text" ? { kind: "text" as const, text: part.text } : part.value,
  );
  expect(titleOf(message(parts))).toBe("Login decision notes.md");
});

test("names a chat by the user text, or by the comments of a message without text", () => {
  const comments = formatReviewCommentsBlock([
    {
      filePath: "README.md",
      diffScope: "uncommitted",
      side: "new",
      startLine: 2,
      endLine: 2,
      text: "Keep this line",
      codeContext: [{ lineNumber: 2, text: "line", isSelected: true }],
      language: "md",
      workingDirectory: "/repo",
    },
  ]);
  const annotations = formatBrowserAnnotationsBlock([
    '1. "Make it \\"blue\\""\n   page: http://localhost/\n   element: button "Save"',
  ]);
  const title = (text: string) => visibleMessageText([{ kind: "text", text }]);

  expect(title(`Fix the readme\n\n${comments}\n\n${annotations}`)).toBe("Fix the readme");
  expect(title(`${comments}\n\n${annotations}`)).toBe('Keep this line Make it "blue"');
  expect(title("Explain the ## Git Diff Comments heading")).toBe(
    "Explain the ## Git Diff Comments heading",
  );
});
