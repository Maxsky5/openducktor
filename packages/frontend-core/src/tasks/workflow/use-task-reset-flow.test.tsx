import { createWireTaskCardFixture } from "../../test-support/shared-test-fixtures";
import "../../test-support/dom-environment";
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { RemoteConnectionError } from "@openducktor/host-client/remote";
import { waitFor } from "@testing-library/react";
import type { PropsWithChildren, ReactElement } from "react";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import * as stopImpactModule from "../../queries/use-task-stop-impact";
import * as worktreeOwnersModule from "../../queries/use-task-worktree-owners";
import { worktreeOwnersRead } from "../../test-support/worktree-owners-read";
import { createFeedbackFake } from "../../test-support/feedback-fake";
import { enableReactActEnvironment } from "../../test-support/react-act-environment";
import { createHookHarness as createSharedHookHarness } from "../../test-support/react-hook-harness";
import { createTaskCardFixture } from "../../test-support/shared-test-fixtures";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import * as cleanupImpactModule from "../details/use-task-cleanup-impact";
import { useTaskResetFlow } from "./use-task-reset-flow";
import { resolveWorkspaceBoard } from "@openducktor/workflows";
import {
  createReviewTaskWorkflow,
  createWorkflowTaskCardFixture,
} from "@openducktor/workflows/test-support";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";

enableReactActEnvironment();

type HookArgs = Parameters<typeof useTaskResetFlow>[0];

const task = createTaskCardFixture({}, { id: "task-1", title: "Task 1" });

const workspaceA = { workspaceId: "workspace-a" };
const workspaceB = { workspaceId: "workspace-b" };

const impactSpies: Array<{ mockRestore(): void }> = [];

const createArgs = (overrides: Partial<HookArgs> = {}): HookArgs => ({
  tasks: [task],
  workspaceIdentity: workspaceA,
  resetTaskImplementation: async (taskId: string) => createWireTaskCardFixture({ id: taskId }),
  closeTaskDetails: () => {},
  ...overrides,
});

const createHookHarness = (
  initialProps: HookArgs,
  feedback: ReturnType<typeof createFeedbackFake> = createFeedbackFake(),
) => {
  const connection = createTestClientConnection({ feedback });
  const wrapper = ({ children }: PropsWithChildren): ReactElement => (
    <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
  );
  return { ...createSharedHookHarness(useTaskResetFlow, initialProps, { wrapper }), connection };
};

