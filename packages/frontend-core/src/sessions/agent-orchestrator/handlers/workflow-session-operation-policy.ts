import type { WorkspaceRef } from "@openducktor/contracts";
import type { AgentSessionState } from "../../../types/agent-orchestrator";

export type RefreshStoppedWorkflowSession = (session: AgentSessionState) => Promise<void>;

export const createRefreshStoppedWorkflowSession = ({
  invalidateSessionStopQueries,
  refreshTaskData,
}: {
  invalidateSessionStopQueries: (input: { workspaceId: string; taskId: string }) => Promise<void>;
  refreshTaskData: (scope: WorkspaceRef, taskIdOrIds?: string | string[]) => Promise<void>;
}): RefreshStoppedWorkflowSession => {
  return async (session): Promise<void> => {
    if (session.sessionAssociation.kind !== "workflow") {
      return;
    }

    const { taskId, workspaceId } = session.sessionAssociation;
    await Promise.all([
      invalidateSessionStopQueries({ workspaceId, taskId }),
      refreshTaskData({ workspaceId }, taskId),
    ]);
  };
};
