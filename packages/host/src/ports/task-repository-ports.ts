import type { QueueWrite } from "./session-message-queue-store-port";
import type {
  AgentSessionIdentity,
  AgentSessionRecord,
  DirectMergeRecord,
  PullRequest,
  RepoStoreHealth,
  TaskAgentSessions,
  TaskArtifact,
  TaskAssetDescriptionMutation,
  TaskCard,
  TaskRecordData,
  TaskCreateInput,
  TaskMetadataArtifact,
  TaskMetadataPayload,
  TaskUpdatePatch,
} from "@openducktor/contracts";
import type { Effect, Result } from "effect";
import type {
  HostDependencyErrorAggregate,
  HostInvariantErrorAggregate,
  HostOperationErrorAggregate,
  HostPathAccessErrorAggregate,
  HostPathNotFoundErrorAggregate,
  HostResourceErrorAggregate,
  HostValidationErrorAggregate,
  SettingsFileError,
} from "../effect/host-errors";
import type { TaskAssetError } from "../effect/task-asset-error";
import type { RuntimeOwnershipScope } from "./workspace-session-store-port";
import type { TaskWorkflowAssignment } from "./task-workflow-port";
import type { TransitionCause } from "@openducktor/workflows";

export type TaskStoreError =
  | TaskAssetError
  | HostDependencyErrorAggregate
  | HostInvariantErrorAggregate
  | HostOperationErrorAggregate
  | HostPathAccessErrorAggregate
  | HostPathNotFoundErrorAggregate
  | HostResourceErrorAggregate
  | HostValidationErrorAggregate
  | SettingsFileError;

export type TaskStoreListTasksInput = {
  workspaceId: string;
  repoPath: string;
  doneVisibleDays?: number;
  /** Read these tasks for a committed change event. */
  taskIds?: readonly string[];
};
type PullRequestSyncCandidate = {
  id: string;
  pullRequest: PullRequest;
  status: string;
  /** Null follows the global setting. */
  removeWorktreeOnClose: boolean | null;
};
export type TaskMergeCandidate = Pick<
  TaskRecord,
  "id" | "status" | "targetBranch" | "targetBranchError"
> & {
  /** The exact local branches that the worktree setup of the task created. */
  readonly branchClaims: readonly string[];
};
export type TaskReference = Pick<TaskCard, "id" | "title">;
/**
 * A stored task with its workflow assignment. The response drops the assignment and adds the
 * workflow reference, steps, actions, and role states.
 */
export type TaskRecord = TaskRecordData & TaskWorkflowAssignment;
export type TaskSearchInput = {
  workspaceId: string;
  repoPath: string;
  priority?: number | undefined;
  issueType?: string | undefined;
  status?: string | undefined;
  title?: string | undefined;
  tags?: readonly string[] | undefined;
  limit: number;
};
export type TaskReader = {
  /** The tasks in a state whose workflow declares `mergeDetection`. */
  listMergeCandidates(input: {
    workspaceId: string;
    repoPath: string;
  }): Effect.Effect<TaskMergeCandidate[], TaskStoreError>;
  searchTasks(
    input: TaskSearchInput,
  ): Effect.Effect<{ tasks: TaskRecord[]; totalCount: number }, TaskStoreError>;
  findTask(input: {
    workspaceId: string;
    repoPath: string;
    taskId: string;
  }): Effect.Effect<TaskRecord | null, TaskStoreError>;
  /** Read IDs and titles in listTasks order without loading cards. */
  listTaskReferences(input: {
    workspaceId: string;
    repoPath: string;
  }): Effect.Effect<TaskReference[], TaskStoreError>;
  getTask(input: {
    workspaceId: string;
    repoPath: string;
    taskId: string;
  }): Effect.Effect<TaskRecord, TaskStoreError>;
  getTaskMetadata(input: {
    workspaceId: string;
    repoPath: string;
    taskId: string;
  }): Effect.Effect<TaskMetadataPayload, TaskStoreError>;
  getTaskDelivery(input: {
    workspaceId: string;
    repoPath: string;
    taskId: string;
  }): Effect.Effect<Pick<TaskMetadataPayload, "directMerge" | "pullRequest">, TaskStoreError>;
  /** Read every task ID in listTasks order, including all closed tasks. */
  listTaskIds(input: {
    workspaceId: string;
    repoPath: string;
  }): Effect.Effect<string[], TaskStoreError>;
  listTasks(input: TaskStoreListTasksInput): Effect.Effect<TaskRecord[], TaskStoreError>;
};
export type DecideTaskTransition<E> = (
  current: TaskRecord,
) => Result.Result<{ status: string; workflowId: string; cause?: TransitionCause }, E>;

