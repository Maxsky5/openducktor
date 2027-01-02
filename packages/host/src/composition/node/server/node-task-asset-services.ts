import type { TransferStorePort } from "../../../ports/transfer-store-port";
import { createTransferStore } from "../../../adapters/sqlite/sqlite-transfers";
import type { HostEventBusPort } from "../../../events/host-event-bus";
import { createLiveSessionPublisher } from "../shared/runtime-lifecycle-publisher";
import { createSqliteSideChatStore } from "../../../adapters/sqlite/sqlite-side-chat-store";
import type { SideChatStorePort } from "../../../ports/side-chat-store-port";
import { createSqliteSessionSnoozeStore } from "../../../adapters/sqlite/sqlite-session-snooze-store";
import { createSqliteRoutineStore } from "../../../adapters/sqlite/sqlite-routine-store";
import type { RoutineStorePort } from "../../../ports/routine-store-port";
import type { SessionSnoozeStorePort } from "../../../ports/session-snooze-store-port";
import {
  subagentLinkOf,
  type SideChatPublisher,
} from "../../../adapters/sqlite/sqlite-side-chat-records";
import type { ClearedQueues } from "../../../ports/session-message-queue-store-port";
import type { AgentSessionTurnStorePort } from "../../../ports/agent-session-turn-store-port";
import { createSqliteAgentSessionTurnStore } from "../../../adapters/sqlite/sqlite-agent-session-turn-store";
import { Effect } from "effect";
import { createNodeTaskAssetFilePort } from "../../../adapters/task-assets/filesystem-task-asset-file-port";
import { createSqliteTaskAssetRegistry } from "../../../adapters/sqlite/sqlite-task-asset-registry";
import {
  createSqliteTaskRepository,
  type CreateSqliteTaskRepositoryInput,
} from "../../../adapters/sqlite/sqlite-task-repository";
import { createSqliteIssueImportStore } from "../../../adapters/sqlite/sqlite-issue-import-store";
import { createSqliteWorkspaceSessionStore } from "../../../adapters/sqlite/sqlite-workspace-session-store";
import type { WorkspaceSessionStorePort } from "../../../ports/workspace-session-store-port";
import type {
  SqliteHostDatabaseManager,
  SqliteTaskRepositoryContextProvider,
  SqliteWorkspacesReadProvider,
  WorkspaceDatabaseScope,
} from "../../../adapters/sqlite/sqlite-task-repository-context";
import { createSqliteTaskOwnershipReader } from "../../../adapters/sqlite/sqlite-workspace-ownership-reads";
import type { WorkspaceAdmissionService } from "../../../application/workspaces/workspace-admission-service";
import { createTaskAssetAwareTaskStore } from "../../../application/task-assets/task-asset-aware-task-store";
import {
  createTaskAssetReadService,
  type TaskAssetReadService,
} from "../../../application/task-assets/task-asset-read-service";
import { createTaskAssetRecoveryService } from "../../../application/task-assets/task-asset-recovery-service";
import {
  createTaskAssetStagingService,
  type TaskAssetStagingService,
} from "../../../application/task-assets/task-asset-staging-service";
import type { WorkspaceSettingsService } from "../../../application/workspaces/workspace-settings-model";
import type { OpenDucktorConfigDir } from "../../../config/openducktor-config-dir";
import type { TaskAssetError } from "../../../effect/task-asset-error";
import { HostOperationError, type HostOperationErrorAggregate } from "../../../effect/host-errors";
import type {
  TaskOwnershipReader,
  TaskStoreError,
  TaskStorePort,
} from "../../../ports/task-repository-ports";
import type { IssueImportStorePort } from "../../../ports/issue-import-store-port";
import type { HostShutdownStep } from "../../host-lifecycle";

export type NodeTaskAssetServices = {
  transfers: TransferStorePort;
  sideChats: SideChatStorePort;
  sessionSnoozes: SessionSnoozeStorePort;
  routines: RoutineStorePort;
  runtimeHandoffs: ReturnType<typeof createSqliteRuntimeHandoffStore>;
  workspaceSessionStore: WorkspaceSessionStorePort;
  agentSessionTurnStore: AgentSessionTurnStorePort;
  taskOwnership: TaskOwnershipReader;
  startupSweep: () => Effect.Effect<void, TaskStoreError>;
  taskAssetReadService: TaskAssetReadService;
  taskAssetStagingService: TaskAssetStagingService;
  taskStoreConnectionShutdownStep: HostShutdownStep;
  taskStore: TaskStorePort;
  issueImportStore: IssueImportStorePort;
  removeWorkspaceTaskAssets: (workspaceId: string) => Effect.Effect<void, TaskAssetError>;
};

