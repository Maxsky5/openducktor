import { workspaceRefFixture } from "../../test-support/workspace-ref-fixture";
import "../../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import type { WorkspaceRef } from "@openducktor/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { createElement, type PropsWithChildren } from "react";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { createFeedbackFake } from "../../test-support/feedback-fake";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import { IsolatedQueryWrapper } from "../../test-support/isolated-query-wrapper";
import { createHookHarness } from "../../test-support/react-hook-harness";
import { documentQueryKeys } from "../../queries/documents";
import { taskQueryKeys } from "../../queries/tasks";
import { useTaskMutationRunner } from "./task-mutation-runner";

describe("task mutation runner", () => {
  test("commits once and leaves board and document reconciliation to the event", async () => {
    const run = mock(async (_workspace: WorkspaceRef) => {});
    const harness = createHookHarness(
      () => ({
        runner: useTaskMutationRunner({ activeWorkspaceId: "workspace-1" }),
        queryClient: useQueryClient(),
      }),
      undefined,
      { wrapper: IsolatedQueryWrapper },
    );
    try {
      await harness.mount();
      const { queryClient } = harness.getLatest();
      const taskKey = taskQueryKeys.repoData(workspaceRefFixture());
      const docKey = documentQueryKeys.document(workspaceRefFixture(), "task-1", "spec");
      queryClient.setQueryData(taskKey, { tasks: [] });
      queryClient.setQueryData(docKey, { markdown: "# Old", updatedAt: null });
      await harness.run(({ runner }) =>
        runner.runTaskMutation({
          run,
          successDescription: "Saved",
          failureTitle: "Save failed",
        }),
      );
      expect(run.mock.calls).toEqual([[workspaceRefFixture()]]);
      expect(queryClient.getQueryState(taskKey)?.isInvalidated).toBe(false);
      expect(queryClient.getQueryState(taskKey)?.error).toBeNull();
      expect(queryClient.getQueryState(docKey)?.isInvalidated).toBe(false);
    } finally {
      await harness.unmount();
    }
  });

  test("offers the failure action in the failure message", async () => {
    const feedback = createFeedbackFake();
    const connection = createTestClientConnection({ feedback });
    const wrapper = ({ children }: PropsWithChildren) =>
      createElement(ClientConnectionProvider, { connection }, children);
    const harness = createHookHarness(
      () => useTaskMutationRunner({ activeWorkspaceId: "workspace-1" }),
      undefined,
      { wrapper },
    );
    const reopen = { label: "Reopen", onClick: () => {} };
    try {
      await harness.mount();
      await harness.run(async (runner) => {
        await expect(
          runner.runTaskMutation({
            run: async () => {
              throw new Error("The host rejected the task.");
            },
            successDescription: "Saved",
            failureTitle: "Could not create task",
            failureAction: reopen,
          }),
        ).rejects.toThrow("The host rejected the task.");
      });
      expect(feedback.shownOf("error")).toEqual([
        {
          kind: "error",
          message: "Could not create task",
          options: { description: "The host rejected the task.", action: reopen },
        },
      ]);
    } finally {
      await harness.unmount();
    }
  });
});
