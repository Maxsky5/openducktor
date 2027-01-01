import { z } from "zod";
import {
  directMergeRecordSchema,
  gitTargetBranchSchema,
  taskDirectMergeCompleteIntentSchema,
} from "../git-schemas";
import { taskMergeStatusSchema } from "../task-merge-status-schemas";
import { GIT_OPERATIONS, gitPublicationProgressSchema } from "./git-operation-schemas";
import { voidOperationResultSchema, type RunnerLinkOperationSchema } from "./runner-operation-base";

// The coarse Git steps of task commands. Each operation runs a sequence of Git calls on the runner
// in one round trip. The server keeps the task records and the decisions.

const publicationSchema = GIT_OPERATIONS["git.readPublicationTarget"].result;
const refTipSchema = GIT_OPERATIONS["git.listRefTips"].result.element;

/** The publication state of a direct merge completion. The runner sends it back as an event. */
export const taskPublicationStateSchema = z.object({
  publication: publicationSchema.nullable(),
  progress: gitPublicationProgressSchema.nullable(),
});

const ownCommitSchema = z.enum(["own", "none", "unknown"]);
const checkedTipsSchema = z.object({ branchOid: z.string(), targetOid: z.string() });

const taskMergeEntrySchema = z.object({
  status: taskMergeStatusSchema,
  checkedTips: checkedTipsSchema.nullable(),
  ownCommit: z.object({ branchOid: z.string(), kind: ownCommitSchema }).nullable(),
});

/** A task that needs a Git check: its branch and target are known. */
const taskMergePendingCheckSchema = z.object({
  status: taskMergeStatusSchema.extend({ branch: z.string(), targetBranch: gitTargetBranchSchema }),
  branchOid: z.string(),
  lastTips: checkedTipsSchema.nullable(),
  ownCommit: ownCommitSchema.nullable(),
});

export const TASK_GIT_OPERATIONS = {
  /**
   * Reads the task branch of a task worktree. With a target ref, it also reads the uncommitted
   * changes and the suggested squash message of a merge into that target.
   */
  "taskGit.readApprovalBranch": {
    input: z.strictObject({
      workingDirectory: z.string(),
      repoPath: z.string(),
      targetRef: z.string().nullable(),
    }),
    result: z.object({
      sourceBranch: z.string(),
      target: z
        .object({
          uncommittedFileCount: z.number().int().nonnegative(),
          suggestedSquashCommitMessage: z.string().nullable(),
        })
        .nullable(),
    }),
    access: "read",
  },
  /**
   * Fetches the remote target of a direct merge and fast-forwards the local target branch to it.
   * It fails without a change to the local branch when the two branches diverged.
   */
  "taskGit.updateMergeTarget": {
    input: z.strictObject({
      repoPath: z.string(),
      remote: z.string(),
      branch: z.string(),
    }),
    result: voidOperationResultSchema,
  },
  /**
   * Undoes a direct merge that nobody pushed when its remote target got commits that the merge does
   * not have. The outcome is `published` when the remote has newer commits and each push destination
   * has the merge, and `kept` when a destination still needs the push or the checkout changed after
   * the merge.
   */
  "taskGit.undoOutdatedMerge": {
    input: z.strictObject({
      repoPath: z.string(),
      remote: z.string(),
      branch: z.string(),
      previousTargetOid: z.string(),
      appliedTargetOid: z.string(),
    }),
    result: z.object({ outcome: z.enum(["kept", "published", "undone"]) }),
  },
  /**
   * Checks and publishes the recorded target branch of a direct merge. The runner sends the last
   * publication state as one event before the result, also when the operation fails.
   */
  "taskGit.completePublication": {
    input: z.strictObject({
      repoPath: z.string(),
      publicationConsent: taskDirectMergeCompleteIntentSchema.shape.publicationConsent
        .unwrap()
        .nullable(),
      merge: directMergeRecordSchema,
      appliedTargetOid: z.string().nullable(),
      state: taskPublicationStateSchema,
    }),
    result: voidOperationResultSchema,
    event: taskPublicationStateSchema,
  },
  /**
   * Reads the Git state of a workspace for a merge detection pass: the canonical checkout folder,
   * the task worktree of each task as Git reports worktree paths, the local branch tips, and the
   * branch claims of the tasks.
   */
  "taskGit.readMergeWorkspace": {
    input: z.strictObject({
      workspaceId: z.string(),
      checkoutPath: z.string(),
      taskIds: z.array(z.string()),
    }),
    result: z.object({
      gitRepoPath: z.string(),
      /** The task worktree of each task of `taskIds`. */
      taskWorktrees: z.array(z.object({ taskId: z.string(), worktreePath: z.string() })),
      branchTips: z.array(refTipSchema),
      claims: z.array(z.object({ taskId: z.string(), branchClaims: z.array(z.string()) })),
    }),
    access: "read",
  },
  /**
   * Checks the tasks of a merge detection pass after the fetch of their target remotes. Each
   * failed check of a task is an entry, and `failures` names it for the log of the server.
   */
  "taskGit.checkMergeTasks": {
    input: z.strictObject({
      gitRepoPath: z.string(),
      checkedAt: z.string(),
      checks: z.array(taskMergePendingCheckSchema),
    }),
    result: z.object({
      entries: z.array(taskMergeEntrySchema),
      failures: z.array(z.object({ taskIds: z.array(z.string()), message: z.string() })),
    }),
    access: "read",
  },
} satisfies Record<string, RunnerLinkOperationSchema>;
