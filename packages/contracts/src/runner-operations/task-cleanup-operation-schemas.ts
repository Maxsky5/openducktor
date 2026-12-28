import { workspaceEnvironmentSchema } from "../config-schemas";
import { z } from "zod";
import { gitTargetBranchSchema } from "../git-schemas";
import { taskRecordDataSchema } from "../task-schemas";
import { taskWorktreeSummarySchema } from "../run-schemas";
import { voidOperationResultSchema, type RunnerLinkOperationSchema } from "./runner-operation-base";

// The coarse operations of task cleanup. Each one runs a sequence of machine steps on the runner of
// the checkout in one call, so a cleanup pays a small number of round trips, not one per Git call
// or path check. The server keeps the task records, the owner decisions, and the progress. The
// server names a task worktree by its workspace and task IDs, and the runner resolves its path.

const paths = z.array(z.string());

/** The cleanups that remove worktrees. A missing machine port names the cleanup. */
const taskCleanupOperationSchema = z.enum([
  "task_close",
  "task_delete",
  "task_reset",
  "worktree_reset",
  "task_worktree_remove",
  "workspace_remove",
]);

/** An event of `taskCleanup.removeWorktrees`. */
export const taskWorktreeRemovalEventSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("gitRemoved"), worktreePath: z.string() }),
  z.object({ kind: z.literal("finished"), worktreePath: z.string(), removed: z.boolean() }),
]);

/** An event of `taskCleanup.deleteBranches`: a deleted branch, with its tip when the server asks. */
export const taskBranchDeletionEventSchema = z.object({
  name: z.string(),
  tip: z.object({ name: z.string(), oid: z.string() }).nullable(),
});
export type TaskBranchDeletionEvent = z.infer<typeof taskBranchDeletionEventSchema>;

const relatedTaskBranchSchema = z.object({
  name: z.string(),
  worktreePath: z.string().nullable(),
});

const cleanupWorktreesSchema = z.discriminatedUnion("kind", [
  /** The task worktree and the folders of the task sessions. */
  z.strictObject({ kind: z.literal("close"), sessionDirectories: paths }),
  /** The canonical task worktree and the folders of the task sessions. */
  z.strictObject({
    kind: z.literal("managed"),
    operationLabel: z.enum(["delete", "reset task"]),
    sessionDirectories: paths,
  }),
]);

/** The task of a worktree read or of a worktree path. The runner resolves the path. */
export const taskWorktreeRefSchema = z.strictObject({
  workspaceId: z.string(),
  taskId: z.string(),
});
export type TaskWorktreeRef = z.infer<typeof taskWorktreeRefSchema>;

const taskWorktreePathSchema = taskWorktreeRefSchema.extend({ worktreePath: z.string() });

const taskCleanupInspectionRequestSchema = taskWorktreeRefSchema.extend({
  checkoutRepoPath: z.string(),
  worktrees: cleanupWorktreesSchema,
  branchPrefix: z.string(),
  targetBranch: z.string(),
});
/** The request of the targets of a task cleanup. */
export type TaskCleanupInspectionRequest = z.infer<typeof taskCleanupInspectionRequestSchema>;
/** The worktrees of a cleanup that `taskCleanup.inspect` collects. */
export type TaskCleanupWorktrees = TaskCleanupInspectionRequest["worktrees"];

const taskCleanupInspectionSchema = z.object({
  repoPath: z.string(),
  worktreePaths: paths,
  relatedBranches: z.array(relatedTaskBranchSchema),
});
/** The targets of a task cleanup, as the runner read them. */
export type TaskCleanupInspection = z.infer<typeof taskCleanupInspectionSchema>;

const resetSessionsRequestSchema = z.strictObject({
  workspaceId: z.string(),
  /** The task of the canonical task worktree. */
  taskId: z.string(),
  /** The roles whose sessions the reset stops. */
  resetRoles: paths,
  /** The sessions of the task, in session order. */
  sessions: z.array(z.strictObject({ role: z.string(), workingDirectory: z.string() })),
});
/** The request of the sessions that a Reset Implementation stops. */
export type ResetSessionsRequest = z.infer<typeof resetSessionsRequestSchema>;

