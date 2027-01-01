import { z } from "zod";
import { backgroundOperationStepSchema } from "../background-operation-schemas";
import { repoActionsSchema, workspaceEnvironmentSchema } from "../config-schemas";
import { taskWorktreeRestoreSourceSchema } from "../task-schemas";
import { gitReadContextSchema } from "../git-schemas";
import { startupOperationSnapshotSchema } from "../session-startup-schemas";
import { workspaceSessionExecutionTargetSchema } from "../workspace-session-schemas";
import {
  operationFailureResponseSchema,
  readOutcomeSchema,
  voidOperationResultSchema,
  type RunnerLinkOperationSchema,
} from "./runner-operation-base";
import { taskWorktreeRefSchema } from "./task-cleanup-operation-schemas";
import { startupStepUpdateSchema } from "./workspace-tool-operation-schemas";

// The coarse checkout operations of a runner. Each one runs a sequence of machine reads or writes
// in one call, so a remote runner pays one round trip for it. The server keeps every decision. The
// server names a task worktree by its workspace and task IDs, and a Workspace Session worktree
// folder by its workspace, so the runner resolves each worktree folder of its machine.

const readContext = gitReadContextSchema.optional();

const ownedTrackingRefSchema = z.strictObject({ ref: z.string(), oid: z.string() });

/** The branch names that a new branch must not take: local and remote refs, and the remotes. */
const branchRefNamesSchema = z.strictObject({
  refs: z.array(z.string()),
  remotes: z.array(z.string()),
});

/** The references whose existence the runner read, in request order. */
const referenceReadsSchema = z.array(
  z.strictObject({ reference: z.string(), exists: readOutcomeSchema(z.boolean()) }),
);

/** The startup events of an operation: a planned step list, a change of one step, or a phase. */
const startupEventSchemas = [
  z.strictObject({ type: z.literal("startup_plan"), steps: z.array(startupStepUpdateSchema) }),
  z.strictObject({ type: z.literal("startup_step"), step: startupStepUpdateSchema }),
  z.strictObject({
    type: z.literal("startup_phase"),
    phase: startupOperationSnapshotSchema.shape.phase,
  }),
] as const;

/** The events of an operation that reports startup progress. */
export const startupProgressEventSchema = z.discriminatedUnion("type", [...startupEventSchemas]);
export type StartupProgressEvent = z.infer<typeof startupProgressEventSchema>;

/**
 * The events of a worktree preparation: its startup progress, then `prepared` with the worktree, or
 * `failed` with the error response of its failure after the rollback. The runner then sends the
 * result steps of the worktree actions that continue in their terminals, and it ends the operation
 * when each started action has its result.
 */
export const preparationEventSchema = <Prepared extends z.ZodType>(prepared: Prepared) =>
  z.discriminatedUnion("type", [
    ...startupEventSchemas,
    z.strictObject({ type: z.literal("prepared"), prepared }),
    z.strictObject({ type: z.literal("failed"), failure: operationFailureResponseSchema }),
  ]);

export const CHECKOUT_READ_OPERATIONS = {
  "checkoutReads.validateSessionTarget": {
    input: z.strictObject({
      repoPath: z.string(),
      target: workspaceSessionExecutionTargetSchema,
      readContext,
    }),
    result: z.string(),
    access: "read",
  },
  "checkoutReads.validateTaskSessionDirectory": {
    input: z.strictObject({ workspaceId: z.string(), workingDirectory: z.string() }),
    result: voidOperationResultSchema,
    access: "read",
  },
  "checkoutReads.commonDirectories": {
    input: z.strictObject({ repoPath: z.string(), peers: z.array(z.string()) }),
    result: z.strictObject({
      current: z.string().nullable(),
      peers: z.array(z.string().nullable()),
    }),
    access: "read",
  },
} satisfies Record<string, RunnerLinkOperationSchema>;

/** The terminals of the worktree actions of a prepared worktree. A rollback stops them first. */
const terminalIdsSchema = z.array(z.string());

