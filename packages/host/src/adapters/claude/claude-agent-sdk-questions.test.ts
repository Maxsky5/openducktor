import { describe, expect, test } from "bun:test";
import type { AgentEvent } from "@openducktor/core";
import {
  createClaudeUserDialogHandler,
  isClaudeAskUserQuestionTool,
  readClaudeAskUserQuestionResultAnswers,
} from "./claude-agent-sdk-questions";
import {
  createClaudePermissionTestSession as createSession,
  createQuestionPayload,
} from "./claude-agent-sdk-permissions.test-support";

const createDialogHarness = () => {
  const events: AgentEvent[] = [];
  const session = createSession();
  const handler = createClaudeUserDialogHandler({
    session,
    now: () => "2026-06-25T12:00:00.000Z",
    randomId: () => "request-1",
    emit: (_session, event) => events.push(event),
  });
  return { events, handler, session };
};

describe("createClaudeUserDialogHandler", () => {
  test("cancels disabled question tools before parsing or publishing a native dialog", async () => {
    const { events, handler, session } = createDialogHarness();
    session.disabledTools = new Set(["AskUserQuestion"]);
    await expect(
      handler(
        {
          dialogKind: "permission_ask_user_question",
          payload: { receivedAt: new Date() },
          toolUseID: "tool-use-1",
        },
        { signal: new AbortController().signal, requestId: "sdk-request-1" },
      ),
    ).resolves.toEqual({ behavior: "cancelled" });
    expect(events).toEqual([]);
    expect(session.pendingQuestions.size).toBe(0);
  });

  test("matches only the complete built-in question tool name without case sensitivity", () => {
    expect(isClaudeAskUserQuestionTool(" askuserquestion ")).toBe(true);
    expect(isClaudeAskUserQuestionTool("ASKUSERQUESTION")).toBe(true);
    expect(isClaudeAskUserQuestionTool("mcp__example__AskUserQuestion")).toBe(false);
  });

  test("reads AskUserQuestion result answers only for the built-in question tool", () => {
    const input = {
      questions: [
        {
          question: "Which branch?",
          header: "Branch",
          multiSelect: false,
          options: [{ label: "main", description: "The default branch" }],
        },
      ],
    };
    const result = {
      questions: input.questions,
      answers: { "Which branch?": "main, but only after review" },
    };

    // A single choice answer that starts with a label is one written answer.
    expect(readClaudeAskUserQuestionResultAnswers("AskUserQuestion", input, result)).toEqual([
      ["main, but only after review"],
    ]);
    expect(readClaudeAskUserQuestionResultAnswers("user_question", input, result)).toBeNull();
    expect(readClaudeAskUserQuestionResultAnswers("AskUserQuestion", input, "Answered")).toBeNull();
  });

  test("rejects non-JSON question dialog payloads before publishing a question", async () => {
    const { events, handler, session } = createDialogHarness();

    await expect(
      handler(
        {
          dialogKind: "permission_ask_user_question",
          payload: { ...createQuestionPayload(), receivedAt: new Date() },
          toolUseID: "tool-use-1",
        },
        { signal: new AbortController().signal, requestId: "sdk-request-1" },
      ),
    ).rejects.toMatchObject({
      _tag: "HostValidationError",
      field: "claudeUserDialogPayload",
    });
    expect(events).toEqual([]);
    expect(session.pendingQuestions.size).toBe(0);
  });

  test("maps Claude AskUserQuestion dialogs to pending questions and returns answers", async () => {
    const { events, handler, session } = createDialogHarness();
    const questionPayload = createQuestionPayload();

    const resultPromise = handler(
      {
        dialogKind: "permission_ask_user_question",
        payload: questionPayload,
        toolUseID: "tool-use-1",
      },
      { signal: new AbortController().signal, requestId: "sdk-request-1" },
    );

    expect(events).toEqual([
      {
        type: "question_required",
        externalSessionId: "session-1",
        timestamp: "2026-06-25T12:00:00.000Z",
        requestId: "request-1",
        questions: [
          {
            question: "How should X sign-in handle missing email?",
            header: "X email",
            options: [
              {
                label: "Require email",
                description: "Reject sign-in when X does not return email.",
              },
              {
                label: "Allow without email",
                description: "Allow X accounts without email.",
              },
            ],
            multiple: false,
            custom: true,
          },
        ],
      },
    ]);
    expect(session.pendingQuestions.has("request-1")).toBe(true);

    session.pendingQuestions.get("request-1")?.resolve([["Require email"]]);

    await expect(resultPromise).resolves.toEqual({
      behavior: "completed",
      result: {
        questions: questionPayload.questions,
        answers: {
          "How should X sign-in handle missing email?": "Require email",
        },
      },
    });
  });

  test("cleans up pending questions when a Claude question dialog is aborted", async () => {
    const { events, handler, session } = createDialogHarness();
    const abortController = new AbortController();
    const questionPayload = createQuestionPayload();

    const resultPromise = handler(
      {
        dialogKind: "permission_ask_user_question",
        payload: questionPayload,
        toolUseID: "tool-use-1",
      },
      { signal: abortController.signal, requestId: "sdk-request-1" },
    );

    expect(session.pendingQuestions.has("request-1")).toBe(true);
    abortController.abort();

    await expect(resultPromise).resolves.toEqual({ behavior: "cancelled" });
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

  test("cancels a Claude question dialog whose signal is already aborted", async () => {
    const { events, handler, session } = createDialogHarness();
    const abortController = new AbortController();
    abortController.abort();

    await expect(
      handler(
        {
          dialogKind: "permission_ask_user_question",
          payload: createQuestionPayload(),
          toolUseID: "tool-use-1",
        },
        { signal: abortController.signal, requestId: "sdk-request-1" },
      ),
    ).resolves.toEqual({ behavior: "cancelled" });
    expect(session.pendingQuestions.size).toBe(0);
    expect(events).toEqual([]);
  });

  test("propagates question event delivery failures", async () => {
    const session = createSession();
    const deliveryError = new Error("question event delivery failed");
    const handler = createClaudeUserDialogHandler({
      session,
      now: () => "2026-06-25T12:00:00.000Z",
      randomId: () => "request-1",
      emit: () => {
        throw deliveryError;
      },
    });

    await expect(
      handler(
        {
          dialogKind: "permission_ask_user_question",
          payload: createQuestionPayload(),
          toolUseID: "tool-use-1",
        },
        { signal: new AbortController().signal, requestId: "sdk-request-1" },
      ),
    ).rejects.toBe(deliveryError);
    expect(session.pendingQuestions.has("request-1")).toBe(false);
  });

  test("cancels unrecognized dialog kinds", async () => {
    const { events, handler, session } = createDialogHarness();

    await expect(
      handler(
        {
          dialogKind: "refusal_fallback_prompt",
          payload: {},
          toolUseID: "tool-use-1",
        },
        { signal: new AbortController().signal, requestId: "sdk-request-1" },
      ),
    ).resolves.toEqual({ behavior: "cancelled" });
    expect(events).toEqual([]);
    expect(session.pendingQuestions.size).toBe(0);
  });

  test("rejects recognized question dialogs with malformed payloads", async () => {
    const { events, handler, session } = createDialogHarness();

    await expect(
      handler(
        {
          dialogKind: "permission_ask_user_question",
          payload: { questions: [] },
          toolUseID: "tool-use-1",
        },
        { signal: new AbortController().signal, requestId: "sdk-request-1" },
      ),
    ).rejects.toThrow("Claude AskUserQuestion dialog payload is invalid.");
    expect(events).toEqual([]);
    expect(session.pendingQuestions.size).toBe(0);
  });

  test("rejects duplicate normalized question texts", async () => {
    const { events, handler, session } = createDialogHarness();
    const question = createQuestionPayload().questions[0];
    expect(question).toBeDefined();
    if (!question) {
      return;
    }

    await expect(
      handler(
        {
          dialogKind: "permission_ask_user_question",
          payload: {
            questions: [question, { ...question, question: ` ${question.question} ` }],
          },
          toolUseID: "tool-use-1",
        },
        { signal: new AbortController().signal, requestId: "sdk-request-1" },
      ),
    ).rejects.toThrow("Claude AskUserQuestion dialog payload is invalid.");
    expect(events).toEqual([]);
    expect(session.pendingQuestions.size).toBe(0);
  });
});
