import {
  type WorkspaceRef,
  type WorkflowCatalog,
  type WorkspaceWorkflowContext,
  type TaskCard,
  artifactScopeSchema,
  artifactReadRequestSchema,
  artifactCreateRequestSchema,
  artifactRenameRequestSchema,
  artifactReplaceRequestSchema,
  artifactDeleteRequestSchema,
  type ArtifactScope,
  type ArtifactReadRequest,
  type ArtifactCreateRequest,
  type ArtifactRenameRequest,
  type ArtifactReplaceRequest,
  type ArtifactDeleteRequest,
  type TaskArtifactCollection,
  type ArtifactReadResult,
  type ArtifactSaveResult,
  type ArtifactDeleteResult,
  type AgentSessionIdentity,
  type AgentSessionRecord,
  type TaskAgentSessions,
  type TaskAssetDescriptionMutation,
  type TaskAssetDiscardStagedInput,
  type TaskAssetStageInput,
  type TaskAssetStageResult,
  type TaskCreateInput,
  type TaskMetadataPayload,
  type TaskStopImpact,
  type TaskStopImpactOperation,
  type TaskRemovalPreview,
  type TaskStopImpactRequest,
  type TaskUpdatePatch,
  taskAssetDescriptionMutationSchema,
  taskAssetDiscardStagedInputSchema,
  taskAssetStageInputSchema,
  taskCloseInputSchema,
  type TaskMergeStatusSnapshot,
  type TaskWorktreeCleanupImpact,
  type TaskWorktreeOwners,
  type TaskWorktreeOwnersRequest,
  type IssueItemsImportInput,
  type IssueItemsImportResult,
  type IssueItemsListInput,
  type IssueItemsListResult,
  type IssueItemGetInput,
  type IssueImageGetInput,
  type IssueImageGetResult,
  type SourceIssue,
  issueItemGetInputSchema,
  issueImageGetInputSchema,
  issueItemsImportInputSchema,
  issueItemsListInputSchema,
  taskCreateInputSchema,
  type TaskArtifactSaveResult,
  taskUpdatePatchSchema,
  sessionHtmlPreviewReadRequestSchema,
  sessionDirectoryListInputSchema,
  type SessionDirectoryListInput,
  type SessionDirectoryListResult,
  type SessionHtmlPreviewReadRequest,
  type SessionHtmlPreviewReadResult,
} from "@openducktor/contracts";
import { z } from "zod";
import type { BackgroundOperationInvocation, HostCommandInvoke } from "./invoke-utils";

/** A submit sends the event that the artifact or its verdict declares. */
export type WorkflowArtifactSaveInput = WorkspaceRef & {
  taskId: string;
  code: string;
  markdown: string;
  verdict?: string;
  submit: boolean;
};

export type WorkflowArtifactReadResult = {
  markdown: string;
  updatedAt: string | null;
  error?: string | null;
};

type TaskCreateArgs = WorkspaceRef & {
  input: TaskCreateInput;
  descriptionAssets?: TaskAssetDescriptionMutation;
};
type TaskUpdateArgs = WorkspaceRef & {
  taskId: string;
  patch: TaskUpdatePatch;
  descriptionAssets?: TaskAssetDescriptionMutation;
};

/**
 * Callers can pass a wider object, such as a workspace record, because it has every scope field.
 * The request holds only the contract fields, so the host's strict schema accepts it.
 */
const artifactScopeRequest = z.object(artifactScopeSchema.shape);
const artifactReadRequest = z.object(artifactReadRequestSchema.shape);
const artifactCreateRequest = z.object(artifactCreateRequestSchema.shape);
const artifactRenameRequest = z.object(artifactRenameRequestSchema.shape);
const artifactReplaceRequest = z.object(artifactReplaceRequestSchema.shape);
const artifactDeleteRequest = z.object(artifactDeleteRequestSchema.shape);

export class HostTaskClient {
  constructor(private readonly invokeFn: HostCommandInvoke) {}

  workflowCatalogGet(): Promise<WorkflowCatalog> {
    return this.invokeFn("workflow_catalog_get", {});
  }