const removedWorktreeTargetSchema = z.strictObject({
  taskId: z.string(),
  sessionDirectories: paths,
});

const removedWorktreesRequestSchema = z.strictObject({
  workspaceId: z.string(),
  /** The canonical repository path. */
  repoPath: z.string(),
  removal: z.discriminatedUnion("kind", [
    /** The task worktrees and the session folders of all the tasks, in one list. */
    z.strictObject({ kind: z.literal("delete"), tasks: z.array(removedWorktreeTargetSchema) }),
    /** The task worktree and the session folders of each task. */
    z.strictObject({ kind: z.literal("reset_task"), tasks: z.array(removedWorktreeTargetSchema) }),
    /**
     * The task worktree and the session folders of each task. Without `readTaskWorktree`, the
     * runner does not read the task worktree, because the server has no task worktree service.
     */
    z.strictObject({
      kind: z.literal("close"),
      tasks: z.array(removedWorktreeTargetSchema.extend({ readTaskWorktree: z.boolean() })),
    }),
    /**
     * The worktrees of the reset roles of each task, without the canonical task worktree, which
     * the reset keeps.
     */
    z.strictObject({
      kind: z.literal("reset_implementation"),
      tasks: z.array(resetSessionsRequestSchema),
    }),
  ]),
});
/** The request of the worktrees that a task cleanup removes, for its preview. */
export type RemovedWorktreesRequest = z.infer<typeof removedWorktreesRequestSchema>;

const removedWorktreeSchema = z.object({
  path: z.string(),
  exists: z.boolean(),
  /** The files of a folder that Git no longer tracks. Omitted for a worktree. */
  leftoverFileCount: z.number().int().nonnegative().optional(),
});
/** A worktree that a task cleanup removes, and whether it exists. */
export type RemovedWorktree = z.infer<typeof removedWorktreeSchema>;

const resetSessionsSchema = z.object({
  /**
   * The index of each session that the reset stops, in session order: the sessions of the reset
   * roles, and the sessions that work in the canonical task worktree.
   */
  stoppedSessions: z.array(z.number().int().nonnegative()),
});
/** The sessions that a Reset Implementation stops. */
export type ResetSessions = z.infer<typeof resetSessionsSchema>;

const implementationResetRequestSchema = resetSessionsRequestSchema.extend({
  checkoutRepoPath: z.string(),
  branchPrefix: z.string(),
  /** The target fields of the task. The runner checks them when the task worktree exists. */
  task: taskRecordDataSchema.pick({ id: true, targetBranch: true, targetBranchError: true }),
  defaultTargetBranch: gitTargetBranchSchema,
});
/** The request of the targets of a Reset Implementation. */
export type ImplementationResetRequest = z.infer<typeof implementationResetRequestSchema>;

const implementationResetSchema = resetSessionsSchema.extend({
  /** The canonical repository path. */
  repoPath: z.string(),
  /** Every worktree of the reset roles, with the canonical task worktree when it exists. */
  worktreePaths: paths,
  /** The worktrees that the reset removes: each worktree except the canonical task worktree. */
  removedWorktreePaths: paths,
  /**
   * The task worktree that the reset keeps and restores, or null when it does not exist:
   * `taskWorktreePath` in the managed worktree base, and its real path `worktreePath`.
   */
  canonicalTarget: z
    .object({
      branch: z.string(),
      restoreReference: z.string(),
      worktreePath: z.string(),
      taskWorktreePath: z.string(),
    })
    .nullable(),
  /** The branches that the reset deletes, in name order. */
  branchNames: paths,
});
/** The targets of a Reset Implementation, as the runner read them. */
export type ImplementationReset = z.infer<typeof implementationResetSchema>;