export type AtomicTaskTransition<E> = {
  workspaceId: string;
  repoPath: string;
  taskId: string;
  decide: DecideTaskTransition<E>;
  enqueueMessage?: QueueWrite;
};
export type AtomicWorkflowArtifactWrite<E> = WorkflowArtifactWrite & {
  decide: DecideTaskTransition<E>;
};

type TaskWriter = {
  createTask(input: {
    workspaceId: string;
    repoPath: string;
    task: TaskCreateInput;
    /** The workflow that the new task follows. */
    workflow: TaskWorkflowAssignment;
    /** The initial state of the task workflow. */
    status: string;
    descriptionAssets?: TaskAssetDescriptionMutation;
  }): Effect.Effect<TaskRecord, TaskStoreError>;
  deleteTask(input: {
    workspaceId: string;
    repoPath: string;
    taskId: string;
  }): Effect.Effect<boolean, TaskStoreError>;
  transitionTask<E>(input: AtomicTaskTransition<E>): Effect.Effect<TaskRecord, TaskStoreError | E>;
  updateTask(input: {
    workspaceId: string;
    repoPath: string;
    taskId: string;
    patch: TaskUpdatePatch;
    descriptionAssets?: TaskAssetDescriptionMutation;
  }): Effect.Effect<TaskRecord, TaskStoreError>;
};
type WorkflowArtifactRepository = {
  getWorkflowArtifact(input: {
    workspaceId: string;
    repoPath: string;
    taskId: string;
    code: string;
  }): Effect.Effect<TaskMetadataArtifact, TaskStoreError>;
  /** Deletes every revision of these workflow artifacts. */
  clearWorkflowArtifacts(input: {
    workspaceId: string;
    repoPath: string;
    taskId: string;
    codes: readonly string[];
  }): Effect.Effect<boolean, TaskStoreError>;
  clearTaskArtifacts(input: {
    workspaceId: string;
    repoPath: string;
    taskId: string;
  }): Effect.Effect<boolean, TaskStoreError>;
  /** Saves a new revision. A status commits in the same transaction. */
  saveWorkflowArtifact<E>(
    input: AtomicWorkflowArtifactWrite<E>,
  ): Effect.Effect<WorkflowArtifactSaveResult, TaskStoreError | E>;
};
export type WorkflowArtifactWrite = {
  workspaceId: string;
  repoPath: string;
  taskId: string;
  code: string;
  markdown: string;
  /** The command that saves the artifact, such as `odt_set_task_artifact`. */
  sourceTool: string;
  /** The role of the acting session, or `user`. */
  updatedBy: string;
  verdict?: string;
};
export type WorkflowArtifactSaveResult = { task: TaskRecord; artifact: TaskMetadataArtifact };
export type ArtifactStoreScope = { workspaceId: string; repoPath: string; taskId: string };
export type ArtifactStoreReference = ArtifactStoreScope & { artifactId: string };
export type ArtifactStoreContent = {
  content: Uint8Array;
  fileName: string;
  mediaType: string;
};
export type StoredArtifactContent = {
  artifact: TaskArtifact;
  content: Uint8Array;
};
type TaskArtifactRepository = {
  listArtifacts(input: ArtifactStoreScope): Effect.Effect<TaskArtifact[], TaskStoreError>;
  readArtifact(
    input: ArtifactStoreReference,
  ): Effect.Effect<StoredArtifactContent | null, TaskStoreError>;
  createArtifact(
    input: ArtifactStoreScope & ArtifactStoreContent & { name: string; code?: string | undefined },
  ): Effect.Effect<TaskArtifact, TaskStoreError>;
  renameArtifact(
    input: ArtifactStoreReference & { name: string },
  ): Effect.Effect<TaskArtifact, TaskStoreError>;
  replaceArtifact(
    input: ArtifactStoreReference & ArtifactStoreContent & { name?: string | undefined },
  ): Effect.Effect<TaskArtifact, TaskStoreError>;
  deleteArtifact(input: ArtifactStoreReference): Effect.Effect<boolean, TaskStoreError>;
};
export type AgentSessionRepository = {
  recordAgentSessionActivity(input: {
    workspaceId: string;
    repoPath: string;
    identity: AgentSessionIdentity;
    occurredAt: number;
  }): Effect.Effect<(TaskAgentSessions & { workspaceId: string }) | null, TaskStoreError>;
  listAgentSessionsForTasks(input: {
    workspaceId: string;
    repoPath: string;
    taskIds: string[];
  }): Effect.Effect<TaskAgentSessions[], TaskStoreError>;
  clearAgentSessionsByRoles(input: {
    workspaceId: string;
    repoPath: string;
    taskId: string;
    roles: string[];
  }): Effect.Effect<boolean, TaskStoreError>;
  upsertAgentSession(input: {
    workspaceId: string;
    repoPath: string;
    taskId: string;
    session: AgentSessionRecord;
    ownershipScope?: RuntimeOwnershipScope;
  }): Effect.Effect<boolean, TaskStoreError>;
  updateAgentSessionModel(input: {
    workspaceId: string;
    repoPath: string;
    taskId: string;
    identity: AgentSessionIdentity;
    selectedModel: AgentSessionRecord["selectedModel"];
  }): Effect.Effect<boolean, TaskStoreError>;
  deleteAgentSession(input: {
    workspaceId: string;
    repoPath: string;
    taskId: string;
    identity: AgentSessionIdentity;
  }): Effect.Effect<boolean, TaskStoreError>;
};
type PullRequestRepository = {
  listPullRequestSyncCandidates(input: {
    workspaceId: string;
    repoPath: string;
  }): Effect.Effect<PullRequestSyncCandidate[], TaskStoreError>;
  setPullRequest(input: {
    workspaceId: string;
    repoPath: string;
    taskId: string;
    pullRequest: PullRequest | null;
  }): Effect.Effect<boolean, TaskStoreError>;
};
type DirectMergeRepository = {
  /** Read the IDs of the tasks that have a recorded direct merge, without loading metadata. */
  listDirectMergeTaskIds(input: {
    workspaceId: string;
    repoPath: string;
  }): Effect.Effect<string[], TaskStoreError>;
  setDirectMerge(input: {
    workspaceId: string;
    repoPath: string;
    taskId: string;
    directMerge: DirectMergeRecord | null;
  }): Effect.Effect<boolean, TaskStoreError>;
};
/** A task and the exact local branches that its worktree setup created. */
export type TaskBranchClaims = {
  readonly taskId: string;
  readonly branchClaims: readonly string[];
};
/** The exact local branches that the worktree setup of each task created. */
type TaskBranchClaimRepository = {
  /**
   * Records that each task owns its branch. A branch has one owner: a new claim of a name takes it
   * from the task that claimed it before, because Git created the branch again after the earlier
   * branch of that name was deleted.
   */
  claimTaskBranches(input: {
    workspaceId: string;
    repoPath: string;
    claims: readonly { readonly taskId: string; readonly branchName: string }[];
  }): Effect.Effect<void, TaskStoreError>;
  /** Removes the claims of branches that OpenDucktor deleted, for every task of the workspace. */
  releaseTaskBranchClaims(input: {
    workspaceId: string;
    repoPath: string;
    branchNames: readonly string[];
  }): Effect.Effect<void, TaskStoreError>;
  /** The claimed branches of one task. */
  readTaskBranchClaims(input: {
    workspaceId: string;
    repoPath: string;
    taskId: string;
  }): Effect.Effect<readonly string[], TaskStoreError>;
  /** Every task of the workspace, closed tasks too, in `listTaskIds` order, with its claims. */
  listTaskBranchClaims(input: {
    workspaceId: string;
    repoPath: string;
  }): Effect.Effect<TaskBranchClaims[], TaskStoreError>;
};
export type RepoStoreDiagnostics = {
  diagnoseRepoStore(input: {
    workspaceId: string;
    repoPath: string;
    prepare?: boolean;
  }): Effect.Effect<RepoStoreHealth, TaskStoreError>;
};
/** A task and the working directories of its sessions. */
export type TaskWorktreeDirectories = TaskBranchClaims & {
  title: string;
  /** Trimmed, with empty directories left out. */
  sessionDirectories: string[];
};

/** Reads the tasks that can own a worktree, also in a closed workspace. */
export type TaskOwnershipReader = {
  /** Reads every task, open or closed, with administrative access for workspace removal. */
  listTaskDirectoriesForWorktreeOwnership(input: {
    workspaces: readonly { workspaceId: string; repoPath: string }[];
  }): Effect.Effect<(TaskWorktreeDirectories & { workspaceId: string })[], TaskStoreError>;
  listOpenTasksForWorktreeOwnership(input: {
    workspaces: readonly { workspaceId: string; repoPath: string }[];
  }): Effect.Effect<(TaskWorktreeDirectories & { workspaceId: string })[], TaskStoreError>;
};

export type TaskStorePort = AgentSessionRepository &
  TaskArtifactRepository &
  DirectMergeRepository &
  TaskBranchClaimRepository &
  PullRequestRepository &
  RepoStoreDiagnostics &
  TaskReader &
  TaskWriter &
  WorkflowArtifactRepository;
