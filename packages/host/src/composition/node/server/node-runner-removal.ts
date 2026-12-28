import { createRunnerRemoval } from "../../../application/runners/runner-removal";
import type { UnusedConnectionRemoval } from "../../../application/workspaces/unused-folder-connections";
import type { FailureLog } from "../shared/node-host-lifecycle-logger";
import type { NodeServerServices } from "./node-server-handlers";

/** Connects the removal of a runner to each service that keeps live state for its sessions. */
export const createNodeRunnerRemoval = ({
  ports,
  settingsConfig,
  taskSessions,
  messageDelivery,
  subagents,
  notificationService,
  sessionSnoozes,
  autopilot,
  eventBus,
  removeUnusedConnections,
  logFailure,
}: Pick<
  NodeServerServices,
  | "ports"
  | "settingsConfig"
  | "taskSessions"
  | "messageDelivery"
  | "subagents"
  | "notificationService"
  | "sessionSnoozes"
  | "autopilot"
  | "eventBus"
> & {
  removeUnusedConnections: UnusedConnectionRemoval;
  logFailure: FailureLog;
}) =>
  createRunnerRemoval({
    store: ports.registrations,
    settingsConfig,
    dropLiveState: (runnerId) => {
      // First, so that a dropped subagent run cannot alert for its removed parent.
      notificationService.acceptRunnerRemoval(runnerId);
      subagents.evict({ runnerId });
      messageDelivery.evictRunner(runnerId);
      const { handoff, forgetRunnerOperations } = taskSessions.agentSessionCommandService;
      handoff?.forgetRunner(runnerId);
      forgetRunnerOperations(runnerId);
      autopilot.forgetRunner(runnerId);
      sessionSnoozes.acceptRunnerRemoval();
    },
    resyncTasks: () => {
      taskSessions.taskEventStream.reset();
    },
    publishBindings: ports.runners.publishBindings,
    publishFavorites: (runnerId, favorites) =>
      eventBus?.publish({
        channel: "openducktor://model-favorites-changed",
        payload: { runnerId, favorites },
      }),
    notify: ports.peers.notify,
    removeUnusedConnections,
    logFailure,
  });