  workspaceWorkflowGet(scope: WorkspaceRef): Promise<WorkspaceWorkflowContext> {
    return this.invokeFn("workspace_workflow_get", {
      workspaceId: scope.workspaceId,
      repoPath: scope.repoPath,
    });
  }

  taskArtifactsList(input: ArtifactScope): Promise<TaskArtifactCollection> {
    return this.invokeFn("task_artifacts_list", artifactScopeRequest.parse(input));
  }

  taskArtifactRead(input: ArtifactReadRequest): Promise<ArtifactReadResult> {
    return this.invokeFn("task_artifact_read", artifactReadRequest.parse(input));
  }

  sessionHtmlPreviewRead(
    input: SessionHtmlPreviewReadRequest,
  ): Promise<SessionHtmlPreviewReadResult> {
    return this.invokeFn(
      "session_html_preview_read",
      sessionHtmlPreviewReadRequestSchema.parse(input),
    );
  }

  /** Lists the root sessions of a workspace. The host needs `session.mentions.v1`. */
  sessionDirectoryList(input: SessionDirectoryListInput): Promise<SessionDirectoryListResult> {
    return this.invokeFn("session_directory_list", sessionDirectoryListInputSchema.parse(input));
  }

  taskArtifactCreate(input: ArtifactCreateRequest): Promise<ArtifactSaveResult> {
    return this.invokeFn("task_artifact_create", artifactCreateRequest.parse(input));
  }

  taskArtifactRename(input: ArtifactRenameRequest): Promise<ArtifactSaveResult> {
    return this.invokeFn("task_artifact_rename", artifactRenameRequest.parse(input));
  }

  taskArtifactReplace(input: ArtifactReplaceRequest): Promise<ArtifactSaveResult> {
    return this.invokeFn("task_artifact_replace", artifactReplaceRequest.parse(input));
  }

  taskArtifactDelete(input: ArtifactDeleteRequest): Promise<ArtifactDeleteResult> {
    return this.invokeFn("task_artifact_delete", artifactDeleteRequest.parse(input));
  }

  async tasksList(scope: WorkspaceRef, signal?: AbortSignal): Promise<TaskCard[]> {
    const args: WorkspaceRef = { workspaceId: scope.workspaceId, repoPath: scope.repoPath };
    return this.invokeFn("tasks_list", args, signal ? { signal } : undefined);
  }

  /** Read every task card, including closed tasks outside Kanban retention. */
  async tasksListAll(scope: WorkspaceRef): Promise<TaskCard[]> {
    const args: WorkspaceRef = { workspaceId: scope.workspaceId, repoPath: scope.repoPath };
    return this.invokeFn("tasks_list_all", args);
  }

  /** The IDs of all tasks of a repository, also closed tasks that the Kanban board hides. */
  async taskIdsList(scope: WorkspaceRef): Promise<string[]> {
    const args: WorkspaceRef = { workspaceId: scope.workspaceId, repoPath: scope.repoPath };
    return this.invokeFn("task_ids_list", args);
  }

  async issueItemsList(input: IssueItemsListInput): Promise<IssueItemsListResult> {
    return this.invokeFn("issue_items_list", issueItemsListInputSchema.parse(input));
  }

  async issueItemGet(input: IssueItemGetInput): Promise<SourceIssue> {
    return this.invokeFn("issue_item_get", issueItemGetInputSchema.parse(input));
  }

  async issueImageGet(input: IssueImageGetInput): Promise<IssueImageGetResult> {
    return this.invokeFn("issue_image_get", issueImageGetInputSchema.parse(input));
  }

  async issueItemsImport(input: IssueItemsImportInput): Promise<IssueItemsImportResult> {
    return this.invokeFn("issue_items_import", issueItemsImportInputSchema.parse(input));
  }

  async azureAreaPathsList(scope: WorkspaceRef): Promise<string[]> {
    return this.invokeFn("azure_area_paths_list", {
      workspaceId: scope.workspaceId,
      repoPath: scope.repoPath,
    });
  }

