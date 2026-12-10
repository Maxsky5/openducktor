import { Effect } from "effect";
import { queueAttachmentDirectory } from "../../adapters/attachments/local-attachment-adapter";
import { createQueueAttachments } from "../../adapters/attachments/queue-attachment-adapter";
import { createTaskAssetFileSafety } from "../../adapters/node/filesystem-task-asset-file-safety";
import { createSqliteSessionMessageQueueStore } from "../../adapters/sqlite/sqlite-session-message-queue-store";
import type { createAgentSessionCommandService } from "../../application/agent-sessions/agent-session-command-service";
import type { LocalAttachmentService } from "../../application/attachments/local-attachment-service";
import { resolvePreparedSessionAttachments } from "../../application/attachments/resolve-session-message-parts";
import type { WorkspaceAdmissionService } from "../../application/workspaces/workspace-admission-service";
import { toHostOperationError } from "../../effect/host-errors";
import { type HostLifecycleLogger, writeHostLifecycleLog } from "../host-lifecycle";
import { createNodeMessageDelivery } from "./node-message-delivery";
import type { NodeHostSharedPorts } from "./node-shared-storage";

export const createNodeSessionMessageQueues = ({
  defaultPorts,
  lifecycleLogger,
  workspaceAdmissionService,
  commands,
  attachments,
  ...input
}: Pick<
  Parameters<typeof createNodeMessageDelivery>[0],
  | "eventBus"
  | "liveSequence"
  | "onBackgroundFailure"
  | "runtimeDefinitions"
  | "runtimeRegistry"
  | "resolveSessionProfileId"
  | "send"
> & {
  defaultPorts: Pick<
    NodeHostSharedPorts,
    "configDir" | "git" | "localAttachments" | "taskDatabase"
  >;
  lifecycleLogger: HostLifecycleLogger;
  workspaceAdmissionService: Pick<WorkspaceAdmissionService, "isWorkspaceBlocked">;
  commands: () => ReturnType<typeof createAgentSessionCommandService>;
  attachments: () => LocalAttachmentService;
}) => {
  const { configDir, git, localAttachments, taskDatabase } = defaultPorts;
  const queueRoot = localAttachments.queueDirectory?.() ?? queueAttachmentDirectory(configDir.root);
  createTaskAssetFileSafety({
    configDir: queueRoot,
    configDirScope: configDir.scope,
  }).assertConfigDir();
  const files = createQueueAttachments(localAttachments, queueRoot);
  const store = createSqliteSessionMessageQueueStore(taskDatabase);
  const canonicalizeRepoPath = (repoPath: string) => git.canonicalizePath(repoPath);
  const delivery = createNodeMessageDelivery({
    ...input,
    canonicalizeRepoPath,
    isWorkspaceBlocked: workspaceAdmissionService.isWorkspaceBlocked,
    persistence: {
      store,
      attachments: files,
      canonicalizeRepoPath,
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
      resolvePreparedSessionAttachments(commands().prepareUserMessage(content), attachments()),
    runOperation: (target, work, submissionId) =>
      commands().runMessageOperation(target, work, submissionId),
    runQueueMaintenance: (target, work) =>
      commands().queueOwnership.runQueueMaintenance(target, work),
    commitQueueResume: (commit) => commands().commitQueueResume(commit),
    prepareQueueResume: (content) => commands().prepareQueueResume(content),
  });
  return {
    ...delivery,
    initialize: () =>
      delivery
        .initialize()
        .pipe(Effect.mapError((cause) => toHostOperationError(cause, "messageQueue.initialize"))),
    onWorkspaceReopened: (repoPath: string, observe: (repoPath: string) => void) =>
      delivery.runBackground(
        delivery
          .reopenWorkspace(repoPath)
          .pipe(Effect.andThen(Effect.sync(() => observe(repoPath)))),
      ),
    removeWorkspace: (workspaceId: string) =>
      Effect.sync(() => {
        delivery.evictWorkspace(workspaceId);
        delivery.runBackground(files.removeWorkspace(workspaceId));
      }),
  };
};
