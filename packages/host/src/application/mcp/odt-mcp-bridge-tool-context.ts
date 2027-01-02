import type { TaskWorkflowResolver, WorkspaceWorkflowPort } from "../../ports/task-workflow-port";
import {
  isNoProjectWorkspace,
  type OdtBrowserToolName,
  type OdtSessionToolName,
  type OdtSubagentToolName,
  type WorkspaceScopedOdtToolName,
} from "@openducktor/contracts";
import type {
  OdtCallerChain,
  OdtRejectedCaller,
  OdtRequestCaller,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import {
  type HostOperationErrorAggregate,
  HostValidationError,
  type HostValidationErrorAggregate,
} from "../../effect/host-errors";
import type { RuntimeSessionOwner } from "../../ports/workspace-session-store-port";
import type { BrowserCallerResolver } from "../browser/browser-caller-resolver";
import type {
  ManagedCallerResolverError,
  SavedOwnerResolver,
} from "../agent-sessions/saved-owner-resolver";
import type { BrowserService } from "../browser/browser-service-types";
import type { SessionHtmlPreviewPublisher } from "../html-previews/session-html-preview-publisher";
import type { SessionTools } from "../session-directory/session-tools";
import type { TaskAssetReadService } from "../task-assets/task-asset-read-service";
import type { TaskService, TaskServiceError } from "../tasks/task-service";
import type {
  WorkspaceSettingsError,
  WorkspaceSettingsService,
} from "../workspaces/workspace-settings-service";
import { resolveTaskReference, taskNotFoundError } from "./odt-mcp-bridge-model";

export type OdtMcpBridgeError =
  | HostOperationErrorAggregate
  | HostValidationErrorAggregate
  | TaskServiceError
  | WorkspaceSettingsError;

export const ODT_MCP_READ_TOOL_NAMES = [
  "odt_read_task",
  "odt_read_task_assets",
  "odt_read_task_artifacts",
  "odt_search_tasks",
] as const satisfies readonly WorkspaceScopedOdtToolName[];

export type OdtMcpReadToolName = (typeof ODT_MCP_READ_TOOL_NAMES)[number];

/** Workspace tools that act on tasks. Browser and session tools have their own handlers. */
export type OdtMcpTaskToolName = Exclude<
  WorkspaceScopedOdtToolName,
  OdtBrowserToolName | OdtSessionToolName | OdtSubagentToolName
>;

export type OdtMcpMutationToolName = Exclude<OdtMcpTaskToolName, OdtMcpReadToolName>;

type OdtMcpTaskAssetReadService = Pick<TaskAssetReadService, "readBatch">;
type OdtMcpTaskService = Pick<
  TaskService,
  | "applyAgentEvent"
  | "createTask"
  | "listTaskArtifacts"
  | "readTaskArtifact"
  | "createTaskArtifact"
  | "renameTaskArtifact"
  | "replaceTaskArtifact"
  | "deleteTaskArtifact"
  | "findTask"
  | "listTaskReferences"
  | "linkPullRequest"
  | "searchTasks"
  | "listTasks"
  | "updateTask"
  | "workflowArtifactSave"
>;
type OdtMcpWorkspaceSettingsService = Pick<
  WorkspaceSettingsService,
  "getLocalRepoConfig" | "listWorkspaces"
>;

/**
 * The tools that the runner runs itself, for the calling session: the browser tools and
 * `odt_publish_html`. They use the browser and the files of the machine of the runtime.
 */
export type OdtMcpRunnerToolContext = {
  browserAgentTools: Pick<BrowserService, "runAgentTool">;
  browserCallers: BrowserCallerResolver;
  sessionHtmlPreviews: SessionHtmlPreviewPublisher;
};

/** The task tools that the server runs. */
export type CreateOdtMcpToolContextInput = {
  taskWorkflows: TaskWorkflowResolver;
  workspaceWorkflows: Pick<WorkspaceWorkflowPort, "context" | "catalog">;
  /** The server part of the caller resolution: the saved owner of a caller chain. */
  savedOwners: SavedOwnerResolver;
  sessionTools: SessionTools;
  subagents?: import("./odt-mcp-bridge-subagent-tools").SubagentTools | undefined;
  taskAssetReadService: OdtMcpTaskAssetReadService;
  taskService: OdtMcpTaskService;
  workspaceSettingsService: OdtMcpWorkspaceSettingsService;
};

export type McpDelegationTools = {
  sessionTools: SessionTools;
  subagents: NonNullable<CreateOdtMcpToolContextInput["subagents"]>;
};

export const createOdtMcpToolContext = ({
  taskWorkflows,
  workspaceWorkflows,
  savedOwners,
  sessionTools,
  subagents,
  taskAssetReadService,
  taskService,
  workspaceSettingsService,
}: CreateOdtMcpToolContextInput) => {
  /** The task board of a workspace. Every task tool takes its scope from here. */
  const workspaceScopeForWorkspace = (workspaceId: string) =>
    Effect.gen(function* () {
      if (isNoProjectWorkspace(workspaceId))
        return yield* new HostValidationError({
          field: "workspaceId",
          message:
            "No project has no task board. Select a repository workspace for this task. odt_list_workspaces gives their IDs.",
        });
      const repoConfig = yield* workspaceSettingsService.getLocalRepoConfig(workspaceId);
      return { workspaceId: repoConfig.workspaceId };
    });
  const taskScopeForWorkspace = (workspaceId: string, taskId: string) =>
    Effect.gen(function* () {
      const scope = yield* workspaceScopeForWorkspace(workspaceId);
      const exactTask = yield* taskService.findTask({ ...scope, taskId: taskId.trim() });
      if (exactTask !== null) return { ...scope, task: exactTask };
      const candidates = yield* taskService.listTaskReferences(scope);
      const reference = yield* Effect.try({
        try: () => resolveTaskReference(candidates, taskId),
        catch: taskReferenceError,
      });
      const task = yield* taskService.findTask({ ...scope, taskId: reference.id });
      if (task !== null) return { ...scope, task };
      return yield* taskReferenceError(taskNotFoundError(taskId));
    });
  const taskForWorkspace = (workspaceId: string, taskId: string) =>
    taskScopeForWorkspace(workspaceId, taskId).pipe(Effect.map(({ task }) => task));

  return {
    taskWorkflows,
    workspaceWorkflows,
    savedOwners,
    sessionTools,
    subagents,
    taskAssetReadService,
    taskService,
    workspaceSettingsService,
    workspaceScopeForWorkspace,
    taskForWorkspace,
    taskScopeForWorkspace,
  };
};

export type OdtMcpToolContext = ReturnType<typeof createOdtMcpToolContext>;

/**
 * The error of a caller that the runner could not read or resolve. A caller that failed to parse
 * fails like a bad tool input; a caller without a managed session fails on its `caller` field.
 */
export const rejectedCallerError = ({ rejected }: OdtRejectedCaller) =>
  rejected.issues.length > 0
    ? new HostValidationError({ message: rejected.message, details: rejected.details })
    : new HostValidationError({
        field: "caller",
        message: rejected.message,
        details: rejected.details,
      });

/**
 * The saved root session of the caller that the runner sent with a forwarded call. The caller
 * never comes from the tool input.
 */
export const resolveRequestCaller = (
  savedOwners: SavedOwnerResolver,
  workspaceId: string,
  caller: OdtCallerChain | OdtRejectedCaller,
): Effect.Effect<RuntimeSessionOwner, ManagedCallerResolverError> =>
  "rejected" in caller
    ? Effect.fail(rejectedCallerError(caller))
    : savedOwners.resolve({ workspaceId, chain: caller });

export const isDirectCaller = (caller: NonNullable<OdtRequestCaller>, owner: RuntimeSessionOwner) =>
  !("rejected" in caller) &&
  caller.end === "root" &&
  caller.sessionChain.length === 1 &&
  caller.sessionChain[0] === owner.externalSessionId &&
  caller.runtimeKind === owner.runtimeKind;

export const resolveMutationCaller = (
  context: OdtMcpToolContext,
  caller: OdtRequestCaller,
  workspaceId: string,
) =>
  Effect.gen(function* () {
    if (caller === null) return undefined;
    const owner = yield* resolveRequestCaller(context.savedOwners, workspaceId, caller);
    if (owner.delegated)
      return yield* new HostValidationError({
        field: "caller",
        message:
          "A subagent cannot change tasks, artifacts, workflows or pull requests. Return the findings to the parent.",
      });
    return owner;
  });

/**
 * The saved root session of a managed caller. A call without a caller comes from a user client
 * and has no owner. A task session may act only on its own task.
 */
export const resolveTaskCaller = (
  context: OdtMcpToolContext,
  caller: OdtRequestCaller,
  workspaceId: string,
  taskId: string,
  action: string,
): Effect.Effect<RuntimeSessionOwner | undefined, OdtMcpBridgeError> =>
  Effect.gen(function* () {
    const owner = yield* resolveMutationCaller(context, caller, workspaceId);
    if (owner?.kind === "task" && owner.taskId !== taskId) {
      return yield* new HostValidationError({
        field: "taskId",
        message: `Managed task sessions can ${action} only for their own task.`,
      });
    }
    return owner;
  });

const taskReferenceError = (cause: unknown) =>
  new HostValidationError({
    message: cause instanceof Error ? cause.message : String(cause),
    cause,
    details: {
      operation: "odt_mcp_bridge.resolve_task_reference",
    },
  });
