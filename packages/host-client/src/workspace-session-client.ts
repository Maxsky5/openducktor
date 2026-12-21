import {
  workspaceSessionLaunchRequestSchema,
  type WorkspaceSessionLaunchRequest,
  type WorkspaceSessionExternalListInput,
  type WorkspaceSessionImportInput,
} from "@openducktor/contracts";
import {
  type WorkspaceSession,
  type WorkspaceSessionArchiveInput,
  type WorkspaceSessionArchivePreview,
  type AgentSessionModelSelection,
  type WorkspaceSessionStartResult,
  type WorkspaceSessionStartInput,
  workspaceSessionStartInputSchema,
  type WorkspaceSessionRefInput,
  type WorkspaceSessionSetDraftMcpServersInput,
  type WorkspaceSessionSetTargetBranchInput,
  type WorkspaceSessionSetPullRequestMergeActionInput,
  type WorkspaceSessionForkInput,
  type WorkspaceSessionForkResult,
  type WorkspaceSessionWorktreesListResult,
  workspaceSessionForkInputSchema,
  workspaceSessionSetDraftMcpServersInputSchema,
} from "@openducktor/contracts";
import { type BackgroundOperationInvocation, type HostCommandInvoke } from "./invoke-utils";

export class HostWorkspaceSessionClient {
  constructor(private readonly invoke: HostCommandInvoke) {}

  workspaceSessionLaunch(input: WorkspaceSessionLaunchRequest) {
    return this.invoke(
      "workspace_session_launch",
      workspaceSessionLaunchRequestSchema.parse(input),
    );
  }

  workspaceSessionExternalList(input: WorkspaceSessionExternalListInput) {
    return this.invoke("workspace_session_external_list", input);
  }
  workspaceSessionExternalRelease(input: { workspaceId: string; catalogRequestId: string }) {
    return this.invoke("workspace_session_external_release", input);
  }
  workspaceSessionImport(input: WorkspaceSessionImportInput) {
    return this.invoke("workspace_session_import", input);
  }

  workspaceSessionIdsList(workspaceId: string): Promise<string[]> {
    return this.invoke("workspace_session_ids_list", { workspaceId });
  }

  workspaceSessionListActive(workspaceId: string): Promise<WorkspaceSession[]> {
    return this.invoke("workspace_session_list_active", { workspaceId });
  }

  workspaceSessionListArchived(workspaceId: string): Promise<WorkspaceSession[]> {
    return this.invoke("workspace_session_list_archived", { workspaceId });
  }

  workspaceSessionGet(input: WorkspaceSessionRefInput): Promise<WorkspaceSession> {
    return this.invoke("workspace_session_get", input);
  }

  workspaceSessionWorktreesList(workspaceId: string): Promise<WorkspaceSessionWorktreesListResult> {
    return this.invoke("workspace_session_worktrees_list", { workspaceId });
  }

  workspaceSessionStart(input: WorkspaceSessionStartInput): Promise<WorkspaceSessionStartResult> {
    return this.invoke("workspace_session_start", workspaceSessionStartInputSchema.parse(input));
  }

  workspaceSessionFork(input: WorkspaceSessionForkInput): Promise<WorkspaceSessionForkResult> {
    return this.invoke("workspace_session_fork", workspaceSessionForkInputSchema.parse(input));
  }

  workspaceSessionSetDraftModel(
    input: WorkspaceSessionRefInput & { selectedModel: AgentSessionModelSelection },
  ): Promise<WorkspaceSession> {
    return this.invoke("workspace_session_set_draft_model", input);
  }

  workspaceSessionSetDraftMcpServers(
    input: WorkspaceSessionSetDraftMcpServersInput,
  ): Promise<WorkspaceSession> {
    return this.invoke(
      "workspace_session_set_draft_mcp_servers",
      workspaceSessionSetDraftMcpServersInputSchema.parse(input),
    );
  }

  workspaceSessionSetTargetBranch(
    input: WorkspaceSessionSetTargetBranchInput,
  ): Promise<WorkspaceSession> {
    return this.invoke("workspace_session_set_target_branch", input);
  }

  /** Needs the `session.pull_requests.v1` capability on a remote host. */
  workspaceSessionSetPullRequestMergeAction(
    input: WorkspaceSessionSetPullRequestMergeActionInput,
  ): Promise<WorkspaceSession> {
    return this.invoke("workspace_session_set_pull_request_merge_action", input);
  }

  workspaceSessionRename(
    input: WorkspaceSessionRefInput & { manualTitle: string | null },
  ): Promise<WorkspaceSession> {
    return this.invoke("workspace_session_rename", input);
  }

  workspaceSessionArchive(
    input: WorkspaceSessionArchiveInput,
    tracking?: BackgroundOperationInvocation,
  ): Promise<WorkspaceSession> {
    return this.invoke(
      "workspace_session_archive",
      { ...input, ...(tracking && { operationId: tracking.operationId }) },
      tracking,
    );
  }

  workspaceSessionArchivePreview(
    input: WorkspaceSessionRefInput,
  ): Promise<WorkspaceSessionArchivePreview> {
    return this.invoke("workspace_session_archive_preview", input);
  }

  workspaceSessionRestore(input: WorkspaceSessionRefInput): Promise<WorkspaceSession> {
    return this.invoke("workspace_session_restore", input);
  }
}