const preparedTaskWorktreeSchema = z.strictObject({
  ownedTrackingRef: ownedTrackingRefSchema.nullable(),
  terminalIds: terminalIdsSchema,
});

const preparedWorkspaceWorktreeSchema = z.strictObject({
  canonicalPath: z.string(),
  ownedTrackingRef: ownedTrackingRefSchema.nullable(),
  terminalIds: terminalIdsSchema,
});

const restoredWorkspaceWorktreeSchema = z.strictObject({ terminalIds: terminalIdsSchema });

/** How a Workspace Session rollback cleans up: each step, or until the first failed step. */
const workspaceWorktreeCleanupSchema = z.enum(["all_owned", "until_failure"]);

const workspaceWorktreeRestoreFields = {
  repoPath: z.string(),
  protectedBranch: z.string(),
  workingDirectory: z.string(),
  branch: z.string(),
};

const startFailureSchema = z.string();

/** The target folder of a fresh session start, which must be the task worktree. */
const taskTargetFields = {
  role: z.string(),
  targetWorkingDirectory: z.string().nullable(),
};

export const WORKTREE_START_OPERATIONS = {
  "worktreeStart.resolveTaskWorktree": {
    input: taskWorktreeRefSchema,
    result: z.string(),
    access: "read",
  },
  "worktreeStart.resolveTaskTarget": {
    input: taskWorktreeRefSchema.extend(taskTargetFields),
    result: z.strictObject({ worktreePath: z.string(), worktreeExists: z.boolean() }),
    access: "read",
  },
  /**
   * Reads the facts of a task worktree start: the canonical repository, then, when it is a Git
   * repository, the check of the target folder and whether the task worktree exists. A target
   * folder that is not the task worktree fails the read. An existing worktree gets its Git check.
   * A missing one gets the start point references and the branch refs that its naming reads.
   */
  "worktreeStart.inspectTask": {
    input: taskWorktreeRefSchema.extend({
      ...taskTargetFields,
      repoPath: z.string(),
      references: z.array(z.string()),
      /** The remote to fetch before reading the start point refs of a missing worktree. */
      fetchRemote: z.string().nullable().optional(),
    }),
    result: z.strictObject({
      canonicalRepoPath: z.string(),
      isGitRepository: z.boolean(),
      worktree: readOutcomeSchema(
        z.discriminatedUnion("exists", [
          z.strictObject({
            exists: z.literal(true),
            checkout: readOutcomeSchema(voidOperationResultSchema),
          }),
          z.strictObject({
            exists: z.literal(false),
            fetch: readOutcomeSchema(voidOperationResultSchema).optional(),
            references: referenceReadsSchema,
            branchRefs: readOutcomeSchema(branchRefNamesSchema),
          }),
        ]),
      ).nullable(),
    }),
    access: "read",
  },
  /**
   * Creates the worktree of a task on a new branch, claims the branch, sets its upstream, copies
   * the configured files, and runs the worktree-creation actions. A failure, or a cancel before
   * `prepared`, rolls back what the preparation set up. Its events are the preparation events.
   */
  "worktreeStart.prepareTask": {
    input: taskWorktreeRefSchema.extend({
      restoreFrom: taskWorktreeRestoreSourceSchema.shape.kind.optional(),
      repoPath: z.string(),
      branch: z.string(),
      startPoint: z.string(),
      upstreamRemote: z.string().nullable(),
      copyPaths: z.array(z.string()),
      actions: repoActionsSchema,
      environment: workspaceEnvironmentSchema.optional(),
    }),
    result: voidOperationResultSchema,
    event: preparationEventSchema(preparedTaskWorktreeSchema),
    cancellable: true,
  },
  /**
   * Stops the action terminals of a prepared task worktree, then removes its upstream ref, the
   * worktree, and its branch. Its events are `startupProgressEventSchema`.
   */
  "worktreeStart.rollbackTask": {
    input: taskWorktreeRefSchema.extend({
      repoPath: z.string(),
      branch: z.string(),
      ownedTrackingRef: ownedTrackingRefSchema.nullable(),
      terminalIds: terminalIdsSchema,
    }),
    result: voidOperationResultSchema,
    event: startupProgressEventSchema,
  },
  /**
   * Reads the repository of a new Workspace Session: its canonical folder, whether it is a Git
   * repository, and for a new worktree its start point and its folder in the Workspace Session
   * folder of the managed worktree base.
   */
  "worktreeStart.inspectWorkspaceRepository": {
    input: z.strictObject({
      workspaceId: z.string(),
      repoPath: z.string(),
      newWorktree: z
        .strictObject({
          startPoint: z.string().nullable(),
          /** The remote to fetch before checking `startPoint`. */
          fetchRemote: z.string().nullable().optional(),
          /** The folder name that the user chose, or null to choose one from the session ID. */
          dirName: z.string().nullable(),
          sessionId: z.string(),
        })
        .nullable(),
    }),
    result: z.strictObject({
      repoPath: z.string(),
      isGitRepository: z.boolean(),
      startPointExists: z.boolean().nullable(),
      fetchFailure: operationFailureResponseSchema.nullable().optional(),
      worktree: z
        .strictObject({ dirName: z.string(), workingDirectory: z.string(), gatePath: z.string() })
        .nullable(),
    }),
    access: "read",
  },
  /**
   * Reads the facts of a new Workspace Session worktree under its gate: whether its folder exists,
   * then the check of its planned branch, then the branch refs of its naming.
   */
  "worktreeStart.inspectWorkspaceWorktree": {
    input: z.strictObject({
      repoPath: z.string(),
      workingDirectory: z.string(),
      plannedBranch: z.strictObject({ branch: z.string(), createBranch: z.boolean() }).nullable(),
      readBranchRefs: z.boolean(),
    }),
    result: z.strictObject({
      exists: z.boolean(),
      branchRefs: readOutcomeSchema(branchRefNamesSchema).nullable(),
    }),
    access: "read",
  },
  /**
   * Checks a named branch, then creates the worktree of a Workspace Session, sets its upstream,
   * copies the configured files, reads its canonical folder, and runs the worktree-creation
   * actions. A failure after Git created the worktree, or a cancel before `prepared`, rolls back
   * the worktree. Its events are the preparation events.
   */
  "worktreeStart.prepareWorkspace": {
    input: z.strictObject({
      workspaceId: z.string(),
      sessionId: z.string(),
      repoPath: z.string(),
      workingDirectory: z.string(),
      branch: z.string(),
      createBranch: z.boolean(),
      startPoint: z.string().nullable(),
      upstreamRemote: z.string().nullable(),
      copyPaths: z.array(z.string()),
      checkBranch: z.boolean(),
      actions: repoActionsSchema,
      environment: workspaceEnvironmentSchema.optional(),
      cleanup: workspaceWorktreeCleanupSchema,
    }),
    result: voidOperationResultSchema,
    event: preparationEventSchema(preparedWorkspaceWorktreeSchema),
    cancellable: true,
  },
  /**
   * Stops the action terminals of a prepared Workspace Session worktree, then removes the
   * worktree, its folder, its new branch, and its upstream ref. Its events are
   * `startupProgressEventSchema`.
   */
  "worktreeStart.rollbackWorkspace": {
    input: z.strictObject({
      workspaceId: z.string(),
      repoPath: z.string(),
      workingDirectory: z.string(),
      branch: z.string(),
      createBranch: z.boolean(),
      ownedTrackingRef: ownedTrackingRefSchema.nullable(),
      terminalIds: terminalIdsSchema,
      cleanup: workspaceWorktreeCleanupSchema,
      startFailure: startFailureSchema,
    }),
    result: voidOperationResultSchema,
    event: startupProgressEventSchema,
  },
  /**
   * Checks and creates the removed worktree of a Workspace Session again from its target branch,
   * copies the configured files, runs the worktree-creation actions, and checks the restored
   * worktree. A failure after Git created the worktree, or a cancel before `prepared`, removes it
   * again. Its events are the preparation events.
   */
  "worktreeStart.restoreWorkspace": {
    input: z.strictObject({
      ...workspaceWorktreeRestoreFields,
      workspaceId: z.string(),
      sessionId: z.string(),
      startPoint: z.string(),
      /** The remote to fetch before checking `startPoint`. */
      fetchRemote: z.string().nullable().optional(),
      targetBranchName: z.string(),
      copyPaths: z.array(z.string()),
      actions: repoActionsSchema,
      environment: workspaceEnvironmentSchema.optional(),
    }),
    result: voidOperationResultSchema,
    event: preparationEventSchema(restoredWorkspaceWorktreeSchema),
    cancellable: true,
  },
  "worktreeStart.rollbackRestoredWorkspace": {
    input: z.strictObject({
      ...workspaceWorktreeRestoreFields,
      terminalIds: terminalIdsSchema,
      startFailure: startFailureSchema,
    }),
    result: voidOperationResultSchema,
  },
} satisfies Record<string, RunnerLinkOperationSchema>;

