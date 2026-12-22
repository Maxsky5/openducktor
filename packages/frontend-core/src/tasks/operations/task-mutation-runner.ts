import type { BackgroundOperationInvocation } from "@openducktor/host-client";
import type { WorkspaceRef } from "@openducktor/contracts";
import { useCallback } from "react";
import { useClientConnection } from "../../connection/client-connection-react";
import { errorMessage } from "../../lib/errors";
import type { ClientFeedbackOptions } from "../../platform/client-feedback";
import type { BackgroundOperationAction } from "../../operations/background-operation-presentation";
import { formatTaskAssetFailure, taskAssetFailureFromError } from "./task-asset-failure-recovery";
import { requireWorkspaceRef } from "./task-operations-model";
import { refreshTaskWorktreeAfterOperation } from "./task-worktree-settlement";
import type { TaskSaveFailureAction } from "../../types/state-slices";

type RunTaskMutationOptions<Result> =
  | {
      background: { workspace: WorkspaceRef; taskId: string; action: BackgroundOperationAction };
      run: (tracking: BackgroundOperationInvocation) => Promise<Result>;
    }
  | {
      background?: never;
      run: (workspace: WorkspaceRef) => Promise<Result>;
      successTitle?: string;
      successDescription: string;
      failureTitle: string;
      /** An action of the failure message, such as Reopen. */
      failureAction?: TaskSaveFailureAction | undefined;
    };

type UseTaskMutationRunnerArgs = {
  activeWorkspaceId: string | null;
};

export type TaskMutationRunner = {
  runTaskMutation: <Result>(options: RunTaskMutationOptions<Result>) => Promise<Result>;
};

export function useTaskMutationRunner({
  activeWorkspaceId,
}: UseTaskMutationRunnerArgs): TaskMutationRunner {
  const { feedback, backgroundOperations, queryClient } = useClientConnection();
  const runTaskMutation = useCallback(
    async <Result>(options: RunTaskMutationOptions<Result>): Promise<Result> => {
      if (options.background) {
        const { workspace, taskId, action } = options.background;
        return backgroundOperations.run(
          { workspace, target: { kind: "task", taskId }, action },
          options.run,
          {
            onSettled: (attempt) =>
              refreshTaskWorktreeAfterOperation(queryClient, feedback, attempt),
          },
        );
      }
      try {
        const result = await options.run(requireWorkspaceRef(activeWorkspaceId));
        if (options.successTitle) {
          feedback.show("success", options.successTitle, {
            description: options.successDescription,
          });
        }
        return result;
      } catch (error) {
        const failure = taskAssetFailureFromError(error);
        const description = failure ? formatTaskAssetFailure(failure) : errorMessage(error);
        const failureOptions: ClientFeedbackOptions = { description };
        if (options.failureAction) failureOptions.action = options.failureAction;
        feedback.show("error", options.failureTitle, failureOptions);
        throw error;
      }
    },
    [activeWorkspaceId, backgroundOperations, feedback, queryClient],
  );

  return { runTaskMutation };
}