  async taskCreate(
    scope: WorkspaceRef,
    input: TaskCreateInput,
    descriptionAssets?: TaskAssetDescriptionMutation,
  ): Promise<TaskCard> {
    const createInput = taskCreateInputSchema.parse(input);
    const assetIntent = descriptionAssets
      ? taskAssetDescriptionMutationSchema.parse(descriptionAssets)
      : undefined;
    const args: TaskCreateArgs = {
      workspaceId: scope.workspaceId,
      repoPath: scope.repoPath,
      input: createInput,
    };
    if (assetIntent) {
      args.descriptionAssets = assetIntent;
    }
    return this.invokeFn("task_create", args);
  }

  async taskUpdate(
    scope: WorkspaceRef,
    taskId: string,
    patch: TaskUpdatePatch,
    descriptionAssets?: TaskAssetDescriptionMutation,
  ): Promise<TaskCard> {
    const updatePatch = taskUpdatePatchSchema.parse(patch);
    const assetIntent = descriptionAssets
      ? taskAssetDescriptionMutationSchema.parse(descriptionAssets)
      : undefined;
    if (assetIntent && !Object.hasOwn(updatePatch, "description")) {
      throw new Error("descriptionAssets requires a description patch.");
    }
    const args: TaskUpdateArgs = {
      workspaceId: scope.workspaceId,
      repoPath: scope.repoPath,
      taskId,
      patch: updatePatch,
    };
    if (assetIntent) {
      args.descriptionAssets = assetIntent;
    }
    return this.invokeFn("task_update", args);
  }

  async taskAssetStage(input: TaskAssetStageInput): Promise<TaskAssetStageResult> {
    return this.invokeFn("task_asset_stage", taskAssetStageInputSchema.parse(input));
  }

  async taskAssetDiscardStaged(input: TaskAssetDiscardStagedInput): Promise<void> {
    await this.invokeFn(
      "task_asset_discard_staged",
      taskAssetDiscardStagedInputSchema.parse(input),
    );
  }

  async taskDelete(
    scope: WorkspaceRef,
    taskId: string,
    tracking?: BackgroundOperationInvocation,
  ): Promise<{ ok: boolean }> {
    return this.invokeFn(
      "task_delete",
      {
        workspaceId: scope.workspaceId,
        repoPath: scope.repoPath,
        taskId,
        ...(tracking && { operationId: tracking.operationId }),
      },
      tracking,
    );
  }

  async taskClose(
    scope: WorkspaceRef,
    taskId: string,
    removeWorktree: boolean,
    tracking?: BackgroundOperationInvocation,
  ): Promise<TaskCard> {
    return this.invokeFn(
      "task_close",
      {
        ...taskCloseInputSchema.parse({
          workspaceId: scope.workspaceId,
          repoPath: scope.repoPath,
          taskId,
          removeWorktree,
        }),
        ...(tracking && { operationId: tracking.operationId }),
      },
      tracking,
    );
  }

  async taskWorktreeCleanupImpactGet(
    scope: WorkspaceRef,
    taskId: string,
  ): Promise<TaskWorktreeCleanupImpact> {
    return this.invokeFn("task_worktree_cleanup_impact_get", {
      workspaceId: scope.workspaceId,
      repoPath: scope.repoPath,
      taskId,
    });
  }

  /** The others that need a worktree that a task action removes. Only a confirmation reads them. */
  async taskWorktreeOwnersGet(input: TaskWorktreeOwnersRequest): Promise<TaskWorktreeOwners> {
    return this.invokeFn("task_worktree_owners_get", input);
  }

  /** Removes the worktree and local branches of a closed task. */
  async taskWorktreeRemove(
    scope: WorkspaceRef,
    taskId: string,
    tracking?: BackgroundOperationInvocation,
  ): Promise<void> {
    await this.invokeFn(
      "task_worktree_remove",
      {
        workspaceId: scope.workspaceId,
        repoPath: scope.repoPath,
        taskId,
        ...(tracking && { operationId: tracking.operationId }),
      },
      tracking,
    );
  }

