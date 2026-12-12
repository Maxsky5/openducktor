import { workspaceRefFixture } from "../../test-support/workspace-ref-fixture";
import "../../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import type { WorkspaceRef } from "@openducktor/contracts";
import { useQueryClient } from "@tanstack/react-query";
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
});
