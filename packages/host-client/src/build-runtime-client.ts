import {
  type RunnerId,
  type WorkspaceRef,
  repoPullRequestSyncRequestSchema,
  type RepoPullRequestSyncResponse,
  taskDirectMergeCompleteIntentSchema,
  type TaskDirectMergeCompleteIntent,
  type HostRuntimeSnapshot,
  type RuntimeLifecycleImpact,
  type RuntimeRestartResult,
  type PullRequest,
  type GitCheck,
  type PathCheck,
  type RuntimeDescriptor,
  type RuntimeExecutableCheck,
  type RuntimeExecutableCheckInput,
  type RuntimeKind,
  type RuntimeProfileId,
  runtimeExecutableCheckInputSchema,
  type TaskApprovalContextLoadResult,
  type TaskDirectMergeInput,
  type TaskDirectMergeResult,
  type TaskStoreCheck,
  type TaskWorktreeSummary,
  taskDirectMergeInputSchema,
  type TaskCard,
} from "@openducktor/contracts";
import type {
  BackgroundOperationInvocation,
  HostCommandInvoke,
  InvokeOptions,
} from "./invoke-utils";

export class HostAgentClient {
  constructor(private readonly invokeFn: HostCommandInvoke) {}

  async pathCheck(runnerId: RunnerId, force = false, options?: InvokeOptions): Promise<PathCheck> {
    return this.invokeFn("path_check", { runnerId, force }, options);
  }

  async gitCheck(runnerId: RunnerId, options?: InvokeOptions): Promise<GitCheck> {
    return this.invokeFn("git_check", { runnerId }, options);
  }

  async taskStoreCheck(scope: WorkspaceRef, options?: InvokeOptions): Promise<TaskStoreCheck> {
    return this.invokeFn("task_store_check", { workspaceId: scope.workspaceId }, options);
  }

  async runtimeDefinitionsList(): Promise<RuntimeDescriptor[]> {
    return this.invokeFn("runtime_definitions_list", {});
  }

  async runtimeExecutablesCheck(
    input: RuntimeExecutableCheckInput,
  ): Promise<RuntimeExecutableCheck> {
    return this.invokeFn(
      "runtime_executables_check",
      runtimeExecutableCheckInputSchema.parse(input),
    );
  }

  async taskWorktreeGet(scope: WorkspaceRef, taskId: string): Promise<TaskWorktreeSummary | null> {
    return this.invokeFn("task_worktree_get", {
      workspaceId: scope.workspaceId,
      taskId,
    });
  }

  async runtimeStatus(runnerId: RunnerId): Promise<HostRuntimeSnapshot> {
    return this.invokeFn("runtime_status", { runnerId });
  }

  async runtimeRestartImpact(
    runnerId: RunnerId,
    runtimeKind: RuntimeKind,
    runtimeProfileId?: RuntimeProfileId,
  ): Promise<RuntimeLifecycleImpact> {
    return this.invokeFn("runtime_restart_impact", {
      runnerId,
      runtimeKind,
      ...(runtimeProfileId && { runtimeProfileId }),
    });
  }

  async runtimeRestart(
    runnerId: RunnerId,
    runtimeKind: RuntimeKind,
    confirmation: string,
    runtimeProfileId?: RuntimeProfileId,
  ): Promise<RuntimeRestartResult> {
    return this.invokeFn("runtime_restart", {
      runnerId,
      runtimeKind,
      confirmation,
      ...(runtimeProfileId && { runtimeProfileId }),
    });
  }

  async taskApprovalContextGet(
    scope: WorkspaceRef,
    taskId: string,
  ): Promise<TaskApprovalContextLoadResult> {
    return this.invokeFn("task_approval_context_get", {
      workspaceId: scope.workspaceId,
      taskId,
    });
  }

  async taskDirectMerge(
    scope: WorkspaceRef,
    taskId: string,
    input: TaskDirectMergeInput,
  ): Promise<TaskDirectMergeResult> {
    const parsedInput = taskDirectMergeInputSchema.parse(input);
    return this.invokeFn("task_direct_merge", {
      workspaceId: scope.workspaceId,
      taskId,
      input: parsedInput,
    });
  }

  async taskDirectMergeComplete(
    scope: WorkspaceRef,
    taskId: string,
    removeWorktree: boolean,
    publicationConsent?: TaskDirectMergeCompleteIntent["publicationConsent"],
  ): Promise<TaskCard> {
    return this.invokeFn(
      "task_direct_merge_complete",
      taskDirectMergeCompleteIntentSchema.parse({
        workspaceId: scope.workspaceId,
        taskId,
        removeWorktree,
        publicationConsent,
      }),
    );
  }

  async taskPullRequestUpsert(scope: WorkspaceRef, taskId: string, title: string, body: string) {
    return this.invokeFn("task_pull_request_upsert", {
      workspaceId: scope.workspaceId,
      taskId,
      input: { title, body },
    });
  }

  async taskPullRequestUnlink(scope: WorkspaceRef, taskId: string): Promise<{ ok: boolean }> {
    const payload = await this.invokeFn("task_pull_request_unlink", {
      workspaceId: scope.workspaceId,
      taskId,
    });
    return { ok: payload };
  }

  async taskPullRequestDetect(scope: WorkspaceRef, taskId: string) {
    return this.invokeFn("task_pull_request_detect", {
      workspaceId: scope.workspaceId,
      taskId,
    });
  }

  async taskPullRequestLinkMerged(
    scope: WorkspaceRef,
    taskId: string,
    pullRequest: PullRequest,
    removeWorktree: boolean,
    tracking?: BackgroundOperationInvocation,
  ) {
    return this.invokeFn(
      "task_pull_request_link_merged",
      {
        workspaceId: scope.workspaceId,
        taskId,
        pullRequest,
        removeWorktree,
        ...(tracking && { operationId: tracking.operationId }),
      },
      tracking,
    );
  }

  async repoPullRequestSync(scope: WorkspaceRef): Promise<RepoPullRequestSyncResponse> {
    return this.invokeFn(
      "repo_pull_request_sync",
      repoPullRequestSyncRequestSchema.parse({
        workspaceId: scope.workspaceId,
      }),
    );
  }
}