  async taskMergeStatusGet(scope: WorkspaceRef): Promise<TaskMergeStatusSnapshot> {
    return this.invokeFn("task_merge_status_get", {
      workspaceId: scope.workspaceId,
      repoPath: scope.repoPath,
    });
  }

  /** Fetches and runs a merge detection pass for the workspace, then returns its snapshot. */
  async taskMergeStatusCheck(scope: WorkspaceRef): Promise<TaskMergeStatusSnapshot> {
    return this.invokeFn("task_merge_status_check", {
      workspaceId: scope.workspaceId,
      repoPath: scope.repoPath,
    });
  }

  async taskReset(
    scope: WorkspaceRef,
    taskId: string,
    tracking?: BackgroundOperationInvocation,
  ): Promise<TaskCard> {
    return this.invokeFn(
      "task_reset",
      {
        workspaceId: scope.workspaceId,
        repoPath: scope.repoPath,
        taskId,
        ...(tracking && { operationId: tracking.operationId }),
      },
      tracking,
    );
  }

  /** Applies a workflow event. The host runs its host effects in order, then commits the event. */
  async taskApplyEvent(
    scope: WorkspaceRef,
    taskId: string,
    eventId: string,
    tracking?: BackgroundOperationInvocation,
  ): Promise<TaskCard> {
    return this.invokeFn(
      "task_apply_event",
      {
        workspaceId: scope.workspaceId,
        repoPath: scope.repoPath,
        taskId,
        eventId,
        ...(tracking && { operationId: tracking.operationId }),
      },
      tracking,
    );
  }

  async workflowArtifactGet(
    scope: WorkspaceRef,
    taskId: string,
    code: string,
  ): Promise<WorkflowArtifactReadResult> {
    const artifact = await this.invokeFn("workflow_artifact_get", {
      workspaceId: scope.workspaceId,
      repoPath: scope.repoPath,
      taskId,
      code,
    });
    return {
      markdown: artifact.markdown,
      updatedAt: artifact.updatedAt ?? null,
      error: artifact.error ?? null,
    };
  }

  async workflowArtifactSave(input: WorkflowArtifactSaveInput): Promise<TaskArtifactSaveResult> {
    return this.invokeFn("workflow_artifact_save", { ...input });
  }

  async taskMetadataGet(scope: WorkspaceRef, taskId: string): Promise<TaskMetadataPayload> {
    return this.invokeFn("task_metadata_get", {
      workspaceId: scope.workspaceId,
      repoPath: scope.repoPath,
      taskId,
    });
  }

  async agentSessionsList(scope: WorkspaceRef, taskId: string): Promise<AgentSessionRecord[]> {
    return this.invokeFn("agent_sessions_list", {
      workspaceId: scope.workspaceId,
      repoPath: scope.repoPath,
      taskId,
    });
  }

  /** A Reset Implementation preview names the event whose `worktree.reset` effect it reads. */
  async taskStopImpactGet(
    scope: WorkspaceRef,
    taskIds: string[],
    preview: TaskRemovalPreview<TaskStopImpactOperation>,
  ): Promise<TaskStopImpact> {
    const request: TaskStopImpactRequest = {
      workspaceId: scope.workspaceId,
      repoPath: scope.repoPath,
      taskIds,
      ...preview,
    };
    return this.invokeFn("task_stop_impact_get", request);
  }

  async agentSessionsListForTasks(
    scope: WorkspaceRef,
    taskIds: string[],
  ): Promise<TaskAgentSessions[]> {
    return this.invokeFn("agent_sessions_list_for_tasks", {
      workspaceId: scope.workspaceId,
      repoPath: scope.repoPath,
      taskIds,
    });
  }

  async agentSessionDelete(
    scope: WorkspaceRef,
    taskId: string,
    identity: AgentSessionIdentity,
  ): Promise<void> {
    await this.invokeFn("agent_session_delete", {
      workspaceId: scope.workspaceId,
      repoPath: scope.repoPath,
      taskId,
      identity,
    });
  }
}
