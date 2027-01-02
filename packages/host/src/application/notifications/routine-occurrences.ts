import type { NotificationOccurrence } from "@openducktor/contracts";
import type { RoutineProblem } from "../routines/routine-runner";
import { toNotificationStatus } from "./session-notification-builder";
import type { NotificationWorkspace } from "./workspace-notification-observer";

/** **Routine missed or failed** names the Routine and the reason. */
export const routineProblemOccurrence = (
  { workspaceId, workspaceName }: NotificationWorkspace,
  { routineId, routineName, runId, reason, sessionId }: RoutineProblem,
): NotificationOccurrence => ({
  occurrenceId: `routine.run_problem:${workspaceId}:${runId}`,
  kind: "routine.run_problem",
  workspaceId,
  repositoryLabel: workspaceName,
  sessionLabel: routineName,
  status: toNotificationStatus(reason.message),
  navigationTarget: {
    type: "routine",
    workspaceId,
    routineId,
    ...(sessionId !== null && { sessionId }),
  },
});