/** The removal of the worktree of an archived Workspace Session, and of its branch. */
const sessionWorktreeRemovalSchema = z.strictObject({
  /**
   * The workspace whose managed worktree base limits the delete of a folder that Git dropped. An
   * older server omits it, and then only Git removes the worktree.
   */
  workspaceId: z.string().optional(),
  repoPath: z.string(),
  /** The branch that the removal must not delete: the default target branch of the workspace. */
  protectedBranch: z.string(),
  /** The folder of the session, which can be a link to the worktree. */
  workingDirectory: z.string(),
  /** The real folder of the worktree. */
  worktreePath: z.string(),
  branchName: z.string(),
  /**
   * The last commit of the branch that an archive without a user proved safe to delete. The runner
   * then refuses a worktree with changes and a branch with another last commit. Without it, a user
   * confirmed the removal. It needs `RUNNER_PROVED_REMOVAL_CAPABILITY`.
   */
  provedHeadOid: z.string().optional(),
});
export type SessionWorktreeRemoval = z.infer<typeof sessionWorktreeRemovalSchema>;

const sessionWorktreeLeftoverRequestSchema = z.strictObject({
  workspaceId: z.string(),
  repoPath: z.string(),
  workingDirectory: z.string(),
});
export type SessionWorktreeLeftoverRequest = z.infer<typeof sessionWorktreeLeftoverRequestSchema>;

