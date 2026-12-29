import type { SessionNavigationRead } from "../sessions/navigation/session-navigation-read-model";
import type { WorkspaceSessionLiveFacts } from "../workspace-activity/workspace-activity-state";

/** The live facts of an idle session. Tests replace the fields they need. */
export const sessionLiveFacts = (
  overrides: Partial<WorkspaceSessionLiveFacts> = {},
): WorkspaceSessionLiveFacts => ({
  activityState: "idle",
  waitingOnBackground: false,
  pendingQuestion: false,
  pendingPermission: false,
  pendingInputs: new Set(),
  fault: null,
  statusUnavailableReason: null,
  ...overrides,
});

export const readySessionNavigationRead = <Data>(data: Data): SessionNavigationRead<Data> => ({
  status: "ready",
  data,
  refreshError: null,
});
