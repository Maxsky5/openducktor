import type { QueryClient } from "@tanstack/react-query";
import { toAgentChatDraftStorageKey } from "../../drafts/agent-chat-draft-storage";
import { connectionOf } from "../../connection/client-connection";
import type { AgentChatDraftCleanupTarget } from "../../drafts/agent-chat-draft-store";
import { errorMessage } from "../../lib/errors";
import type { ClientFeedback } from "../../platform/client-feedback";
import {
  type AgentSessionReadPort,
  loadAgentSessionListsFromQuery,
} from "../../queries/agent-sessions";
import { invalidateTaskStopImpact } from "../../queries/task-stop-impact";

type TaskChatDraftCleanupInput = {
  queryClient: QueryClient;
  workspaceId: string;
  taskIds: string[];
};

export type RunTaskMutationWithChatDraftCleanupInput<TResult> = TaskChatDraftCleanupInput & {
  mutation: () => Promise<TResult>;
  shouldCleanup?: (result: TResult) => boolean;
};

export type TaskChatDraftClearPort = {
  clearDraftsForTargets: (targets: AgentChatDraftCleanupTarget[], queryClient: QueryClient) => void;
};

export type TaskChatDraftCleanup = {
  runMutation: <TResult>(
    input: RunTaskMutationWithChatDraftCleanupInput<TResult>,
  ) => Promise<TResult>;
};

export const createTaskChatDraftCleanup = ({
  agentSessionReadPort,
  draftClearPort,
  feedback,
}: {
  agentSessionReadPort: AgentSessionReadPort;
  draftClearPort: TaskChatDraftClearPort;
  feedback: ClientFeedback;
}): TaskChatDraftCleanup => {
  const reportFailure = (cause: unknown): void => {
    feedback.show("error", "Could not clear message drafts", {
      description: `The task change is saved. ${errorMessage(cause)}`,
    });
  };

  const prepareTargets = async ({
    queryClient,
    workspaceId,
    taskIds,
  }: TaskChatDraftCleanupInput): Promise<AgentChatDraftCleanupTarget[]> => {
    const sessionListsByTaskId = await loadAgentSessionListsFromQuery(
      queryClient,
      { workspaceId },
      taskIds,
      { forceFresh: true, readPort: agentSessionReadPort },
    );
    const targets = new Map<string, AgentChatDraftCleanupTarget>();

    for (const [taskId, sessions] of Object.entries(sessionListsByTaskId)) {
      for (const session of sessions) {
        const target: AgentChatDraftCleanupTarget = {
          workspaceId,
          runnerId: session.runnerId,
          externalSessionId: session.externalSessionId,
          runtimeKind: session.runtimeKind,
          workingDirectory: session.workingDirectory,
          taskId,
        };
        targets.set(toAgentChatDraftStorageKey(target), target);
      }
    }

    return Array.from(targets.values());
  };

  const runMutation = async <TResult>({
    mutation,
    shouldCleanup = () => true,
    ...input
  }: RunTaskMutationWithChatDraftCleanupInput<TResult>): Promise<TResult> => {
    let cleanupTargets: AgentChatDraftCleanupTarget[] = [];
    let cleanupPreparationError: unknown;
    try {
      cleanupTargets = await prepareTargets(input);
    } catch (cause) {
      cleanupPreparationError = cause;
    }

    const result = await mutation();
    if (!shouldCleanup(result)) {
      return result;
    }
    if (cleanupPreparationError) {
      reportFailure(cleanupPreparationError);
      return result;
    }
    if (cleanupTargets.length === 0) {
      return result;
    }

    try {
      draftClearPort.clearDraftsForTargets(cleanupTargets, input.queryClient);
    } catch (error) {
      reportFailure(error);
    }
    return result;
  };

  return { runMutation };
};

export const createProductionTaskChatDraftCleanup = (
  agentSessionReadPort: AgentSessionReadPort,
  feedback: ClientFeedback,
): TaskChatDraftCleanup =>
  createTaskChatDraftCleanup({
    agentSessionReadPort,
    draftClearPort: {
      // Drafts belong to the connection that owns the task reads.
      clearDraftsForTargets: (targets, queryClient) =>
        connectionOf(queryClient).drafts.chat.clearForTargets(targets),
    },
    feedback,
  });

export const runTaskMutationWithChatDraftCleanup = <TResult>(
  input: RunTaskMutationWithChatDraftCleanupInput<TResult> & {
    agentSessionReadPort: AgentSessionReadPort;
  },
): Promise<TResult> => {
  const { agentSessionReadPort, ...cleanupInput } = input;
  return createProductionTaskChatDraftCleanup(
    agentSessionReadPort,
    connectionOf(cleanupInput.queryClient).feedback,
  ).runMutation(cleanupInput);
};

/**
 * Runs a mutation that closes or removes a task. It captures the drafts first, because the mutation
 * can change session ownership, and it reads the stop impact again after a success or a failure.
 */
export const runClosingTaskMutation = <TResult>({
  cleanup,
  mutation,
  ...input
}: RunTaskMutationWithChatDraftCleanupInput<TResult> & {
  cleanup: Pick<TaskChatDraftCleanup, "runMutation">;
}): Promise<TResult> => {
  return cleanup.runMutation({
    ...input,
    mutation: async () => {
      try {
        return await mutation();
      } finally {
        await invalidateTaskStopImpact(input.queryClient, { workspaceId: input.workspaceId });
      }
    },
  });
};