describe("useTaskResetFlow", () => {
  beforeEach(() => {
    impactSpies.push(
      spyOn(cleanupImpactModule, "useTaskCleanupImpact").mockImplementation(() => ({
        hasCanonicalWorktree: false,
        hasManagedSessionCleanup: false,
        managedWorktreeCount: 0,
        legacyWorktreeCount: 0,
        impactError: null,
        isLoadingImpact: false,
        terminalCount: 0,
      })),
      spyOn(stopImpactModule, "useTaskStopImpact").mockImplementation(() => ({
        stoppableSessionCount: null,
        removedWorktreeCount: null,
        leftoverFileCount: 0,
        isLoading: false,
        error: null,
        retry: () => {},
      })),
      spyOn(worktreeOwnersModule, "useTaskWorktreeOwners").mockImplementation(() =>
        worktreeOwnersRead(),
      ),
    );
  });

  afterEach(() => {
    for (const spy of impactSpies) {
      spy.mockRestore();
    }
    impactSpies.length = 0;
  });

  test("opens the reset implementation modal for a task", async () => {
    const harness = createHookHarness(createArgs());

    try {
      await harness.mount();
      await harness.run((model) => {
        model.openResetImplementation("task-1", "reset-implementation");
      });

      expect(harness.getLatest().resetImplementationModal?.taskId).toBe("task-1");
    } finally {
      await harness.unmount();
    }
  });

  test("applies the event of a custom workflow and names the state that the event gives", async () => {
    const workflow = createReviewTaskWorkflow();
    const board = resolveWorkspaceBoard([{ workflow, latest: true }]);
    const review = createWorkflowTaskCardFixture(workflow, board, {
      runnerId: TEST_RUNNER_ID,
      id: "task-1",
      status: "approval",
    });
    const resetTaskImplementation = mock(async (taskId: string) =>
      createWireTaskCardFixture({ id: taskId }),
    );
    const harness = createHookHarness(createArgs({ tasks: [review], resetTaskImplementation }));

    try {
      await harness.mount();
      await harness.run((model) => {
        model.openResetImplementation("task-1", "drop-review");
      });
      expect(harness.getLatest().resetImplementationModal?.targetStatusLabel).toBe("Writing");
      await harness.run((model) => {
        model.resetImplementationModal?.onConfirm();
      });
      await waitFor(() => {
        expect(resetTaskImplementation).toHaveBeenCalledWith("task-1", "drop-review");
      });
    } finally {
      await harness.unmount();
    }
  });

  test("resets the task once for a double tap that comes before the busy state renders", async () => {
    const resetTaskImplementation = mock(async (taskId: string) =>
      createWireTaskCardFixture({ id: taskId }),
    );
    const continuation = mock(async () => {});
    const harness = createHookHarness(createArgs({ resetTaskImplementation }));

    try {
      await harness.mount();
      await harness.run((model) => {
        model.openResetImplementation("task-1", "reset-implementation", {
          onCommitted: continuation,
        });
      });
      await harness.run((model) => {
        model.resetImplementationModal?.onConfirm();
        model.resetImplementationModal?.onConfirm();
      });

      await waitFor(() => expect(harness.getLatest().resetImplementationModal).toBeNull());
      expect(resetTaskImplementation).toHaveBeenCalledTimes(1);
      expect(continuation).toHaveBeenCalledTimes(1);
    } finally {
      await harness.unmount();
    }
  });

  test("keeps a reopened confirmation with a wait message until the running reset ends", async () => {
    const pendingReset = Promise.withResolvers<ReturnType<typeof createWireTaskCardFixture>>();
    const resetTaskImplementation = mock((taskId: string) =>
      harness.connection.backgroundOperations.run(
        { workspace: workspaceA, target: { kind: "task", taskId }, action: "Reset implementation" },
        () => pendingReset.promise,
      ),
    );
    const harness = createHookHarness(createArgs({ resetTaskImplementation }));

    try {
      await harness.mount();
      await harness.run((model) => {
        model.openResetImplementation("task-1", "reset-implementation");
      });
      await harness.run((model) => model.resetImplementationModal?.onConfirm());
      expect(harness.getLatest().resetImplementationModal).toBeNull();
      await harness.run((model) => {
        model.openResetImplementation("task-1", "reset-implementation");
      });
      await harness.run((model) => model.resetImplementationModal?.onConfirm());
      expect(harness.getLatest().resetImplementationModal?.errorMessage).toContain(
        "Wait for it to finish.",
      );
      expect(resetTaskImplementation).toHaveBeenCalledTimes(1);

      pendingReset.resolve(createWireTaskCardFixture({ id: "task-1" }));
      await resetTaskImplementation.mock.results[0]?.value;
      await harness.run((model) => model.resetImplementationModal?.onConfirm());
      expect(harness.getLatest().resetImplementationModal).toBeNull();
      expect(resetTaskImplementation).toHaveBeenCalledTimes(2);
    } finally {
      pendingReset.resolve(createWireTaskCardFixture({ id: "task-1" }));
      await harness.unmount();
    }
  });

  test("keeps the modal when the workspace identity does not change", async () => {
    const args = createArgs();
    const harness = createHookHarness(args);

    try {
      await harness.mount();
      await harness.run((model) => {
        model.openResetImplementation("task-1", "reset-implementation");
      });
      await harness.update({ ...args, workspaceIdentity: { ...workspaceA } });

      expect(harness.getLatest().resetImplementationModal?.taskId).toBe("task-1");
    } finally {
      await harness.unmount();
    }
  });

  test("binds the modal to its opening workspace", async () => {
    const resetTaskImplementation = mock(async (taskId: string) =>
      createWireTaskCardFixture({ id: taskId }),
    );
    const args = createArgs({ resetTaskImplementation });
    const harness = createHookHarness(args);

    try {
      await harness.mount();
      await harness.run((model) => {
        model.openResetImplementation("task-1", "reset-implementation");
      });
      await harness.update({ ...args, workspaceIdentity: workspaceB });

      expect(harness.getLatest().resetImplementationModal).toBeNull();

      await harness.update(args);
      const modal = harness.getLatest().resetImplementationModal;
      expect(modal?.taskId).toBe("task-1");

      await harness.run(() => {
        modal?.onConfirm();
      });
      await waitFor(() => {
        expect(resetTaskImplementation).toHaveBeenCalledWith("task-1", "reset-implementation");
      });
      expect(harness.getLatest().resetImplementationModal).toBeNull();
    } finally {
      await harness.unmount();
    }
  });

  test("reports a missing task through the connection feedback", async () => {
    const feedback = createFeedbackFake();
    const harness = createHookHarness(createArgs(), feedback);

    try {
      await harness.mount();
      let opened = true;
      await harness.run((model) => {
        opened = model.openResetImplementation("missing-task", "reset-implementation");
      });

      expect(opened).toBe(false);
      expect(feedback.shownOf("error")).toEqual([
        {
          kind: "error",
          message: "Could not reset implementation",
          options: {
            description: "Task missing-task is not in the list. Refresh tasks and try again.",
          },
        },
      ]);
    } finally {
      await harness.unmount();
    }
  });

  test("closes confirmation when a submitted reset loses its reply", async () => {
    const resetTaskImplementation = mock(async () => {
      throw new RemoteConnectionError({
        code: "outcome_unknown",
        message: "The result of task_reset_implementation was lost.",
        nextAction: "Read current host state to check the outcome.",
      });
    });
    const harness = createHookHarness(createArgs({ resetTaskImplementation }));

    try {
      await harness.mount();
      await harness.run((model) => {
        model.openResetImplementation("task-1", "reset-implementation");
      });
      await harness.run((model) => {
        model.resetImplementationModal?.onConfirm();
      });
      expect(harness.getLatest().resetImplementationModal).toBeNull();
      expect(resetTaskImplementation).toHaveBeenCalledTimes(1);
    } finally {
      await harness.unmount();
    }
  });
});
