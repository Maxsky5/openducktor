import { randomUUID } from "node:crypto";
import { isAbsolute, sep } from "node:path";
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
import type { WorkingDirectoryEntry } from "../../../application/session-directory/session-message-parts";
import { createSessionTools } from "../../../application/session-directory/session-tools";
import type { WorkspaceSettingsService } from "../../../application/workspaces/workspace-settings-service";
import type { HostError } from "../../../effect/host-errors";
import type { HostEventBusPort } from "../../../events/host-event-bus";
import { createSessionDirectoryCommandHandlers } from "../../../interface/commands/session-directory-command-handlers";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { SettingsConfigPort } from "../../../ports/settings-config-port";
import type { WorkspaceWorkflowPort } from "../../../ports/task-workflow-port";
import type { WorkspaceSessionStorePort } from "../../../ports/workspace-session-store-port";
import type { createNodeTaskSessionServices } from "./node-task-session-services";

type TaskSessions = ReturnType<typeof createNodeTaskSessionServices>;

type ServerServices = {
  /** The runner of the sessions, which has their live state and their files. */
  readonly runnerId: string;
  readonly eventBus: HostEventBusPort | undefined;
  readonly workspaceSettingsService: Pick<
    WorkspaceSettingsService,
    "getLocalRepoConfig" | "listWorkspaces"
  >;
  readonly workspaceWorkflows: Pick<WorkspaceWorkflowPort, "catalog">;
  readonly settingsConfig: Pick<SettingsConfigPort, "readGlobalConfig">;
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
    FilesystemPort,
    "canonicalize" | "exists" | "stat" | "join" | "relative"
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
  const { runnerId, taskSessions, live, filesystem } = services;
  const { taskService, agentRuntimeQueries, agentSessionCommandService } = taskSessions;
  const liveSnapshots = (workspaceId: string) => live.list({ runnerId, workspaceId });
  const directory = createSessionDirectory({
    workspaceScope: (workspaceId) =>
      services.workspaceSettingsService
        .getLocalRepoConfig(workspaceId)
        .pipe(
          Effect.map(({ workspaceId: id, workspaceName }) => ({ workspaceId: id, workspaceName })),
        ),
    workspaceScopes: () =>
      services.workspaceSettingsService
        .listWorkspaces()
        .pipe(
          Effect.map((workspaces) =>
            workspaces.map(({ workspaceId, workspaceName }) => ({ workspaceId, workspaceName })),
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
  // A path names an entry of the working directory: a path that leaves it, also through a link,
  // names nothing.
  const findEntry = (workingDirectory: string, path: string) =>
    Effect.gen(function* () {
      const root = yield* filesystem.canonicalize(workingDirectory);
      const candidate = isAbsolute(path) ? path : filesystem.join(root, path);
      if (!(yield* filesystem.exists(candidate))) return null;
      const entryPath = filesystem.relative(root, yield* filesystem.canonicalize(candidate));
      if (entryPath === "" || entryPath.startsWith("..") || isAbsolute(entryPath)) return null;
      const stats = yield* filesystem.stat(candidate);
      const entry: WorkingDirectoryEntry = {
        path: entryPath.split(sep).join("/"),
        directory: stats.isDirectory,
      };
      return entry;
    });
  const sessionTools = createSessionTools({
    loadCatalog: ({ runnerId, workspaceId, runtimeKind, runtimeProfileId, workingDirectory }) =>
      agentRuntimeQueries.loadRuntimeCatalog({
        runnerId,
        workspaceId,
        runtimeKind,
        workingDirectory,
        ...(runtimeProfileId && { runtimeProfileId }),
      }),
    findEntry,
    directory,
    readHistory: (target) =>
      historyInput(target).pipe(Effect.flatMap(agentRuntimeQueries.loadSessionHistory)),
    findTaskStatus: (scope) =>
      taskService.findTask(scope).pipe(Effect.map((task) => task?.status ?? null)),
    liveSnapshots,
    reattach: ({ address, target }) =>
      address.kind === "task"
        ? agentSessionCommandService
            .resumeSession({ ...target, resumeMode: "reattach" })
            .pipe(Effect.asVoid)
        : services
            .startChat({ workspaceId: address.workspaceId, sessionId: address.workspaceSessionId })
            .pipe(Effect.asVoid),
    submit: services.messageDelivery.submit,
    queues: (workspaceId) => services.messageDelivery.listQueues({ runnerId, workspaceId }),
    liveEvents: (listener) =>
      services.eventBus?.subscribe("openducktor://agent-session-live-event", (envelope) => {
        if (envelope.channel === "openducktor://agent-session-live-event")
          listener(envelope.payload);
      }) ?? (() => {}),
    newSendId: randomUUID,
  });
  return {
    sessionTools,
    handlers: createSessionDirectoryCommandHandlers(directory),
  };
};
