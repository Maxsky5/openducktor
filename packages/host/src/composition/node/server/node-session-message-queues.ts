import { Effect } from "effect";
import type { QueuePersistenceDependencies } from "../../../application/agent-sessions/agent-message-queue-persistence";
import { createSqliteSessionMessageQueueStore } from "../../../adapters/sqlite/sqlite-session-message-queue-store";
import type { createAgentSessionCommandService } from "../../../application/agent-sessions/agent-session-command-service";
import { resolvePreparedSessionAttachments } from "../../../application/attachments/resolve-session-message-parts";
import type { WorkspaceAdmissionService } from "../../../application/workspaces/workspace-admission-service";
import { toHostOperationError } from "../../../effect/host-errors";
import type { QueueAttachments } from "../../../ports/queue-attachment-port";
import type { RemoteLocalAttachments } from "../../../adapters/runner-link/server-side/remote-local-attachments";
import { type HostLifecycleLogger, writeHostLifecycleLog } from "../../host-lifecycle";
import { createNodeMessageDelivery } from "./node-message-delivery";
import type { NodeServerPorts } from "./node-server-ports";

/**
 * The message queues of the server with their saved state. The runner keeps the attachment files
 * of the queued entries, so the server reaches them through runner operations.
 */
export const createNodeSessionMessageQueues = ({
  defaultPorts,
  onRunner,
  tryGuard,
  checkRelease,
  lifecycleLogger,
  workspaceAdmissionService,
  commands,
  attachments,
  queueAttachments,
  ...input
}: Pick<
  Parameters<typeof createNodeMessageDelivery>[0],
  | "eventBus"
  | "onBackgroundFailure"
  | "runtimeDefinitions"
  | "runtimeRegistry"
  | "resolveSessionProfileId"
  | "send"
  | "subagents"
> &
  Pick<QueuePersistenceDependencies, "onRunner" | "tryGuard" | "checkRelease"> & {
    defaultPorts: Pick<NodeServerPorts, "taskDatabase">;
    lifecycleLogger: HostLifecycleLogger;
    workspaceAdmissionService: Pick<WorkspaceAdmissionService, "isWorkspaceBlocked">;
    /** The command service that owns the message operations. It exists after this service. */
    commands: () => ReturnType<typeof createAgentSessionCommandService>;
    /** The staged files of the runner, which a prepared message names. */
    attachments: RemoteLocalAttachments;
    queueAttachments: QueueAttachments;
  }) => {
  const store = createSqliteSessionMessageQueueStore(defaultPorts.taskDatabase);
  const delivery = createNodeMessageDelivery({
    ...input,
    commands,
    isWorkspaceBlocked: workspaceAdmissionService.isWorkspaceBlocked,
    persistence: {
      store,
      onRunner,
      tryGuard,
      checkRelease,
      attachments: queueAttachments,
      ownsQueue: (target) => commands().queueOwnership.rootOwnsQueue(target),
      onBackgroundFailure: (failure) => {
        delivery.runBackground(
          writeHostLifecycleLog(
            lifecycleLogger,
            "error",
            `Message queue failed: ${failure.message}`,
          ),
        );
      },
    },
    prepare: (content) =>
      resolvePreparedSessionAttachments(commands().prepareUserMessage(content), attachments),
  });
  return {
    ...delivery,
    initialize: () =>
      delivery
        .initialize()
        .pipe(Effect.mapError((cause) => toHostOperationError(cause, "messageQueue.initialize"))),
    removeWorkspace: (workspaceId: string) =>
      queueAttachments
        .removeWorkspace(workspaceId)
        .pipe(
          Effect.mapError((error) => toHostOperationError(error, "messageQueue.removeWorkspace")),
        ),
  };
};
