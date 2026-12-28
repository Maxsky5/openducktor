import type { AgentSessionRecord } from "@openducktor/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { toast } from "sonner";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useAgentSessionLists } from "@openducktor/frontend-core/queries/use-agent-session-lists";

/**
 * Shows a failed read of the saved sessions once for each message. With a `taskKey`, each task has
 * its own toast.
 */
export function useTaskSessionHistoryErrorToast(
  description: string | null,
  taskKey?: string,
): void {
  useEffect(() => {
    if (description === null) return;
    const id = "task-session-history-error";
    toast.error("Failed to load task session history", {
      id: taskKey === undefined ? id : `${id}:${taskKey}`,
      description,
    });
  }, [description, taskKey]);
}

export function useTaskDetailsHistoricalSessions({
  workspaceId,
  taskId,
  enabled,
}: {
  workspaceId: string | null;
  taskId: string;
  enabled: boolean;
}): AgentSessionRecord[] {
  const queryClient = useQueryClient();
  const sessionLists = useAgentSessionLists({
    workspaceId,
    taskIds: [taskId],
    enabled,
    queryClient,
  });
  useTaskSessionHistoryErrorToast(
    sessionLists.error ? errorMessage(sessionLists.error) : null,
    `${workspaceId}:${taskId}`,
  );
  return sessionLists.data[taskId] ?? [];
}