const taskWorktreeRemovalSchema = z.strictObject({
  /** The workspace of the managed worktree base, which the runner resolves. */
  workspaceId: z.string(),
  repoPath: z.string(),
  worktreePaths: paths,
  force: z.boolean(),
  beforeWorktreeRemoval: paths,
  environment: workspaceEnvironmentSchema.optional(),
  operation: taskCleanupOperationSchema,
});
/** The removal of the worktrees of a task cleanup. */
export type TaskWorktreeRemoval = z.infer<typeof taskWorktreeRemovalSchema>;

const taskBranchDeletionSchema = z.strictObject({
  workspaceId: z.string(),
  repoPath: z.string(),
  branchNames: paths,
  keepTips: z.boolean(),
});
/** The deletion of the branches of a task cleanup. */
export type TaskBranchDeletion = z.infer<typeof taskBranchDeletionSchema>;

const deletedTaskBranchSchema = z.object({ name: z.string(), oid: z.string() });

const taskBranchRestoreSchema = taskWorktreeRefSchema.extend({
  repoPath: z.string(),
  branches: z.array(deletedTaskBranchSchema),
});
/** The restore of the task branches that a failed completion deleted. */
export type TaskBranchRestore = z.infer<typeof taskBranchRestoreSchema>;

/** A task branch that the restore could not restore, with the message of its failure. */
const unrestoredTaskBranchSchema = deletedTaskBranchSchema.extend({ message: z.string() });
export type UnrestoredTaskBranch = z.infer<typeof unrestoredTaskBranchSchema>;

const mergedCloseTargetRequestSchema = taskWorktreeRefSchema.extend({
  repoPath: z.string(),
  checkoutRepoPath: z.string().nullable(),
  sessionDirectories: paths,
  sourceBranch: z.string(),
});
/** The request of the worktree that a merged close removes. */
export type MergedCloseTargetRequest = z.infer<typeof mergedCloseTargetRequestSchema>;

const mergedCloseTargetSchema = z.object({
  cleanupTarget: z.string().nullable(),
  removesTarget: z.boolean(),
});
export type MergedCloseTarget = z.infer<typeof mergedCloseTargetSchema>;

const mergedCloseRemovalSchema = z.strictObject({
  workspaceId: z.string(),
  repoPath: z.string(),
  worktreePath: z.string().nullable(),
  beforeWorktreeRemoval: paths,
  environment: workspaceEnvironmentSchema.optional(),
  sourceBranch: z.string(),
  targetBranch: z.string(),
});
/** The removal of the worktree and the source branch of a merged close. */
export type MergedCloseRemoval = z.infer<typeof mergedCloseRemovalSchema>;

const worktreeOwnerPathsRequestSchema = z.strictObject({
  sourcePaths: paths,
  ownerPaths: paths,
  /** The tasks whose task worktrees are also owner paths. The runner resolves their paths. */
  taskWorktrees: z.array(taskWorktreeRefSchema),
  missingSources: z.enum(["drop", "keep"]),
});
/** The paths of a worktree owner read, before the runner resolves them. */
export type WorktreeOwnerPathsRequest = z.infer<typeof worktreeOwnerPathsRequestSchema>;

const worktreeOwnerPathsSchema = z.object({
  sourcePaths: paths,
  ownerPaths: z.array(z.tuple([z.string(), z.string()])),
  /** The task worktree of each task of `taskWorktrees`. */
  taskWorktrees: z.array(taskWorktreePathSchema),
});
/** The resolved paths of a worktree owner read. */
export type WorktreeOwnerPaths = z.infer<typeof worktreeOwnerPathsSchema>;

const taskCheckoutReadSchema = z.object({
  worktreePath: z.string(),
  branchClaims: paths,
});
/** The task worktree and the branch claims of a task, as the runner read them. */
export type TaskCheckoutRead = z.infer<typeof taskCheckoutReadSchema>;

