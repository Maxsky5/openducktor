import { randomUUID } from "node:crypto";
import { isAbsolute, sep } from "node:path";
import {
  type AgentMessageQueueSnapshot,
  type AgentMessageSubmitInput,
  type AgentMessageSubmitResult,
  type WorkspaceSessionRefInput,
} from "@openducktor/contracts";
import type { WorkflowRolePolicyResolver } from "@openducktor/core";
import { Effect } from "effect";
import {
  createSessionDirectory,
  type SessionDirectoryError,
} from "../../application/session-directory/session-directory-service";
import { createSessionTools } from "../../application/session-directory/session-tools";
import type { WorkspaceSettingsService } from "../../application/workspaces/workspace-settings-service";
import type { HostError } from "../../effect/host-errors";
import type { HostEventBusPort } from "../../events/host-event-bus";
import { createSessionDirectoryCommandHandlers } from "../../interface/commands/session-directory-command-handlers";
import type { AgentSessionLiveStateService } from "../../application/agent-sessions/agent-session-live-state-service";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import type { WorkspaceSessionStorePort } from "../../ports/workspace-session-store-port";
import type { WorkspaceWorkflowPort } from "../../ports/task-workflow-port";
import { createRuntimeHistoryInput } from "../../application/runtimes/session-runtime-policy";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { WorkingDirectoryEntry } from "../../application/session-directory/session-message-parts";

type TaskSessions = ReturnType<
  typeof import("./node-task-session-services").createNodeTaskSessionServices
>;

type RouterServices = {
  readonly eventBus: HostEventBusPort | undefined;
  readonly workspaceSettingsService: Pick<
    WorkspaceSettingsService,
    "getLocalRepoConfig" | "listWorkspaces"
  >;
  readonly workspaceWorkflows: Pick<WorkspaceWorkflowPort, "catalog">;
  readonly settingsConfig: Pick<SettingsConfigPort, "readGlobalConfig">;
  readonly messageDelivery: {
    readonly submit: (
      input: AgentMessageSubmitInput,
    ) => Effect.Effect<AgentMessageSubmitResult, HostError>;
    readonly listQueues: (repoPath: string) => AgentMessageQueueSnapshot[];
  };
  readonly filesystem: Pick<
    FilesystemPort,
    "canonicalize" | "exists" | "stat" | "join" | "relative"
  >;
};

type SessionServices = {
  readonly taskSessions: Pick<
    TaskSessions,
    "taskService" | "agentRuntimeQueries" | "agentSessionCommandService"
  >;
  readonly workspaceSessions: {
    readonly store: Pick<WorkspaceSessionStorePort, "listActive" | "listArchived">;
  };
  readonly workflowWiring: { readonly resolveWorkflowRolePolicy: WorkflowRolePolicyResolver };
  readonly live: Pick<AgentSessionLiveStateService, "list">;
};

/** Reads the chat service late, because the host creates it after the MCP bridge. */
type StartChat = () => (
  input: WorkspaceSessionRefInput,
) => Effect.Effect<unknown, SessionDirectoryError>;

/**
 * The Session Directory, the session tools, and the `session_directory_list` command. The Send
 * Tracker follows the live session channel of the event bus.
 */
export const createNodeSessionDirectory = (
  router: RouterServices,
  { taskSessions, workspaceSessions, workflowWiring, live }: SessionServices,
  startChat: StartChat,
) => {
  const { taskService, agentRuntimeQueries, agentSessionCommandService } = taskSessions;
  const directory = createSessionDirectory({
    workspaceScope: (workspaceId) =>
      router.workspaceSettingsService.getLocalRepoConfig(workspaceId).pipe(
        Effect.map(({ workspaceId: id, workspaceName, repoPath }) => ({
          workspaceId: id,
          workspaceName,
          repoPath,
        })),
      ),
    workspaceScopes: () =>
      router.workspaceSettingsService.listWorkspaces().pipe(
        Effect.map((workspaces) =>
          workspaces.map(({ workspaceId, workspaceName, repoPath }) => ({
            workspaceId,
            workspaceName,
            repoPath,
          })),
        ),
      ),
    listTaskReferences: (scope) => taskService.listTaskReferences(scope),
    listTaskSessions: (scope) => taskService.agentSessionsListForTasks(scope),
    listActiveChats: (scope) => workspaceSessions.store.listActive(scope),
    listArchivedChats: (scope) => workspaceSessions.store.listArchived(scope),
    roleLabels: () =>
      router.workspaceWorkflows
        .catalog()
        .pipe(Effect.map(({ roles }) => new Map(roles.map((role) => [role.id, role.label])))),
    liveSnapshots: (repoPath) => live.list({ repoPath }),
  });
  const historyInput = createRuntimeHistoryInput({
    settingsConfig: router.settingsConfig,
    resolveWorkflowRolePolicy: workflowWiring.resolveWorkflowRolePolicy,
  });
  const { filesystem } = router;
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
    loadCatalog: ({ repoPath, runtimeKind, runtimeProfileId, workingDirectory }) =>
      agentRuntimeQueries.loadRuntimeCatalog({
        repoPath,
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
    liveSnapshots: (repoPath) => live.list({ repoPath }),
    reattach: ({ address, target }) =>
      address.kind === "task"
        ? agentSessionCommandService
            .resumeSession({ ...target, resumeMode: "reattach" })
            .pipe(Effect.asVoid)
        : startChat()({
            workspaceId: address.workspaceId,
            sessionId: address.workspaceSessionId,
          }).pipe(Effect.asVoid),
    submit: router.messageDelivery.submit,
    queues: router.messageDelivery.listQueues,
    liveEvents: (listener) =>
      router.eventBus?.subscribe("openducktor://agent-session-live-event", (envelope) => {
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