export const createNodeTaskAssetServices = ({
  configDir,
  contextManager,
  resolveTaskStoreAccess,
  configuredTaskStore,
  isWorkspaceBlocked,
  onBackgroundFailure,
  onQueuesCleared,
  sessionEvents,
  workspaceSettingsService,
}: {
  configDir: OpenDucktorConfigDir;
  contextManager: SqliteHostDatabaseManager;
  /** Decides the lifecycle access of each operation. The store checks it in the transaction. */
  resolveTaskStoreAccess: WorkspaceAdmissionService["resolveTaskStoreAccess"];
  configuredTaskStore?: TaskStorePort | undefined;
  isWorkspaceBlocked?: (workspaceId: string) => boolean;
  onQueuesCleared?: (result: ClearedQueues) => void;
  sessionEvents?: {
    eventBus: HostEventBusPort;
    onSessionsCleared: CreateSqliteTaskRepositoryInput["onSessionsCleared"];
  };
  onBackgroundFailure: (failure: HostOperationErrorAggregate) => Effect.Effect<void, never>;
  workspaceSettingsService: WorkspaceSettingsService;
}): NodeTaskAssetServices => {
  const admit = (scope: WorkspaceDatabaseScope) =>
    resolveTaskStoreAccess({
      access: scope.access ?? "open",
      workspaceId: scope.workspaceId,
    }).pipe(Effect.map((access) => ({ ...scope, access })));
  const contextProvider: SqliteTaskRepositoryContextProvider = (scope, operation, use) =>
    admit(scope).pipe(
      Effect.flatMap((admitted) => contextManager.withDatabase(admitted, operation, use)),
    );
  const workspacesProvider: SqliteWorkspacesReadProvider = (scopes, operation, use) =>
    Effect.forEach(scopes, (scope) => admit(scope)).pipe(
      Effect.flatMap((admitted) => contextManager.readWorkspaces(admitted, operation, use)),
    );
  const filePort = createNodeTaskAssetFilePort({
    configDir: configDir.root,
    configDirScope: configDir.scope,
    reportProbeFailure: ({ cause, owner }) =>
      Effect.runPromise(
        onBackgroundFailure(
          new HostOperationError({
            operation: "taskAssets.probeOwner",
            message: `Could not verify task asset owner '${owner.instanceId}' process ${owner.processId}. OpenDucktor kept its staged files.`,
            cause,
            details: {
              instanceId: owner.instanceId,
              processId: owner.processId,
            },
          }),
        ),
      ),
  });
  const taskAssetStagingService = createTaskAssetStagingService(filePort);
  const registry = createSqliteTaskAssetRegistry({
    contextProvider,
  });
  const publishSideChat: SideChatPublisher | undefined = sessionEvents
    ? ({ workspaceId }, id, record, delegatedChild, removedOwner) => {
        const runnerId = record
          ? record.kind === "workspace_session"
            ? record.record.runnerId
            : record.records[0]?.runnerId
          : removedOwner;
        if (!runnerId) throw new Error("Missing runner for the side chat update.");
        createLiveSessionPublisher(sessionEvents.eventBus)(
          delegatedChild
            ? {
                type: "subagent_link_changed",
                workspaceId,
                runnerId,
                subagentId: id,
                link: record ? subagentLinkOf(record, delegatedChild) : null,
              }
            : {
                type: "side_chat_record_changed",
                workspaceId,
                runnerId,
                id,
                record,
              },
        );
      }
    : undefined;
  const sideChats = createSqliteSideChatStore(contextProvider, publishSideChat, onQueuesCleared);
  const inner =
    configuredTaskStore ??
    createSqliteTaskRepository({
      contextProvider,
      onQueuesCleared,
      onSessionsCleared: sessionEvents?.onSessionsCleared,
      publishSideChat,
    });
  const resolveWorkspaceId = (workspaceId: string) =>
    workspaceSettingsService
      .getEffectiveRepoConfig(workspaceId, "server")
      .pipe(Effect.map((config) => config.workspaceId));
  const taskAssetReadService = createTaskAssetReadService({
    filePort,
    registry,
    resolveWorkspaceId,
  });
  const taskAssetRecoveryService = createTaskAssetRecoveryService({
    filePort,
    isWorkspaceBlocked,
    registry,
    resolveWorkspaceId,
    taskStore: inner,
  });

  return {
    transfers: createTransferStore(contextManager.withHostDatabase),
    agentSessionTurnStore: createSqliteAgentSessionTurnStore(contextManager),
    runtimeHandoffs: createSqliteRuntimeHandoffStore(contextProvider),
    sideChats,
    sessionSnoozes: createSqliteSessionSnoozeStore({
      contextProvider,
      withHostDatabase: contextManager.withHostDatabase,
    }),
    routines: createSqliteRoutineStore(contextManager.withHostDatabase),
    workspaceSessionStore: createSqliteWorkspaceSessionStore({
      contextProvider,
      onQueuesCleared,
      publishSideChat,
      workspacesProvider,
    }),
    taskOwnership: createSqliteTaskOwnershipReader(workspacesProvider),
    startupSweep: () =>
      taskAssetRecoveryService
        .startupSweep()
        .pipe(Effect.andThen(taskAssetStagingService.startupSweep()), Effect.asVoid),
    taskAssetReadService,
    taskAssetStagingService,
    taskStoreConnectionShutdownStep: {
      label: "host database connection",
      run: contextManager.dispose,
    },
    taskStore:
      configuredTaskStore ??
      createTaskAssetAwareTaskStore({
        inner,
        registry,
        filePort,
        staging: taskAssetStagingService,
        persistence: registry,
      }),
    issueImportStore: createSqliteIssueImportStore({ contextProvider }),
    removeWorkspaceTaskAssets: (workspaceId) => filePort.removeWorkspaceData({ workspaceId }),
  };
};
import { createSqliteRuntimeHandoffStore } from "../../../adapters/sqlite/sqlite-runtime-handoffs";
