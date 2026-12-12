import "../../test-support/dom-environment";
import { enableReactActEnvironment } from "../../test-support/react-act-environment";
import { describe, expect, mock, test } from "bun:test";
import { createHookHarness } from "../../test-support/react-hook-harness";
import { TEST_EXTERNAL_SESSION_IDS } from "../../test-support/shared-test-fixtures";
import type { AgentQuestionRequest, AgentSessionIdentity } from "../../types/agent-orchestrator";
import { useAgentSessionQuestionActions } from "./use-agent-session-question-actions";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";

enableReactActEnvironment();

type HookArgs = Parameters<typeof useAgentSessionQuestionActions>[0];

const sessionIdentity = (
  externalSessionId: string = TEST_EXTERNAL_SESSION_IDS.default,
  runtimeKind: AgentSessionIdentity["runtimeKind"] = "opencode",
): AgentSessionIdentity => ({
  runnerId: TEST_RUNNER_ID,
  externalSessionId,
  runtimeKind,
  workingDirectory: `/repo/${runtimeKind}/${externalSessionId}`,
});

const createBaseArgs = (overrides: Partial<HookArgs> = {}): HookArgs => ({
  sessionIdentity: sessionIdentity(),
  pendingQuestions: [createQuestionRequest("req-1")],
  canAnswerQuestions: true,
  answerAgentQuestion: async () => {},
  ...overrides,
});

const createQuestionRequest = (requestId: string): AgentQuestionRequest => ({
  requestId,
  questions: [
    {
      header: "Confirm",
      question: "Continue?",
      options: [{ label: "Yes", description: "Continue" }],
    },
  ],
});

