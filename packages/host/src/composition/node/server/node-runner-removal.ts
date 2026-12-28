import { createRunnerRemoval } from "../../../application/runners/runner-removal";
import { toHostOperationError } from "../../../effect/host-errors";
import type { NodeServerCoreInput } from "./node-server-core-types";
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
  onBackgroundFailure,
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
> &
  Pick<NodeServerCoreInput, "onBackgroundFailure">) =>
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
    reportFailure: (cause) => onBackgroundFailure(toHostOperationError(cause, "runner.forget")),
  });
