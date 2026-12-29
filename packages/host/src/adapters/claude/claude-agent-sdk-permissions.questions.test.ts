import { describe, expect, test } from "bun:test";
import {
  createClaudePermissionHarness,
  createQuestionPayload,
} from "./claude-agent-sdk-permissions.test-support";

describe("Claude permission questions", () => {
  test("maps Claude AskUserQuestion tool calls to pending questions and forwards answers", async () => {
    const { canUseTool, events, session } = createClaudePermissionHarness();

    const input = createQuestionPayload();
    const resultPromise = canUseTool("AskUserQuestion", input, {
      signal: new AbortController().signal,
      toolUseID: "tool-use-1",
      requestId: "sdk-request-1",
    });

    expect(events).toEqual([
      expect.objectContaining({ type: "question_required", requestId: "request-1" }),
    ]);
    expect(session.pendingQuestions.has("request-1")).toBe(true);

    session.pendingQuestions.get("request-1")?.resolve([["Require email"]]);

    await expect(resultPromise).resolves.toEqual({
      behavior: "allow",
      updatedInput: {
        ...input,
        answers: {
          "How should X sign-in handle missing email?": "Require email",
        },
      },
    });
  });

  test("does not classify a namespaced external tool as Claude AskUserQuestion", async () => {
    const { canUseTool, events, session } = createClaudePermissionHarness();

    const input = {
      questions: [
        {
          question: "Proceed?",
          header: "Decision",
          options: [
            {
              label: "Yes",
              description: "Proceed with the implementation.",
            },
            {
              label: "No",
              description: "Stop the implementation.",
            },
          ],
          multiSelect: false,
        },
      ],
    };
    const resultPromise = canUseTool("mcp__openducktor_ui__AskUserQuestion", input, {
      signal: new AbortController().signal,
      toolUseID: "tool-use-1",
      requestId: "sdk-request-1",
    });

    expect(events).toEqual([
      expect.objectContaining({
        type: "approval_required",
        requestId: "request-1",
        mutation: "unknown",
        tool: {
          name: "mcp__openducktor_ui__AskUserQuestion",
          input,
        },
      }),
    ]);
    expect(session.pendingQuestions.size).toBe(0);
    expect(session.pendingApprovals.has("request-1")).toBe(true);

    session.pendingApprovals.get("request-1")?.resolve({ behavior: "allow" });

    await expect(resultPromise).resolves.toEqual({
      behavior: "allow",
      updatedInput: input,
    });
  });

  test("denies Claude AskUserQuestion tool calls when the request is aborted", async () => {
    const { canUseTool, events, session } = createClaudePermissionHarness();
    const abortController = new AbortController();

    const resultPromise = canUseTool(
      "AskUserQuestion",
      {
        questions: [
          {
            question: "Proceed?",
            header: "Decision",
            options: [
              {
                label: "Yes",
                description: "Proceed with the implementation.",
              },
              {
                label: "No",
                description: "Stop the implementation.",
              },
            ],
            multiSelect: false,
          },
        ],
      },
      {
        signal: abortController.signal,
        toolUseID: "tool-use-1",
        requestId: "sdk-request-1",
      },
    );

    expect(session.pendingQuestions.has("request-1")).toBe(true);
    abortController.abort();

    await expect(resultPromise).resolves.toEqual({
      behavior: "deny",
      message: "Claude question request was aborted.",
      interrupt: true,
    });
    expect(session.pendingQuestions.has("request-1")).toBe(false);
    expect(events).toEqual([
      expect.objectContaining({
        type: "question_required",
        requestId: "request-1",
      }),
      expect.objectContaining({
        type: "question_resolved",
        requestId: "request-1",
      }),
    ]);
  });

  test("does not emit stale question events when the Claude question signal is already aborted", async () => {
    const { canUseTool, events, session } = createClaudePermissionHarness();
    const abortController = new AbortController();
    abortController.abort();

    const result = await canUseTool(
      "AskUserQuestion",
      {
        questions: [
          {
            question: "Proceed?",
            header: "Decision",
            options: [
              {
                label: "Yes",
                description: "Proceed with the implementation.",
              },
              {
                label: "No",
                description: "Stop the implementation.",
              },
            ],
            multiSelect: false,
          },
        ],
      },
      {
        signal: abortController.signal,
        toolUseID: "tool-use-1",
        requestId: "sdk-request-1",
      },
    );

    expect(result).toEqual({
      behavior: "deny",
      message: "Claude question request was aborted.",
      interrupt: true,
    });
    expect(session.pendingQuestions.size).toBe(0);
    expect(events).toEqual([]);
  });

  test("denies classified mutating tools in read-only roles", async () => {
    const { canUseTool, events, session } = createClaudePermissionHarness();

    const result = await canUseTool(
      "TodoWrite",
      { todos: [] },
      {
        signal: new AbortController().signal,
        toolUseID: "tool-use-1",
        requestId: "sdk-request-1",
      },
    );

    expect(result).toEqual({
      behavior: "deny",
      decisionClassification: "user_reject",
      message: "Tool TodoWrite is disabled for read-only OpenDucktor workflow roles.",
    });
    expect(events).toEqual([]);
    expect(session.pendingApprovals.size).toBe(0);
  });
});