describe("useAgentSessionQuestionActions", () => {
  test("does nothing when there is no session or questions cannot be answered", async () => {
    const answerAgentQuestion = mock(async () => {});
    const harness = createHookHarness(
      useAgentSessionQuestionActions,
      createBaseArgs({ sessionIdentity: null, answerAgentQuestion }),
    );

    try {
      await harness.mount();
      await harness.run(async (state) => {
        await state.onSubmitQuestionAnswers("req-1", [["yes"]]);
      });

      await harness.update(createBaseArgs({ canAnswerQuestions: false, answerAgentQuestion }));
      await harness.run(async (state) => {
        await state.onSubmitQuestionAnswers("req-1", [["yes"]]);
      });

      expect(answerAgentQuestion).not.toHaveBeenCalled();
      expect(harness.getLatest().isSubmittingQuestionByRequestId).toEqual({});
    } finally {
      await harness.unmount();
    }
  });

  test("tracks submitting state while sending a question answer", async () => {
    const answerDeferred = Promise.withResolvers<void>();
    const answerAgentQuestion = mock(async () => answerDeferred.promise);
    const harness = createHookHarness(
      useAgentSessionQuestionActions,
      createBaseArgs({ answerAgentQuestion }),
    );

    try {
      await harness.mount();
      let submitPromise: Promise<void> | null = null;

      await harness.run((state) => {
        submitPromise = state.onSubmitQuestionAnswers("req-1", [["yes"]]);
      });

      await harness.waitFor((state) => state.isSubmittingQuestionByRequestId["req-1"] === true);
      expect(answerAgentQuestion).toHaveBeenCalledWith(
        sessionIdentity(),
        expect.objectContaining({ requestId: "req-1" }),
        [["yes"]],
        undefined,
      );

      await harness.run(async () => {
        answerDeferred.resolve(undefined);
        await submitPromise;
      });

      await harness.waitFor((state) => state.isSubmittingQuestionByRequestId["req-1"] !== true);
    } finally {
      answerDeferred.resolve(undefined);
      await harness.unmount();
    }
  });

  test("submits one answer while the same question is already in flight", async () => {
    const answerDeferred = Promise.withResolvers<void>();
    const answerAgentQuestion = mock(async () => answerDeferred.promise);
    const harness = createHookHarness(
      useAgentSessionQuestionActions,
      createBaseArgs({ answerAgentQuestion }),
    );

    try {
      await harness.mount();
      let first: Promise<void> | null = null;
      let second: Promise<void> | null = null;
      await harness.run((state) => {
        first = state.onSubmitQuestionAnswers("req-1", [["yes"]]);
        second = state.onSubmitQuestionAnswers("req-1", [["yes"]]);
      });

      expect(answerAgentQuestion).toHaveBeenCalledTimes(1);
      await harness.run(async () => {
        answerDeferred.resolve(undefined);
        await Promise.all([first, second]);
      });
    } finally {
      answerDeferred.resolve(undefined);
      await harness.unmount();
    }
  });

  test("passes surfaced question requests to the operation boundary", async () => {
    const answerAgentQuestion = mock(async () => {});
    const parentSession = sessionIdentity("parent-session");
    const childSession = {
      ...sessionIdentity("child-session"),
      sessionAssociation: { kind: "repository" as const, workspaceId: "workspace-1" },
    };
    const harness = createHookHarness(
      useAgentSessionQuestionActions,
      createBaseArgs({
        sessionIdentity: parentSession,
        pendingQuestions: [
          {
            ...createQuestionRequest("subagent-question"),
            responseSession: childSession,
            source: {
              kind: "subagent",
              parentExternalSessionId: parentSession.externalSessionId,
              childExternalSessionId: childSession.externalSessionId,
            },
          },
        ],
        answerAgentQuestion,
      }),
    );

    try {
      await harness.mount();
      await harness.run(async (state) => {
        await state.onSubmitQuestionAnswers("subagent-question", [["Yes"]]);
      });

      expect(answerAgentQuestion).toHaveBeenCalledWith(
        parentSession,
        expect.objectContaining({
          requestId: "subagent-question",
          responseSession: childSession,
        }),
        [["Yes"]],
        undefined,
      );
    } finally {
      await harness.unmount();
    }
  });

  test("answers a background question through the standard question action", async () => {
    const answerAgentQuestion = mock(async () => {});
    const identity = sessionIdentity("codex-session", "codex");
    const harness = createHookHarness(
      useAgentSessionQuestionActions,
      createBaseArgs({
        sessionIdentity: identity,
        pendingQuestions: [
          {
            requestId: "message-1",
            blocking: false,
            questions: [
              { header: "", question: "First question?", options: [] },
              { header: "", question: "Second question?", options: [] },
            ],
          },
        ],
        answerAgentQuestion,
        sessionScope: { kind: "repository", workspaceId: "workspace-1" },
      }),
    );

    try {
      await harness.mount();
      await harness.run(async (state) => {
        await state.onSubmitQuestionAnswers("message-1", [["First answer"], ["Second answer"]]);
      });

      expect(answerAgentQuestion).toHaveBeenCalledWith(
        identity,
        expect.objectContaining({ requestId: "message-1", blocking: false }),
        [["First answer"], ["Second answer"]],
        { kind: "repository", workspaceId: "workspace-1" },
      );
    } finally {
      await harness.unmount();
    }
  });

  test("keeps submit action stable when the session identity object is rebuilt", async () => {
    const answerAgentQuestion = mock(async () => {});
    const harness = createHookHarness(
      useAgentSessionQuestionActions,
      createBaseArgs({ answerAgentQuestion }),
    );

    try {
      await harness.mount();
      const submitQuestionAnswers = harness.getLatest().onSubmitQuestionAnswers;

      await harness.update(
        createBaseArgs({
          sessionIdentity: sessionIdentity(),
          answerAgentQuestion,
        }),
      );

      expect(harness.getLatest().onSubmitQuestionAnswers).toBe(submitQuestionAnswers);
    } finally {
      await harness.unmount();
    }
  });

  test("keeps submitting state scoped by full session identity", async () => {
    const answerDeferred = Promise.withResolvers<void>();
    const answerAgentQuestion = mock(async () => answerDeferred.promise);
    const firstSessionIdentity = sessionIdentity("shared-session", "opencode");
    const secondSessionIdentity = sessionIdentity("shared-session", "codex");
    const harness = createHookHarness(
      useAgentSessionQuestionActions,
      createBaseArgs({ sessionIdentity: firstSessionIdentity, answerAgentQuestion }),
    );

    try {
      await harness.mount();
      let submitPromise: Promise<void> | null = null;
      await harness.run((state) => {
        submitPromise = state.onSubmitQuestionAnswers("req-1", [["yes"]]);
      });
      await harness.waitFor((state) => state.isSubmittingQuestionByRequestId["req-1"] === true);

      await harness.update(
        createBaseArgs({ sessionIdentity: secondSessionIdentity, answerAgentQuestion }),
      );

      expect(harness.getLatest().isSubmittingQuestionByRequestId).toEqual({});

      await harness.run(async () => {
        answerDeferred.resolve(undefined);
        await submitPromise;
      });
    } finally {
      answerDeferred.resolve(undefined);
      await harness.unmount();
    }
  });

  test("hides submitting state for questions no longer pending", async () => {
    const answerDeferred = Promise.withResolvers<void>();
    const answerAgentQuestion = mock(async () => answerDeferred.promise);
    const harness = createHookHarness(
      useAgentSessionQuestionActions,
      createBaseArgs({ answerAgentQuestion }),
    );

    try {
      await harness.mount();
      let submitPromise: Promise<void> | null = null;
      await harness.run((state) => {
        submitPromise = state.onSubmitQuestionAnswers("req-1", [["yes"]]);
      });
      await harness.waitFor((state) => state.isSubmittingQuestionByRequestId["req-1"] === true);

      await harness.update(
        createBaseArgs({ pendingQuestions: [createQuestionRequest("req-2")], answerAgentQuestion }),
      );

      expect(harness.getLatest().isSubmittingQuestionByRequestId).toEqual({});

      await harness.run(async () => {
        answerDeferred.resolve(undefined);
        await submitPromise;
      });
    } finally {
      answerDeferred.resolve(undefined);
      await harness.unmount();
    }
  });
});
