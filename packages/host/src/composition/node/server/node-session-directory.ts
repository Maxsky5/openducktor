import { viewOnlineRunner } from "../../../application/runners/observe-online-runner";
import { workspaceNotConfigured } from "../../../application/workspaces/shared-repo-settings-reads";
import { checkoutCandidates, withRunner } from "../../../ports/runner-registry-port";
import { randomUUID } from "node:crypto";
import type {
  AgentMessageQueueSnapshot,
  AgentMessageSubmitInput,
  AgentMessageSubmitResult,
  RunnerWorkspaceRef,
  WorkspaceSessionRefInput,
} from "@openducktor/contracts";
import type { WorkflowRolePolicy, WorkflowRolePolicyScope } from "@openducktor/core";
import { Effect } from "effect";
import type { AgentSessionLiveStateService } from "../../../application/agent-sessions/agent-session-live-state-service";
import { createRuntimeHistoryInput } from "../../../application/runtimes/session-runtime-policy";
import {
  createSessionDirectory,
  type SessionDirectoryError,
} from "../../../application/session-directory/session-directory-service";
import { createSessionTools } from "../../../application/session-directory/session-tools";
import { openWorkspacesFromSnapshot } from "../../../application/workspaces/workspace-catalog-model";
import type { HostError } from "../../../effect/host-errors";
import type { HostEventBusPort } from "../../../events/host-event-bus";
import { createSessionDirectoryCommandHandlers } from "../../../interface/commands/session-directory-command-handlers";
import type { SettingsConfigPort } from "../../../ports/settings-config-port";
import type { WorkspaceWorkflowPort } from "../../../ports/task-workflow-port";
import type { WorkspaceSessionStorePort } from "../../../ports/workspace-session-store-port";
import type { createNodeTaskSessionServices } from "./node-task-session-services";

type TaskSessions = ReturnType<typeof createNodeTaskSessionServices>;

type ServerServices = {
  /** The runner of the sessions, which has their live state and their files. */
  readonly registry: import("../../../ports/runner-registry-port").RunnerRegistryPort;
  readonly eventBus: HostEventBusPort | undefined;
  readonly workspaceWorkflows: Pick<WorkspaceWorkflowPort, "catalog">;
  readonly settingsConfig: Pick<
    SettingsConfigPort,
    "readGlobalConfig" | "readRepoConfig" | "readWorkspaceCatalogSnapshot"
  >;
  readonly readWorkflowRolePolicy: (
    scope: WorkflowRolePolicyScope,
  ) => Effect.Effect<WorkflowRolePolicy, HostError>;
  readonly messageDelivery: {
    readonly submit: (
      input: AgentMessageSubmitInput,
    ) => Effect.Effect<AgentMessageSubmitResult, HostError>;
    readonly listQueues: (scope: RunnerWorkspaceRef) => AgentMessageQueueSnapshot[];
  };
  /** The files of the runner. */
  readonly filesystem: Pick<
    ReturnType<
      typeof import("../../../adapters/runner-link/server-side/remote-file-ports").createRemoteFilesystemPort
    >,
    "findEntry"
  >;
  readonly taskSessions: Pick<
    TaskSessions,
    "taskService" | "agentRuntimeQueries" | "agentSessionCommandService"
  >;
  readonly sideChats: Pick<import("../../../ports/side-chat-store-port").SideChatStorePort, "list">;
  readonly workspaceSessions: Pick<WorkspaceSessionStorePort, "listActive" | "listArchived">;
  readonly live: Pick<AgentSessionLiveStateService, "list">;
  readonly startChat: (
    input: WorkspaceSessionRefInput,
  ) => Effect.Effect<unknown, SessionDirectoryError>;
};

/**
 * The Session Directory, the session tools, and the `session_directory_list` command of the
 * server. The server owns the session records and the message queues. It reads the live state,
 * the history, the catalog, and the files of a session from its runner. The Send Tracker follows
 * the live session channel of the event bus.
 */
