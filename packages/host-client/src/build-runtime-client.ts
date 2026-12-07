import {
  type WorkspaceRef,
  repoPullRequestSyncRequestSchema,
  type RepoPullRequestSyncResponse,
  taskDirectMergeCompleteIntentSchema,
  type TaskDirectMergeCompleteIntent,
} from "@openducktor/contracts";
import {
  type HostRuntimeSnapshot,
  type RuntimeLifecycleImpact,
  type RuntimeRestartResult,
  type AgentSessionStopTarget,
  agentSessionStopTargetSchema,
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

const taskStoreCheck = async (
  invokeFn: HostCommandInvoke,
  scope: WorkspaceRef,
  options?: InvokeOptions,
): Promise<TaskStoreCheck> => {
  return invokeFn(
    "task_store_check",
    { workspaceId: scope.workspaceId, repoPath: scope.repoPath },
    options,
  );
};

const runtimeDefinitionsList = async (
  invokeFn: HostCommandInvoke,
): Promise<RuntimeDescriptor[]> => {
  return invokeFn("runtime_definitions_list", {});
};

const runtimeExecutablesCheck = async (
  invokeFn: HostCommandInvoke,
  input: RuntimeExecutableCheckInput,
): Promise<RuntimeExecutableCheck> => {
  const parsedInput = runtimeExecutableCheckInputSchema.parse(input);
  return invokeFn("runtime_executables_check", parsedInput);
};

const taskWorktreeGet = async (
  invokeFn: HostCommandInvoke,
  scope: WorkspaceRef,
  taskId: string,
): Promise<TaskWorktreeSummary | null> => {
  return invokeFn("task_worktree_get", {
    workspaceId: scope.workspaceId,
    repoPath: scope.repoPath,
    taskId,
  });
};

const runtimeStatus = async (invokeFn: HostCommandInvoke): Promise<HostRuntimeSnapshot> => {
  return invokeFn("runtime_status", {});
};

const runtimeRestartImpact = async (
  invokeFn: HostCommandInvoke,
  runtimeKind: RuntimeKind,
  runtimeProfileId?: RuntimeProfileId,
): Promise<RuntimeLifecycleImpact> => {
  return invokeFn("runtime_restart_impact", {
    runtimeKind,
    ...(runtimeProfileId && { runtimeProfileId }),
  });
};

const runtimeRestart = async (
  invokeFn: HostCommandInvoke,
  runtimeKind: RuntimeKind,
  confirmation: string,
  runtimeProfileId?: RuntimeProfileId,
): Promise<RuntimeRestartResult> => {
  return invokeFn("runtime_restart", {
    runtimeKind,
    confirmation,
    ...(runtimeProfileId && { runtimeProfileId }),
  });
};

const taskApprovalContextGet = async (
  invokeFn: HostCommandInvoke,
  scope: WorkspaceRef,
  taskId: string,
): Promise<TaskApprovalContextLoadResult> => {
  return invokeFn("task_approval_context_get", {
    workspaceId: scope.workspaceId,
    repoPath: scope.repoPath,
    taskId,
  });
};

const taskDirectMerge = async (
  invokeFn: HostCommandInvoke,
  scope: WorkspaceRef,
  taskId: string,
  input: TaskDirectMergeInput,
): Promise<TaskDirectMergeResult> => {
  const parsedInput = taskDirectMergeInputSchema.parse(input);
  return invokeFn("task_direct_merge", {
    workspaceId: scope.workspaceId,
    repoPath: scope.repoPath,
    taskId,
    input: parsedInput,
  });
};

const taskDirectMergeComplete = async (
  invokeFn: HostCommandInvoke,
  scope: WorkspaceRef,
  taskId: string,
  removeWorktree: boolean,
  publicationConsent?: TaskDirectMergeCompleteIntent["publicationConsent"],
): Promise<TaskCard> => {
  return invokeFn(
    "task_direct_merge_complete",
    taskDirectMergeCompleteIntentSchema.parse({
      workspaceId: scope.workspaceId,
      repoPath: scope.repoPath,
      taskId,
      removeWorktree,
      publicationConsent,
    }),
  );
};

const taskPullRequestUpsert = async (
  invokeFn: HostCommandInvoke,
  scope: WorkspaceRef,
  taskId: string,
  title: string,
  body: string,
) => {
  return invokeFn("task_pull_request_upsert", {
    workspaceId: scope.workspaceId,
    repoPath: scope.repoPath,
    taskId,
    input: { title, body },
  });
};

const taskPullRequestUnlink = async (
  invokeFn: HostCommandInvoke,
  scope: WorkspaceRef,
  taskId: string,
): Promise<{ ok: boolean }> => {
  const payload = await invokeFn("task_pull_request_unlink", {
    workspaceId: scope.workspaceId,
    repoPath: scope.repoPath,
    taskId,
  });
  return { ok: payload };
};

const taskPullRequestDetect = async (
  invokeFn: HostCommandInvoke,
  scope: WorkspaceRef,
  taskId: string,
) => {
  return invokeFn("task_pull_request_detect", {
    workspaceId: scope.workspaceId,
    repoPath: scope.repoPath,
    taskId,
  });
};

const taskPullRequestLinkMerged = async (
  invokeFn: HostCommandInvoke,
  scope: WorkspaceRef,
  taskId: string,
  pullRequest: PullRequest,
  removeWorktree: boolean,
  tracking?: BackgroundOperationInvocation,
) => {
  return invokeFn(
    "task_pull_request_link_merged",
    {
      workspaceId: scope.workspaceId,
      repoPath: scope.repoPath,
      taskId,
      pullRequest,
      removeWorktree,
      ...(tracking && { operationId: tracking.operationId }),
    },
    tracking,
  );
};

const repoPullRequestSync = async (
  invokeFn: HostCommandInvoke,
  scope: WorkspaceRef,
): Promise<RepoPullRequestSyncResponse> => {
  return invokeFn(
    "repo_pull_request_sync",
    repoPullRequestSyncRequestSchema.parse({
      workspaceId: scope.workspaceId,
      repoPath: scope.repoPath,
    }),
  );
};

const agentSessionStop = async (
  invokeFn: HostCommandInvoke,
  target: AgentSessionStopTarget,
): Promise<{ ok: boolean }> => {
  return invokeFn("agent_session_stop", { request: agentSessionStopTargetSchema.parse(target) });
};

export class HostAgentClient {
  constructor(private readonly invokeFn: HostCommandInvoke) {}

  async pathCheck(force = false, options?: InvokeOptions): Promise<PathCheck> {
    const invoke = this.invokeFn;
    return invoke("path_check", { force }, options);
  }

  async gitCheck(options?: InvokeOptions): Promise<GitCheck> {
    const invoke = this.invokeFn;
    return invoke("git_check", {}, options);
  }

  async taskStoreCheck(scope: WorkspaceRef, options?: InvokeOptions): Promise<TaskStoreCheck> {
    return taskStoreCheck(this.invokeFn, scope, options);
  }

  async runtimeDefinitionsList(): Promise<RuntimeDescriptor[]> {
    return runtimeDefinitionsList(this.invokeFn);
  }

  async runtimeExecutablesCheck(
    input: RuntimeExecutableCheckInput,
  ): Promise<RuntimeExecutableCheck> {
    return runtimeExecutablesCheck(this.invokeFn, input);
  }

  async taskWorktreeGet(scope: WorkspaceRef, taskId: string): Promise<TaskWorktreeSummary | null> {
    return taskWorktreeGet(this.invokeFn, scope, taskId);
  }

  async runtimeStatus(): Promise<HostRuntimeSnapshot> {
    return runtimeStatus(this.invokeFn);
  }

  async runtimeRestartImpact(
    runtimeKind: RuntimeKind,
    runtimeProfileId?: RuntimeProfileId,
  ): Promise<RuntimeLifecycleImpact> {
    return runtimeRestartImpact(this.invokeFn, runtimeKind, runtimeProfileId);
  }

  async runtimeRestart(
    runtimeKind: RuntimeKind,
    confirmation: string,
    runtimeProfileId?: RuntimeProfileId,
  ): Promise<RuntimeRestartResult> {
    return runtimeRestart(this.invokeFn, runtimeKind, confirmation, runtimeProfileId);
  }

  async taskApprovalContextGet(
    scope: WorkspaceRef,
    taskId: string,
  ): Promise<TaskApprovalContextLoadResult> {
    return taskApprovalContextGet(this.invokeFn, scope, taskId);
  }

  async taskDirectMerge(
    scope: WorkspaceRef,
    taskId: string,
    input: TaskDirectMergeInput,
  ): Promise<TaskDirectMergeResult> {
    return taskDirectMerge(this.invokeFn, scope, taskId, input);
  }

  async taskDirectMergeComplete(
    scope: WorkspaceRef,
    taskId: string,
    removeWorktree: boolean,
    publicationConsent?: TaskDirectMergeCompleteIntent["publicationConsent"],
  ): Promise<TaskCard> {
    return taskDirectMergeComplete(
      this.invokeFn,
      scope,
      taskId,
      removeWorktree,
      publicationConsent,
    );
  }

  async taskPullRequestUpsert(scope: WorkspaceRef, taskId: string, title: string, body: string) {
    return taskPullRequestUpsert(this.invokeFn, scope, taskId, title, body);
  }

  async taskPullRequestUnlink(scope: WorkspaceRef, taskId: string): Promise<{ ok: boolean }> {
    return taskPullRequestUnlink(this.invokeFn, scope, taskId);
  }

  async taskPullRequestDetect(scope: WorkspaceRef, taskId: string) {
    return taskPullRequestDetect(this.invokeFn, scope, taskId);
  }

  async taskPullRequestLinkMerged(
    scope: WorkspaceRef,
    taskId: string,
    pullRequest: PullRequest,
    removeWorktree: boolean,
    tracking?: BackgroundOperationInvocation,
  ) {
    return taskPullRequestLinkMerged(
      this.invokeFn,
      scope,
      taskId,
      pullRequest,
      removeWorktree,
      tracking,
    );
  }

  async repoPullRequestSync(scope: WorkspaceRef): Promise<RepoPullRequestSyncResponse> {
    return repoPullRequestSync(this.invokeFn, scope);
  }

  async agentSessionStop(target: AgentSessionStopTarget): Promise<{ ok: boolean }> {
    return agentSessionStop(this.invokeFn, target);
  }
}