const taskWorktreesRequestSchema = z.strictObject({
  /** The workspace whose managed worktree base the result names. */
  workspaceId: z.string(),
  tasks: z.array(taskWorktreeRefSchema),
});
/** The request of the managed worktree base of a workspace and of the task worktrees of tasks. */
export type TaskWorktreesRequest = z.infer<typeof taskWorktreesRequestSchema>;

const taskWorktreesSchema = z.object({
  managedWorktreeBase: z.string(),
  /** The task worktree of each task of `tasks`. */
  taskWorktrees: z.array(taskWorktreePathSchema),
});
/** The managed worktree base of a workspace and the task worktrees, as the runner resolved them. */
export type TaskWorktrees = z.infer<typeof taskWorktreesSchema>;

export const TASK_CLEANUP_OPERATIONS = {
  "taskCleanup.readTaskWorktrees": {
    input: taskWorktreesRequestSchema,
    result: taskWorktreesSchema,
    access: "read",
  },
  "taskCleanup.readTaskWorktree": {
    input: taskWorktreeRefSchema,
    result: taskWorktreeSummarySchema.nullable(),
    access: "read",
  },
  "taskCleanup.readTaskCheckout": {
    input: taskWorktreeRefSchema,
    result: taskCheckoutReadSchema,
    access: "read",
  },
  "taskCleanup.inspect": {
    input: taskCleanupInspectionRequestSchema,
    result: taskCleanupInspectionSchema,
    access: "read",
  },
  "taskCleanup.inspectImplementationReset": {
    input: implementationResetRequestSchema,
    result: implementationResetSchema,
    access: "read",
  },
  "taskCleanup.readResetSessions": {
    input: resetSessionsRequestSchema,
    result: resetSessionsSchema,
    access: "read",
  },
  /**
   * Lists the worktrees that a Delete, a Reset Task, a Close, or a Reset Implementation removes, in
   * removal order, with whether each one exists, for its preview.
   */
  "taskCleanup.previewRemovedWorktrees": {
    input: removedWorktreesRequestSchema,
    result: z.array(removedWorktreeSchema),
    access: "read",
  },
  /** When the caller asks for events, the runner reports each removal. */
  "taskCleanup.removeWorktrees": {
    input: taskWorktreeRemovalSchema,
    result: voidOperationResultSchema,
    event: taskWorktreeRemovalEventSchema,
  },
  "taskCleanup.restoreTaskWorktree": {
    input: z.strictObject({ worktreePath: z.string(), reference: z.string() }),
    result: z.boolean(),
  },
  /** When the caller asks for events, the runner reports each deleted branch. */
  "taskCleanup.deleteBranches": {
    input: taskBranchDeletionSchema,
    result: voidOperationResultSchema,
    event: taskBranchDeletionEventSchema,
  },
  "taskCleanup.restoreBranches": {
    input: taskBranchRestoreSchema,
    result: z.array(unrestoredTaskBranchSchema),
  },
  /**
   * Finds the worktree that a merged close removes: the newest candidate with the source branch
   * checked out, or a missing one. `removesTarget` is false for the repository checkout.
   */
  "taskCleanup.findMergedCloseTarget": {
    input: mergedCloseTargetRequestSchema,
    result: mergedCloseTargetSchema,
    access: "read",
  },
  "taskCleanup.removeMergedCloseState": {
    input: mergedCloseRemovalSchema,
    result: voidOperationResultSchema,
  },
  /**
   * Resolves the paths of a worktree owner read, so a symbolic link and its real path match.
   * `missingSources: "drop"` leaves out the source paths that do not exist. Each owner path comes
   * back with its resolved path.
   */
  "taskCleanup.resolveOwnerPaths": {
    input: worktreeOwnerPathsRequestSchema,
    result: worktreeOwnerPathsSchema,
    access: "read",
  },
} satisfies Record<string, RunnerLinkOperationSchema>;
