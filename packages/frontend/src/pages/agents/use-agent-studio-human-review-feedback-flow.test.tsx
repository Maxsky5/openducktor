import { describe, expect, mock, test } from "bun:test";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { withMockedToast } from "@/test-utils/mock-toast";
import {
  createAgentSessionSummaryFixture,
  createHookHarness as createSharedHookHarness,
  createTaskCardFixture,
} from "./agent-studio-test-utils";
import type { HumanReviewFeedbackStartRequest } from "@openducktor/frontend-core/tasks/workflow/human-review-feedback-flow";
import { useAgentStudioHumanReviewFeedbackFlow } from "./use-agent-studio-human-review-feedback-flow";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

type HookArgs = Parameters<typeof useAgentStudioHumanReviewFeedbackFlow>[0];

const createTask = (overrides: Partial<TaskCard> = {}): TaskCard =>
  createTaskCardFixture({
    id: "task-1",
    title: "Task 1",
    status: "human_review",
    ...overrides,
  });

const createSession = (overrides: Parameters<typeof createAgentSessionSummaryFixture>[0] = {}) =>
  createAgentSessionSummaryFixture({
    externalSessionId: "ext-session-build-1",
    sessionAssociation: {
      kind: "workflow",
      workspaceId: "workspace-1",
      taskId: "task-1",
      role: "build",
    },

    status: "idle",
    startedAt: "2026-02-22T12:00:00.000Z",
    ...overrides,
  });

const createHookHarness = (initialProps: HookArgs) =>
  createSharedHookHarness(useAgentStudioHumanReviewFeedbackFlow, initialProps);

const sessionWorkflowResult = (externalSessionId: string) => ({
  runnerId: TEST_RUNNER_ID,
  externalSessionId,
  runtimeKind: "opencode" as const,
  workingDirectory: `/repo/worktrees/${externalSessionId}`,
  postStartActionError: null,
});

const createBaseArgs = (overrides: Partial<HookArgs> = {}): HookArgs => ({
  workspaceId: "workspace-1",
  taskId: "task-1",
  sessionsForTask: [],
  selectedTask: createTask(),
  startSessionRequest: async () => undefined,
  ...overrides,
});

const openFeedbackModal = async (harness: ReturnType<typeof createHookHarness>) => {
  await harness.mount();
  await harness.run((state) => {
    state.openHumanReviewFeedback("build_after_human_request_changes");
  });
};

const updateFeedbackMessage = async (
  harness: ReturnType<typeof createHookHarness>,
  message: string,
) => {
  await harness.run((state) => {
    state.humanReviewFeedbackModal?.onMessageChange(message);
  });
};

const confirmFeedbackModal = async (harness: ReturnType<typeof createHookHarness>) => {
  await harness.run(async (state) => {
    await state.humanReviewFeedbackModal?.onConfirm();
  });
};

describe("useAgentStudioHumanReviewFeedbackFlow", () => {
  test("hands off to the shared start-session workflow with reuse options when builder sessions exist", async () => {
    const startSessionRequest = mock(async (_request: HumanReviewFeedbackStartRequest) =>
      sessionWorkflowResult("session-build-new"),
    );
    const newestSession = createSession({
      externalSessionId: "session-build-existing",
      startedAt: "2026-02-22T13:00:00.000Z",
    });
    const olderSession = createSession({
      externalSessionId: "session-build-older",
      startedAt: "2026-02-22T11:00:00.000Z",
    });
    const harness = createHookHarness(
      createBaseArgs({
        startSessionRequest,
        sessionsForTask: [newestSession, olderSession],
      }),
    );

    await openFeedbackModal(harness);
    await updateFeedbackMessage(harness, "  Ship the requested fixes.  ");
    await confirmFeedbackModal(harness);

    expect(startSessionRequest).toHaveBeenCalledTimes(1);
    const request = startSessionRequest.mock.calls[0]?.[0];
    expect(request).toMatchObject({
      taskId: "task-1",
      role: "build",
      launchActionId: "build_after_human_request_changes",
      initialSourceSession: {
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "session-build-existing",
        runtimeKind: "opencode",
        workingDirectory: "/repo",
      },
      postStartAction: "kickoff",
      humanFeedback: "Ship the requested fixes.",
    });
    expect(request?.existingSessionOptions.map((option) => option.value)).toEqual([
      agentSessionIdentityKey(newestSession),
      agentSessionIdentityKey(olderSession),
    ]);
    expect(harness.getLatest().humanReviewFeedbackModal).toBeNull();

    await harness.unmount();
  });

  test("keeps the feedback modal open when the shared start-session flow is canceled", async () => {
    const startSessionRequest = mock(async () => undefined);
    const harness = createHookHarness(
      createBaseArgs({
        startSessionRequest,
        sessionsForTask: [createSession({ externalSessionId: "session-build-existing" })],
      }),
    );

    await openFeedbackModal(harness);
    await updateFeedbackMessage(harness, "  Ship the requested fixes.  ");
    await confirmFeedbackModal(harness);

    expect(startSessionRequest).toHaveBeenCalledTimes(1);
    expect(harness.getLatest().humanReviewFeedbackModal?.open).toBe(true);
    expect(harness.getLatest().humanReviewFeedbackModal?.message).toBe(
      "  Ship the requested fixes.  ",
    );

    await harness.unmount();
  });

  test("surfaces start-session preparation failures and keeps the feedback modal open", async () => {
    await withMockedToast(async ({ toastErrorMock }) => {
      const startSessionRequest = mock(async () => {
        throw new Error("start failed");
      });
      const harness = createHookHarness(
        createBaseArgs({
          startSessionRequest,
          sessionsForTask: [createSession({ externalSessionId: "session-build-existing" })],
        }),
      );

      await openFeedbackModal(harness);
      await updateFeedbackMessage(harness, "  Ship the requested fixes.  ");
      await confirmFeedbackModal(harness);
      await harness.waitFor(() => toastErrorMock.mock.calls.length > 0);

      expect(startSessionRequest).toHaveBeenCalledTimes(1);
      expect(toastErrorMock).toHaveBeenCalledWith("Could not send feedback", {
        description: "start failed",
      });
      expect(harness.getLatest().humanReviewFeedbackModal?.open).toBe(true);

      await harness.unmount();
    });
  });
});
