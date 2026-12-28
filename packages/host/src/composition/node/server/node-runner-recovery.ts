import type { NodeServerCoreInput } from "./node-server-core-types";
import { Effect } from "effect";
import { createRunnerRecovery } from "../../../application/runners/runner-recovery";
import type { RunnerRemoval } from "../../../application/runners/runner-removal";
import type { CommittedChange } from "../../../ports/server-instance-port";
import { writeHostLifecycleLog, type HostLifecycleLogger } from "../../host-lifecycle";
import type { NodeServerServices } from "./node-server-handlers";
import type { AgentSessionLiveControlPort } from "../../../application/agent-sessions/agent-session-live-state-service";

type RecoveryServices = Pick<
  NodeServerServices,
  "ports" | "messageDelivery" | "taskSessions" | "settingsConfig" | "eventBus"
> &
  Pick<NodeServerCoreInput, "onBackgroundFailure"> & {
    live: AgentSessionLiveControlPort;
    runnerRemoval: Pick<RunnerRemoval, "removed">;
    lifecycleLogger: HostLifecycleLogger;
    observeWorkflowWorkspace(workspaceId: string): void;
  };

export const createNodeRunnerRecovery = ({
  ports,
  live,
  taskSessions,
  settingsConfig,
  messageDelivery,
  lifecycleLogger,
  onBackgroundFailure,
  eventBus,
  observeWorkflowWorkspace,
  runnerRemoval,
}: RecoveryServices) => {
  const change = (notice: CommittedChange) =>
    Effect.gen(function* () {
      if (notice.type === "workspace_removed") {
        messageDelivery.evictWorkspace(notice.workspaceId);
        yield* ports.runners.publishBindings();
        return;
      }
      if (notice.type === "favorites") {
        const { agentModelFavorites } = yield* settingsConfig.readGlobalConfig();
        return eventBus?.publish({
          channel: "openducktor://model-favorites-changed",
          payload: { runnerId: notice.runnerId, favorites: agentModelFavorites },
        });
      }
      const { runnerId } = notice;
      switch (notice.type) {
        case "registration": {
          const { runners } = yield* ports.runners.registry.list();
          return yield* runners.some((row) => row.runnerId === runnerId)
            ? ports.runners.refresh(runnerId)
            : runnerRemoval.removed(runnerId);
        }
        case "cursor":
          return ports.runners.committed(runnerId, yield* ports.journal.applied(runnerId));
        case "binding":
          observeWorkflowWorkspace(notice.workspaceId);
          yield* ports.runners.publishBindings();
          return;
        case "placement":
          return yield* taskSessions.taskPlacement.publish(notice);
      }
    });

  const recovery = createRunnerRecovery({
    runners: ports.runners,
    runner: ports.runner,
    pendingTasks: ports.pendingTasks,
    taskPlacement: taskSessions.taskPlacement,
    sideChats: taskSessions.agentSessionCommandService.sideChats,
    settingsConfig,
    live,
    messageDelivery,
    logFailure: (message) =>
      writeHostLifecycleLog(lifecycleLogger, "error", message).pipe(
        Effect.catch(onBackgroundFailure),
      ),
  });
  return { change, ...recovery };
};
