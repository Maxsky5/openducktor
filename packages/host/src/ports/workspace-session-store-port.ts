import type {
  AgentSessionModelSelection,
  RuntimeSessionScope,
  GitTargetBranch,
  PullRequest,
  RuntimeKind,
  RuntimeProfileId,
  SessionMcpServerOverrides,
  SessionPullRequestMergeAction,
  WorkspaceSession,
  WorkspaceSessionActivity,
  WorkspaceSessionExecutionTarget,
  WorkspaceSessionFolderTarget,
} from "@openducktor/contracts";
import type { RuntimeSessionOwner } from "@openducktor/contracts/runner-link";
import type { Effect } from "effect";
import type { TaskStoreError } from "./task-repository-ports";

export type WorkspaceSessionStoreScope = { workspaceId: string };
export type WorkspaceSessionStoreRef = WorkspaceSessionStoreScope & { sessionId: string };
export type RuntimeOwnershipScope = {
  catalogRevision: number;
  workspaces: readonly WorkspaceSessionStoreScope[];
};
/** Lists the workspaces of one cross-workspace read. The read admits each one. */
type WorkspaceSessionStoreScopes = { workspaces: readonly WorkspaceSessionStoreScope[] };
type Result<A = WorkspaceSession> = Effect.Effect<A, TaskStoreError>;

export type { RuntimeSessionOwner };

export type WorkspaceRuntimeSessionOwner = RuntimeSessionOwner & { workspaceId: string };

export type RuntimeOwnerFilter = { runnerId?: string } & (
  | { runtimeKind: RuntimeKind; externalSessionIds: readonly string[] }
  | { runnerId: string; runtimeKind?: never; externalSessionIds?: never }
);

/** The saved chat columns that decide if a chat needs a worktree. */
export type WorktreeOwnershipChat = Pick<
  WorkspaceSession,
  "id" | "runtimeKind" | "externalSessionId" | "generatedTitle" | "manualTitle" | "archivedAt"
> & { workspaceId: string; workingDirectory: string; sideChatParentKey?: string };

export type RuntimeSessionMatch = WorkspaceSessionStoreScope & { session: WorkspaceSession };

/** A native conversation that an active chat or an open task owns. */
export type LiveSessionRoot = {
  runnerId: string;
  sessionScope: RuntimeSessionScope;
  runtimeKind: RuntimeKind;
  runtimeProfileId: RuntimeProfileId;
  externalSessionId: string;
  workingDirectory: string;
};

export type WorktreeOrigin = "created_for_session" | "reused";
export type WorkspaceSessionStorePort = {
  /**
   * Reads the owners of the workspace. With an ownership scope, reads the owners of every
   * workspace in it, after the read checks the scope like an ownership claim.
   */
  listRuntimeOwners(
    input: WorkspaceSessionStoreScope & {
      filter?: RuntimeOwnerFilter;
      ownershipScope?: RuntimeOwnershipScope;
    },
  ): Result<WorkspaceRuntimeSessionOwner[]>;
  importSession(
    input: WorkspaceSessionStoreScope & {
      session: WorkspaceSession;
      ownershipScope: RuntimeOwnershipScope;
    },
  ): Result<{ session: WorkspaceSession; created: boolean }>;

  get(input: WorkspaceSessionStoreRef): Result;
  /** Requires a root owner before any checkout or archive change. */
  listSideChatIds(input: WorkspaceSessionStoreRef): Result<string[]>;
  listIds(input: WorkspaceSessionStoreScope): Result<string[]>;
  listActive(input: WorkspaceSessionStoreScope): Result<WorkspaceSession[]>;
  /** Reads all saved chats without an archive limit. Allows closed workspaces and unavailable roots. */
  listForWorktreeOwnership(
    input: WorkspaceSessionStoreScopes & { runnerId?: string | undefined },
  ): Result<WorktreeOwnershipChat[]>;
  /** Reads the native conversations of active chats and open tasks. */
  listLiveSessionRoots(input: WorkspaceSessionStoreScopes): Result<LiveSessionRoot[]>;
  listArchived(input: WorkspaceSessionStoreScope): Result<WorkspaceSession[]>;
  /** Reads the saved chats of one native conversation, at most one in each workspace. */
  findByRuntimeSession(
    input: WorkspaceSessionStoreScopes & {
      runnerId: string;
      runtimeKind: RuntimeKind;
      externalSessionId: string;
    },
  ): Result<RuntimeSessionMatch[]>;
  create(
    input: WorkspaceSessionStoreScope & {
      session: WorkspaceSession;
      ownershipScope?: RuntimeOwnershipScope;
      worktreeOrigin?: WorktreeOrigin;
    },
  ): Result;
  bindRuntimeSession(
    input: WorkspaceSessionStoreRef & {
      externalSessionId: string;
      ownershipScope: RuntimeOwnershipScope;
    },
  ): Result;
  /** Makes a session unstarted again. The caller released `externalSessionId`, which got no message. */
  unbindRuntimeSession(input: WorkspaceSessionStoreRef & { externalSessionId: string }): Result;
  setExecutionTarget(
    input: WorkspaceSessionStoreRef & { executionTarget: WorkspaceSessionExecutionTarget },
  ): Result;
  /** Saves the state of a session folder on each record that uses it, also on archived records. */
  setSessionFolderState(
    input: Omit<WorkspaceSessionFolderTarget, "kind"> & { runnerId: string },
  ): Result<void>;
  rename(input: WorkspaceSessionStoreRef & { manualTitle: string | null }): Result;
  /**
   * Writes a manual title that an Operation already persisted. The value came from the
   * store, so it can exceed the manual title input limit. Use it to restore a title.
   */
  setPersistedTitle(input: WorkspaceSessionStoreRef & { manualTitle: string | null }): Result;
  archive(
    input: WorkspaceSessionStoreRef & {
      archivedAt: number;
      executionTarget?: WorkspaceSessionExecutionTarget;
    },
  ): Result;
  restore(
    input: WorkspaceSessionStoreRef & {
      worktreeOrigin?: WorktreeOrigin;
      executionTarget?: WorkspaceSessionExecutionTarget;
      /** Saves a new merge action in the same write. */
      pullRequestMergeAction?: SessionPullRequestMergeAction;
    },
  ): Result;
  setPullRequest(input: WorkspaceSessionStoreRef & { pullRequest: PullRequest }): Result;
  /** Null: the global setting. */
  setPullRequestMergeAction(
    input: WorkspaceSessionStoreRef & {
      pullRequestMergeAction: SessionPullRequestMergeAction | null;
    },
  ): Result;
  setTargetBranch(input: WorkspaceSessionStoreRef & { targetBranch: GitTargetBranch }): Result;
  setSelectedModel(
    input: WorkspaceSessionStoreRef & { selectedModel: AgentSessionModelSelection },
  ): Result;
  setMcpServerOverrides(
    input: WorkspaceSessionStoreRef & { mcpServerOverrides: SessionMcpServerOverrides | null },
  ): Result;
  setGeneratedTitle(input: WorkspaceSessionStoreRef & { generatedTitle: string }): Result;
  recordAcceptedMessage(
    input: WorkspaceSessionStoreRef & {
      generatedTitle: string | null;
      occurredAt: number;
      selectedModel?: AgentSessionModelSelection;
    },
  ): Result;
  recordActivity(input: WorkspaceSessionStoreRef & { activity: WorkspaceSessionActivity }): Result;
};