export const createNodeSessionDirectory = (services: ServerServices) => {
  const { registry, taskSessions, live, filesystem } = services;
  const { taskService, agentRuntimeQueries, agentSessionCommandService } = taskSessions;
  const liveSnapshots = (workspaceId: string) =>
    checkoutCandidates(registry, workspaceId).pipe(
      Effect.flatMap((runners) =>
        Effect.forEach(
          runners.filter(({ status }) => status === "online"),
          ({ runnerId, kind }) => {
            const scope = { runnerId, workspaceId };
            return viewOnlineRunner(registry, { ...scope, kind }, live.list(scope));
          },
          { concurrency: "unbounded" },
        ),
      ),
      Effect.map((lists) => lists.flatMap((list) => list ?? [])),
    );
  const directory = createSessionDirectory({
    workspaceScope: (workspaceId) =>
      services.settingsConfig
        .readRepoConfig(workspaceId)
        .pipe(
          Effect.flatMap((saved) =>
            saved
              ? Effect.succeed({ workspaceId, workspaceName: saved.workspaceName })
              : Effect.fail(workspaceNotConfigured(workspaceId)),
          ),
        ),
    workspaceScopes: () =>
      services.settingsConfig.readWorkspaceCatalogSnapshot().pipe(
        Effect.map((snapshot) =>
          openWorkspacesFromSnapshot(snapshot).map(({ workspaceId, workspaceName }) => ({
            workspaceId,
            workspaceName,
          })),
        ),
      ),
    listTaskReferences: (scope) => taskService.listTaskReferences(scope),
    listTaskSessions: (scope) =>
      taskService.agentSessionsListForTasks({ ...scope, rootsOnly: true }),
    listSideChats: services.sideChats.list,
    listActiveChats: (scope) => services.workspaceSessions.listActive(scope),
    listArchivedChats: (scope) => services.workspaceSessions.listArchived(scope),
    roleLabels: () =>
      services.workspaceWorkflows
        .catalog()
        .pipe(Effect.map(({ roles }) => new Map(roles.map((role) => [role.id, role.label])))),
    liveSnapshots,
  });
  const historyInput = createRuntimeHistoryInput(services);
  const sessionTools = createSessionTools({
    loadCatalog: ({ runnerId, workspaceId, runtimeKind, runtimeProfileId, workingDirectory }) =>
      agentRuntimeQueries.loadRuntimeCatalog({
        runnerId,
        workspaceId,
        runtimeKind,
        workingDirectory,
        ...(runtimeProfileId && { runtimeProfileId }),
      }),
    onTarget: (target, work) =>
      registry.resolve(target).pipe(Effect.flatMap((connection) => withRunner(connection, work))),
    findEntry: filesystem.findEntry,
    directory,
    readHistory: (target) =>
      historyInput(target).pipe(Effect.flatMap(agentRuntimeQueries.loadSessionHistory)),
    findTaskStatus: (scope) =>
      taskService.findTask(scope).pipe(Effect.map((task) => task?.status ?? null)),
    liveSnapshots: (target) => live.list(target),
    reattach: ({ address, target }) =>
      address.kind === "task"
        ? agentSessionCommandService
            .resumeSession({ ...target, resumeMode: "reattach" })
            .pipe(Effect.asVoid)
        : services
            .startChat({ workspaceId: address.workspaceId, sessionId: address.workspaceSessionId })
            .pipe(Effect.asVoid),
    submit: services.messageDelivery.submit,
    queues: (target) => services.messageDelivery.listQueues(target),
    liveEvents: (listener) =>
      services.eventBus?.subscribe("openducktor://agent-session-live-event", (envelope) => {
        if (envelope.channel === "openducktor://agent-session-live-event")
          listener(envelope.payload);
      }) ?? (() => {}),
    runnerChanges: (listener) =>
      services.eventBus?.subscribe("openducktor://runners-changed", (envelope) => {
        if (envelope.channel === "openducktor://runners-changed")
          listener(new Set(envelope.payload.runners.map(({ runnerId }) => runnerId)));
      }) ?? (() => {}),
    newSendId: randomUUID,
  });
  return {
    sessionTools,
    handlers: createSessionDirectoryCommandHandlers(directory),
  };
};