const sessionWorktreeLeftoverSchema = z.object({
  /** The files in the folder, up to `LEFTOVER_FILE_COUNT_LIMIT`. */
  fileCount: z.number().int().nonnegative(),
  /** The folder is in the managed worktree base, so OpenDucktor can delete it. */
  isManaged: z.boolean(),
});
/** The folder of a session worktree that an incomplete removal left. */
export type SessionWorktreeLeftover = z.infer<typeof sessionWorktreeLeftoverSchema>;

/** The Workspace Session worktree operations of a runner. */
export const SESSION_WORKTREE_OPERATIONS = {
  /**
   * Reads the folder of a session worktree that Git dropped and that still exists. Null when the
   * folder is missing, a worktree, or another repository.
   */
  "sessionWorktree.readLeftover": {
    input: sessionWorktreeLeftoverRequestSchema,
    result: sessionWorktreeLeftoverSchema.nullable(),
    access: "read",
  },
  /**
   * Checks the branch, removes the registered worktree and a link to it, then deletes the branch.
   * When the caller asks for events, the runner sends its progress steps at each change.
   */
  "sessionWorktree.remove": {
    input: sessionWorktreeRemovalSchema,
    result: voidOperationResultSchema,
    event: z.array(backgroundOperationStepSchema),
  },
} satisfies Record<string, RunnerLinkOperationSchema>;
