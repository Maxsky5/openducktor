import { describe, expect, mock, test } from "bun:test";
import {
  formatMessageContextText,
  formatSessionLink,
  GOAL_SLASH_COMMAND,
} from "@openducktor/contracts";
import {
  type AgentChatComposerDraft,
  createComposerAttachment,
  createEmptyComposerDraft,
  createFileReferenceSegment,
  createTextSegment,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { draftToSerializedText } from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import { promoteTypedGoalCommand } from "@openducktor/frontend-core/sessions/goals/goal-send-rules";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { renderHook } from "@testing-library/react";
import { formatBrowserAnnotationsMessage } from "@/features/browser-annotations/browser-annotation-message";
import { buildAnnotation } from "@/features/browser-annotations/browser-annotation-test-support";
import { buildFileSearchResult } from "./agent-chat-test-fixtures";
import {
  isComposerDraftEmpty,
  mapUserMessageToRecallDraft,
  stepPromptRecall,
} from "./agent-chat-prompt-recall";
import { useAgentChatComposerPromptRecall } from "./use-agent-chat-prompt-recall";

const userMessage = (
  id: string,
  content: string,
  meta?: AgentChatMessage["meta"],
): AgentChatMessage => {
  const message: AgentChatMessage = {
    id,
    role: "user",
    content,
    timestamp: "2026-12-03T10:00:00.000Z",
  };
  if (meta) {
    message.meta = meta;
  }
  return message;
};

const assistantMessage = (id: string, content: string): AgentChatMessage => ({
  id,
  role: "assistant",
  content,
  timestamp: "2026-12-03T10:00:01.000Z",
});

const BROWSER_ANNOTATION_BLOCK = formatBrowserAnnotationsMessage(
  [buildAnnotation({ comment: "Fix spacing" })],
  "/repo",
);

describe("agent-chat-prompt-recall", () => {
  test("treats only zero-length text without chips or attachments as empty", () => {
    expect(isComposerDraftEmpty(createEmptyComposerDraft())).toBe(true);
    expect(isComposerDraftEmpty({ segments: [createTextSegment(" ")], attachments: [] })).toBe(
      false,
    );
    expect(isComposerDraftEmpty({ segments: [createTextSegment("\n")], attachments: [] })).toBe(
      false,
    );
    expect(
      isComposerDraftEmpty({
        segments: [
          createTextSegment(""),
          createFileReferenceSegment(buildFileSearchResult({ path: "src/a.ts", name: "a.ts" })),
          createTextSegment(""),
        ],
        attachments: [],
      }),
    ).toBe(false);
    expect(
      isComposerDraftEmpty({
        segments: [createTextSegment("")],
        attachments: [
          createComposerAttachment({
            name: "screen.png",
            kind: "image",
            path: "/tmp/screen.png",
          }),
        ],
      }),
    ).toBe(false);
  });

  test("maps user text, diff comment blocks, slash text, and ordered reference chips while dropping attachments and browser annotations", () => {
    const file = buildFileSearchResult({ path: "src/app.ts", name: "app.ts" });
    const skill = {
      id: "/skills/review/SKILL.md",
      name: "review",
      path: "/skills/review/SKILL.md",
      description: "Review",
    };
    const subagent = { id: "auditor", name: "auditor", label: "Auditor" };

    const richMessage = userMessage(
      "msg-rich",
      "Inspect @src/app.ts with $review and @auditor\n\n## Git Diff Comments\n- Fix line 12",
      {
        kind: "user",
        state: "read",
        parts: [
          { kind: "text", text: "Inspect " },
          { kind: "file_reference", file },
          { kind: "text", text: " with " },
          { kind: "skill_mention", skill },
          { kind: "text", text: " and " },
          { kind: "subagent_reference", subagent },
          { kind: "text", text: "\n\n## Git Diff Comments\n- Fix line 12" },
          {
            kind: "attachment",
            attachment: {
              id: "att-1",
              path: "/tmp/screenshot.png",
              name: "screenshot.png",
              kind: "image",
              mime: "image/png",
            },
          },
        ],
      },
    );

    const draft = mapUserMessageToRecallDraft(richMessage);
    expect(draft).not.toBeNull();
    expect(draft?.attachments).toEqual([]);
    expect(
      draft?.segments.map((segment) =>
        segment.kind === "text" ? { kind: "text", text: segment.text } : { kind: segment.kind },
      ),
    ).toEqual([
      { kind: "text", text: "Inspect " },
      { kind: "file_reference" },
      { kind: "text", text: " with " },
      { kind: "skill_mention" },
      { kind: "text", text: " and " },
      { kind: "subagent_reference" },
      { kind: "text", text: "\n\n## Git Diff Comments\n- Fix line 12" },
    ]);

    const annotatedDraft = mapUserMessageToRecallDraft(
      userMessage("msg-annotated", `Fix the button\n\n${BROWSER_ANNOTATION_BLOCK}`),
    );
    expect(annotatedDraft?.segments).toEqual([
      expect.objectContaining({ kind: "text", text: "Fix the button" }),
    ]);

    const slashDraft = mapUserMessageToRecallDraft(userMessage("msg-slash", "/compact now"));
    expect(slashDraft?.segments).toEqual([
      expect.objectContaining({ kind: "text", text: "/compact now" }),
    ]);
  });

  test("recalls a delegated prompt literally when history infers a file reference", () => {
    const text = "/goal @app.ts is an example";
    const message = userMessage("prompt", text, {
      kind: "user",
      state: "read",
      parts: [
        { kind: "text", text: "/goal " },
        {
          kind: "file_reference",
          file: buildFileSearchResult({ path: "app.ts", name: "app.ts" }),
          sourceText: { value: "@app.ts", start: 6, end: 13 },
        },
        { kind: "text", text: " is an example" },
      ],
    });
    const { step } = stepPromptRecall({
      direction: "older",
      draft: createEmptyComposerDraft(),
      isCaretOnEdgeLine: () => true,
      position: null,
      messages: [message],
      literalPrompt: true,
    });
    expect(step).toMatchObject({ kind: "show", draft: { segments: [{ kind: "text", text }] } });
  });

  test("restores session mentions as chips and session links of the text as text", () => {
    const mentioned = {
      workspaceId: "ws-1",
      kind: "workspace" as const,
      workspaceSessionId: "c-1",
    };
    const elsewhere = formatSessionLink({
      workspaceId: "ws-2",
      kind: "workspace",
      workspaceSessionId: "c-2",
    });
    const content = formatMessageContextText({
      sender: null,
      body: [
        { kind: "text", text: "Use " },
        { kind: "context", context: { kind: "session", session: mentioned, title: "Plan" } },
        { kind: "text", text: ` and ${elsewhere}` },
      ],
    });
    const draft = mapUserMessageToRecallDraft(userMessage("u1", content));
    expect(
      draft?.segments.map((segment) =>
        segment.kind === "text" ? segment.text : `${segment.kind}`,
      ),
    ).toEqual(["Use ", "session_mention", ` and ${elsewhere}`]);
  });

  test("maps /goal messages to leading /goal text that send promotes back to the goal command", () => {
    const file = buildFileSearchResult({ path: "src/app.ts", name: "app.ts" });

    const withObjective = mapUserMessageToRecallDraft(
      userMessage("msg-goal-1", "/goal Ship the fix"),
    );
    expect(withObjective).not.toBeNull();
    expect(draftToSerializedText(withObjective!)).toBe("/goal Ship the fix");
    const promoted = promoteTypedGoalCommand(withObjective!);
    expect(promoted.segments[0]).toEqual(
      expect.objectContaining({ kind: "slash_command", command: GOAL_SLASH_COMMAND }),
    );
    expect(promoted.segments[1]).toEqual(
      expect.objectContaining({ kind: "text", text: "Ship the fix" }),
    );

    const bareGoal = mapUserMessageToRecallDraft(userMessage("msg-goal-2", "/goal"));
    expect(bareGoal).not.toBeNull();
    expect(draftToSerializedText(bareGoal!)).toBe("/goal");
    expect(promoteTypedGoalCommand(bareGoal!).segments[0]).toEqual(
      expect.objectContaining({ kind: "slash_command", command: GOAL_SLASH_COMMAND }),
    );

    const goalWithChip = mapUserMessageToRecallDraft(
      userMessage("msg-goal-3", "/goal @src/app.ts", {
        kind: "user",
        state: "read",
        parts: [
          {
            kind: "file_reference",
            file,
            sourceText: { value: "@src/app.ts", start: 6, end: 17 },
          },
        ],
      }),
    );
    expect(goalWithChip).not.toBeNull();
    expect(
      goalWithChip?.segments.map((segment) =>
        segment.kind === "text" ? segment.text : segment.kind,
      ),
    ).toEqual(["/goal ", "file_reference", ""]);
    expect(promoteTypedGoalCommand(goalWithChip!).segments[0]).toEqual(
      expect.objectContaining({ kind: "slash_command", command: GOAL_SLASH_COMMAND }),
    );
  });

  test("excludes non-user, automation, agent-sent, attachment-only, browser-annotation-only, and empty messages", () => {
    expect(mapUserMessageToRecallDraft(assistantMessage("a-1", "reply"))).toBeNull();
    expect(
      mapUserMessageToRecallDraft(
        userMessage(
          "agent-1",
          formatMessageContextText({
            sender: { kind: "tools" },
            body: [{ kind: "text", text: "Check the build" }],
          }),
        ),
      ),
    ).toBeNull();
    expect(
      mapUserMessageToRecallDraft(
        userMessage("auto-1", "Run nightly check", {
          kind: "user",
          state: "read",
          origin: { kind: "automation", name: "Nightly" },
        }),
      ),
    ).toBeNull();
    expect(
      mapUserMessageToRecallDraft(
        userMessage("att-only", "", {
          kind: "user",
          state: "read",
          parts: [
            {
              kind: "attachment",
              attachment: {
                id: "att-1",
                path: "/tmp/image.png",
                name: "image.png",
                kind: "image",
              },
            },
          ],
        }),
      ),
    ).toBeNull();
    expect(
      mapUserMessageToRecallDraft(userMessage("ann-only", BROWSER_ANNOTATION_BLOCK)),
    ).toBeNull();
    expect(mapUserMessageToRecallDraft(userMessage("empty", ""))).toBeNull();
    expect(mapUserMessageToRecallDraft(userMessage("whitespace-only", "   \n\t  "))).toBeNull();
    expect(
      mapUserMessageToRecallDraft(
        userMessage("whitespace-with-att", "   ", {
          kind: "user",
          state: "read",
          parts: [
            {
              kind: "attachment",
              attachment: {
                id: "att-ws",
                path: "/tmp/image.png",
                name: "image.png",
                kind: "image",
              },
            },
          ],
        }),
      ),
    ).toBeNull();
  });

  test("steps backward through recallable prompts, stays at oldest, and steps forward to empty", () => {
    const messages: AgentChatMessage[] = [
      userMessage("u-1", "First prompt"),
      assistantMessage("a-1", "Answer 1"),
      userMessage("auto-1", "Automated follow-up", {
        kind: "user",
        state: "read",
        origin: { kind: "automation", name: "Schedule" },
      }),
      userMessage("u-2", "Second prompt"),
      userMessage("att-only", "", {
        kind: "user",
        state: "read",
        parts: [
          {
            kind: "attachment",
            attachment: { id: "a", path: "/tmp/a.png", name: "a.png", kind: "image" },
          },
        ],
      }),
    ];

    const empty = createEmptyComposerDraft();
    const unusedEdgeCheck = mock(() => true);
    expect(
      stepPromptRecall({
        direction: "newer",
        draft: empty,
        isCaretOnEdgeLine: unusedEdgeCheck,
        position: null,
        messages,
      }),
    ).toEqual({ position: null, step: { kind: "ignored" } });

    const normalDraft = { segments: [createTextSegment("line 1\na\nline 3")], attachments: [] };
    expect(
      stepPromptRecall({
        direction: "older",
        draft: normalDraft,
        isCaretOnEdgeLine: unusedEdgeCheck,
        position: null,
        messages,
      }),
    ).toEqual({ position: null, step: { kind: "ignored" } });
    expect(unusedEdgeCheck).not.toHaveBeenCalled();

    const firstUp = stepPromptRecall({
      direction: "older",
      draft: empty,
      isCaretOnEdgeLine: unusedEdgeCheck,
      position: null,
      messages,
    });
    expect(unusedEdgeCheck).not.toHaveBeenCalled();
    expect(firstUp.step.kind).toBe("show");
    expect(firstUp.position?.messageId).toBe("u-2");
    if (firstUp.step.kind !== "show") throw new Error("Expected show");
    expect(draftToSerializedText(firstUp.step.draft)).toBe("Second prompt");

    // Caret off the edge line keeps the active recall position and lets native caret movement run.
    const innerMove = stepPromptRecall({
      direction: "older",
      draft: firstUp.step.draft,
      isCaretOnEdgeLine: () => false,
      position: firstUp.position,
      messages,
    });
    expect(innerMove).toEqual({ position: firstUp.position, step: { kind: "ignored" } });

    const secondUp = stepPromptRecall({
      direction: "older",
      draft: firstUp.step.draft,
      isCaretOnEdgeLine: () => true,
      position: firstUp.position,
      messages,
    });
    expect(secondUp.position?.messageId).toBe("u-1");
    if (secondUp.step.kind !== "show") throw new Error("Expected show");
    expect(draftToSerializedText(secondUp.step.draft)).toBe("First prompt");

    // Up at the oldest prompt stays on that prompt.
    const oldestUp = stepPromptRecall({
      direction: "older",
      draft: secondUp.step.draft,
      isCaretOnEdgeLine: () => true,
      position: secondUp.position,
      messages,
    });
    expect(oldestUp).toEqual({ position: secondUp.position, step: { kind: "stay" } });

    // Down steps forward to u-2 and then clears to an empty composer.
    const firstDown = stepPromptRecall({
      direction: "newer",
      draft: secondUp.step.draft,
      isCaretOnEdgeLine: () => true,
      position: secondUp.position,
      messages,
    });
    expect(firstDown.position?.messageId).toBe("u-2");
    if (firstDown.step.kind !== "show") throw new Error("Expected show");
    expect(draftToSerializedText(firstDown.step.draft)).toBe("Second prompt");

    const secondDown = stepPromptRecall({
      direction: "newer",
      draft: firstDown.step.draft,
      isCaretOnEdgeLine: () => true,
      position: firstDown.position,
      messages,
    });
    expect(secondDown.position).toBeNull();
    expect(secondDown.step.kind).toBe("show");
    if (secondDown.step.kind !== "show") throw new Error("Expected show");
    expect(isComposerDraftEmpty(secondDown.step.draft)).toBe(true);
  });

  test("tracks position by message id when messages append, prepend, or disappear", () => {
    const initialMessages = [userMessage("u-1", "One"), userMessage("u-2", "Two")];
    const recalled = stepPromptRecall({
      direction: "older",
      draft: createEmptyComposerDraft(),
      isCaretOnEdgeLine: () => true,
      position: null,
      messages: initialMessages,
    });
    if (recalled.step.kind !== "show" || !recalled.position) throw new Error("Expected recall");

    // A new message arrives while recalling u-2; Down moves to the new message u-3.
    const withNewer = [...initialMessages, userMessage("u-3", "Three")];
    const stepToNewer = stepPromptRecall({
      direction: "newer",
      draft: recalled.step.draft,
      isCaretOnEdgeLine: () => true,
      position: recalled.position,
      messages: withNewer,
    });
    expect(stepToNewer.position?.messageId).toBe("u-3");

    // Earlier handoff messages prepend; stepping Up from u-2 visits u-1 then h-0.
    const withHandoff = [userMessage("h-0", "Earlier handoff"), ...initialMessages];
    const stepToU1 = stepPromptRecall({
      direction: "older",
      draft: recalled.step.draft,
      isCaretOnEdgeLine: () => true,
      position: recalled.position,
      messages: withHandoff,
    });
    expect(stepToU1.position?.messageId).toBe("u-1");
    if (stepToU1.step.kind !== "show") throw new Error("Expected show");

    const stepToHandoff = stepPromptRecall({
      direction: "older",
      draft: stepToU1.step.draft,
      isCaretOnEdgeLine: () => true,
      position: stepToU1.position,
      messages: withHandoff,
    });
    expect(stepToHandoff.position?.messageId).toBe("h-0");

    // If the shown message disappears, recall ends and ignores the key.
    const missingShown = stepPromptRecall({
      direction: "older",
      draft: recalled.step.draft,
      isCaretOnEdgeLine: () => true,
      position: recalled.position,
      messages: [userMessage("u-1", "One")],
    });
    expect(missingShown).toEqual({ position: null, step: { kind: "ignored" } });
  });
});

describe("useAgentChatComposerPromptRecall", () => {
  test("returns undefined without a conversation reader and keeps one identity while it stays stable", () => {
    const readConversationMessages = (): readonly AgentChatMessage[] => [userMessage("u-1", "One")];
    type PromptRecallHookProps = {
      sessionKey: string | null;
      draft: AgentChatComposerDraft;
      reader: (() => readonly AgentChatMessage[]) | undefined;
    };
    const rendered = renderHook<
      ReturnType<typeof useAgentChatComposerPromptRecall>,
      PromptRecallHookProps
    >(
      ({ sessionKey, draft, reader }) =>
        useAgentChatComposerPromptRecall({ sessionKey, draft, readConversationMessages: reader }),
      {
        initialProps: {
          sessionKey: "session-1",
          draft: createEmptyComposerDraft(),
          reader: undefined,
        },
      },
    );
    expect(rendered.result.current).toBeUndefined();

    rendered.rerender({
      sessionKey: "session-1",
      draft: createEmptyComposerDraft(),
      reader: readConversationMessages,
    });
    const firstHandle = rendered.result.current;
    expect(firstHandle).toBeDefined();

    rendered.rerender({
      sessionKey: "session-2",
      draft: { segments: [createTextSegment("edited")], attachments: [] },
      reader: readConversationMessages,
    });
    expect(rendered.result.current).toBe(firstHandle);
    rendered.unmount();
  });

  test("ends recall permanently when another draft renders or the session changes", () => {
    const messages = [userMessage("u-1", "First"), userMessage("u-2", "Second")];
    const readConversationMessages = (): readonly AgentChatMessage[] => messages;
    const emptyDraft = createEmptyComposerDraft();

    const rendered = renderHook(
      ({ sessionKey, draft }: { sessionKey: string | null; draft: AgentChatComposerDraft }) =>
        useAgentChatComposerPromptRecall({ sessionKey, draft, readConversationMessages }),
      { initialProps: { sessionKey: "session-1", draft: emptyDraft } },
    );

    const recalled = rendered.result.current?.step({
      direction: "older",
      draft: emptyDraft,
      isCaretOnEdgeLine: () => true,
    });
    if (recalled?.kind !== "show") throw new Error("Expected recalled prompt");
    const recalledDraft = recalled.draft;

    // Commit recalled draft, then simulate a send clearing to empty and a failed send restoring
    // the exact same draft object.
    rendered.rerender({ sessionKey: "session-1", draft: recalledDraft });
    rendered.rerender({ sessionKey: "session-1", draft: createEmptyComposerDraft() });
    rendered.rerender({ sessionKey: "session-1", draft: recalledDraft });

    expect(
      rendered.result.current?.step({
        direction: "older",
        draft: recalledDraft,
        isCaretOnEdgeLine: () => true,
      }),
    ).toEqual({ kind: "ignored" });
    expect(
      rendered.result.current?.step({
        direction: "newer",
        draft: recalledDraft,
        isCaretOnEdgeLine: () => true,
      }),
    ).toEqual({ kind: "ignored" });

    // Switching sessions clears recall even if the exact same draft reference renders.
    const recalledAgain = rendered.result.current?.step({
      direction: "older",
      draft: emptyDraft,
      isCaretOnEdgeLine: () => true,
    });
    if (recalledAgain?.kind !== "show") throw new Error("Expected second recalled prompt");
    rendered.rerender({ sessionKey: "session-1", draft: recalledAgain.draft });
    rendered.rerender({ sessionKey: "session-2", draft: recalledAgain.draft });

    expect(
      rendered.result.current?.step({
        direction: "newer",
        draft: recalledAgain.draft,
        isCaretOnEdgeLine: () => true,
      }),
    ).toEqual({ kind: "ignored" });

    rendered.unmount();
  });
});
