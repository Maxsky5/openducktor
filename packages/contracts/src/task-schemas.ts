import { runnerIdSchema, repositoryWorkflowSourceSchema } from "./runner-id-schemas";
import { workspaceRefSchema } from "./workspace-id-schemas";
import { z } from "zod";
import { nullableToOptional } from "./string-schemas";
import { workflowReferenceSchema } from "./workflow-reference-schemas";
import {
  directMergeRecordSchema,
  gitConflictSchema,
  gitMergeMethodSchema,
  gitTargetBranchSchema,
  pullRequestSchema,
  sourceIssueReferenceSchema,
} from "./git-schemas";
import { workflowArtifactIdSchema, workflowIdSchema } from "./workflow-condition-schemas";
import { worktreeOwnersSchema } from "./workspace-session-schemas";
import { issueTypeSchema } from "./issue-type-schemas";

/** A state of the task workflow. The workflow of the task validates it. */
export const taskStatusSchema = workflowIdSchema;

/** An action of the task workflow. */
export const taskActionSchema = workflowIdSchema;

/**
 * Whether a close of the task removes its worktree and local task branch. Null follows the global
 * Git setting of the same name.
 */
export const taskRemoveWorktreeOnCloseSchema = z.boolean().nullable();

export const taskPrioritySchema = z.number().int().min(0).max(4);
export type TaskPriority = z.infer<typeof taskPrioritySchema>;

/** The state of one workflow artifact of a task. Only a present review has a verdict. */
export const taskArtifactStateSchema = z.object({
  present: z.boolean(),
  verdict: workflowIdSchema.optional(),
  updatedAt: nullableToOptional(z.string()),
});
export type TaskArtifactState = z.infer<typeof taskArtifactStateSchema>;

/** Keyed by the workflow artifact IDs. The task workflow definition declares them. */
export const taskArtifactSummarySchema = z.record(
  workflowArtifactIdSchema,
  taskArtifactStateSchema,
);
export type TaskArtifactSummary = z.infer<typeof taskArtifactSummarySchema>;

export const agentWorkflowStateSchema = z.object({
  required: z.boolean(),
  canSkip: z.boolean(),
  available: z.boolean(),
  completed: z.boolean(),
});
export type AgentWorkflowState = z.infer<typeof agentWorkflowStateSchema>;

/** The step state of each role of the task workflow. The host derives it from the workflow. */
const agentWorkflowsSchema = z.record(workflowIdSchema, agentWorkflowStateSchema);
export type AgentWorkflows = z.infer<typeof agentWorkflowsSchema>;

export const taskRecordDataSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string().optional().default(""),
  status: taskStatusSchema,
  priority: taskPrioritySchema.default(2),
  issueType: issueTypeSchema,
  removeWorktreeOnClose: taskRemoveWorktreeOnCloseSchema.default(null),
  labels: z.array(z.string()).default([]),
  targetBranch: nullableToOptional(gitTargetBranchSchema),
  targetBranchError: nullableToOptional(z.string()),
  pullRequest: nullableToOptional(pullRequestSchema),
  sourceIssue: nullableToOptional(sourceIssueReferenceSchema),
  /** The local direct merge of the task. Until the task closes, it waits for its publication. */
  directMerge: nullableToOptional(directMergeRecordSchema),
  artifactSummary: taskArtifactSummarySchema,
  /** The runner of the first session or worktree of the task. Null before either exists. */
  runnerId: runnerIdSchema.nullable(),
  pendingRunnerId: runnerIdSchema.nullable(),
  updatedAt: z.string(),
  createdAt: z.string(),
});
export type TaskRecordData = z.infer<typeof taskRecordDataSchema>;
/** The evaluated flags of one step. The definition holds the step kind, label, and role. */
export const taskWorkflowStepStateSchema = z.strictObject({
  id: workflowIdSchema,
  required: z.boolean(),
  available: z.boolean(),
  completed: z.boolean(),
});
export type TaskWorkflowStepState = z.infer<typeof taskWorkflowStepStateSchema>;
export const taskCardSchema = taskRecordDataSchema.extend({
  /** The reservation remains, but no host is preparing or checking the task. */
  startUnconfirmed: z.boolean().optional(),
  workflow: workflowReferenceSchema,
  workflowSteps: z.array(taskWorkflowStepStateSchema),
  availableActions: z.array(taskActionSchema),
  agentWorkflows: agentWorkflowsSchema,
});
export type TaskCard = z.infer<typeof taskCardSchema>;

export const taskDirectMergeInputSchema = z.strictObject({
  expected: z.strictObject({
    taskStatus: taskStatusSchema,
    sourceBranch: z.string().min(1),
    targetBranch: gitTargetBranchSchema,
  }),
  mergeMethod: gitMergeMethodSchema,
  squashCommitMessage: nullableToOptional(z.string().trim().min(1)),
  /** A merge that closes the task removes the task worktree and its local task branch. */
  removeWorktree: z.boolean(),
});
export type TaskDirectMergeInput = z.infer<typeof taskDirectMergeInputSchema>;

export const taskDirectMergeResultSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("completed"),
    task: taskCardSchema,
  }),
  z.object({
    outcome: z.literal("conflicts"),
    conflict: gitConflictSchema,
  }),
]);
export type TaskDirectMergeResult = z.infer<typeof taskDirectMergeResultSchema>;

export const taskCreateInputSchema = z.object({
  title: z.string().min(1),
  issueType: issueTypeSchema,
  priority: taskPrioritySchema.default(2),
  description: z.string().optional(),
  labels: z.array(z.string()).optional(),
  removeWorktreeOnClose: taskRemoveWorktreeOnCloseSchema.optional(),
  /** An enabled workflow of the repository. Omitted means the default workflow of the repository. */
  workflowId: workflowIdSchema.optional(),
  repositorySource: repositoryWorkflowSourceSchema.optional(),
});
export type TaskCreateInput = z.infer<typeof taskCreateInputSchema>;

export const taskUpdatePatchSchema = z.object({
  title: z.string().optional(),
  description: z.string().optional(),
  priority: taskPrioritySchema.optional(),
  issueType: issueTypeSchema.optional(),
  labels: z.array(z.string()).optional(),
  targetBranch: nullableToOptional(gitTargetBranchSchema),
  removeWorktreeOnClose: taskRemoveWorktreeOnCloseSchema.optional(),
});
export type TaskUpdatePatch = z.infer<typeof taskUpdatePatchSchema>;

export const taskStopImpactOperationSchema = z.enum([
  "close",
  "delete",
  "reset_implementation",
  "reset_task",
]);
export type TaskStopImpactOperation = z.infer<typeof taskStopImpactOperationSchema>;

/**
 * The operation of a preview read. A Reset Implementation names its event: the `worktree.reset`
 * effect of that event decides the sessions.
 */
export type TaskRemovalPreview<Operation extends string> =
  | { operation: Exclude<Operation, "reset_implementation"> }
  | { operation: "reset_implementation"; eventId: string };

const resetImplementationPreviewFields = {
  operation: z.literal("reset_implementation"),
  /** The event whose `worktree.reset` effect the preview reads. */
  eventId: z.string().min(1),
};

const stopImpactTaskFields = {
  ...workspaceRefSchema.shape,
  taskIds: z.array(z.string().min(1)),
};

export const taskStopImpactRequestSchema = z.discriminatedUnion("operation", [
  z.object({
    ...stopImpactTaskFields,
    operation: taskStopImpactOperationSchema.exclude(["reset_implementation"]),
  }),
  z.object({ ...stopImpactTaskFields, ...resetImplementationPreviewFields }),
]);
export type TaskStopImpactRequest = z.infer<typeof taskStopImpactRequestSchema>;

/** The host stops the count of the files in one leftover task folder at this number. */
export const LEFTOVER_FILE_COUNT_LIMIT = 1_000;

export const taskStopImpactSchema = z.object({
  stoppableSessionCount: z.number().int().nonnegative(),
  /**
   * The existing task worktrees that Delete or Reset Task removes. Close and Reset Implementation
   * omit it. Hosts older than this field omit it too.
   */
  removedWorktreeCount: z.number().int().nonnegative().optional(),
  /**
   * The files in the removed task folders that Git no longer tracks, up to
   * `LEFTOVER_FILE_COUNT_LIMIT` for each folder. Omitted when Git tracks each folder.
   */
  leftoverFileCount: z.number().int().nonnegative().optional(),
});
export type TaskStopImpact = z.infer<typeof taskStopImpactSchema>;

/** A branch that the runner can use to restore the missing worktree of a task. */
export const taskWorktreeRestoreSourceSchema = z.strictObject({
  kind: z.enum(["local", "remote", "target"]),
  branch: z.string().min(1),
  remote: z.string().min(1).nullable(),
});
export type TaskWorktreeRestoreSource = z.infer<typeof taskWorktreeRestoreSourceSchema>;

/** A remote can fail while another remote has a usable task branch. */
export const taskWorktreeRestoreOptionSchema = z.discriminatedUnion("kind", [
  taskWorktreeRestoreSourceSchema,
  z.strictObject({
    kind: z.literal("unavailable"),
    remote: z.string().min(1),
    message: z.string(),
  }),
]);
export type TaskWorktreeRestoreOption = z.infer<typeof taskWorktreeRestoreOptionSchema>;

export const taskWorktreeRecoveryInputSchema = z.strictObject({
  ...workspaceRefSchema.shape,
  taskId: z.string().min(1),
  sessionDirectory: z.string().min(1).optional(),
});
export type TaskWorktreeRecoveryInput = z.infer<typeof taskWorktreeRecoveryInputSchema>;

export const taskWorktreeRestoreInputSchema = z.strictObject({
  ...workspaceRefSchema.shape,
  taskId: z.string().min(1),
  source: taskWorktreeRestoreSourceSchema,
});
export type TaskWorktreeRestoreInput = z.infer<typeof taskWorktreeRestoreInputSchema>;

export const taskCloseInputSchema = z.strictObject({
  ...workspaceRefSchema.shape,
  taskId: z.string().min(1),
  /** The close removes the task worktree and its local task branch. */
  removeWorktree: z.boolean(),
});

/** What a close or a worktree removal does to the worktrees and branches of one task. */
export const taskWorktreeCleanupImpactSchema = z.object({
  /** The existing worktrees that a cleanup removes: the task worktree and session worktrees. */
  worktreePaths: z.array(z.string()),
  /** The local task branches that a cleanup deletes. */
  branchNames: z.array(z.string()),
  /** The files that a cleanup loses. It includes `leftoverFileCount`, for older clients. */
  uncommittedFileCount: z.number().int().nonnegative(),
  /**
   * The files in the task folders that Git no longer tracks after an incomplete removal, up to
   * `LEFTOVER_FILE_COUNT_LIMIT` for each folder. Omitted when Git tracks each folder.
   */
  leftoverFileCount: z.number().int().nonnegative().optional(),
  /** The task matches the merge detection candidate rule. */
  mergeCandidate: z.boolean(),
  /** The current tip of the task branch. Null when the task has no single task branch. */
  branchOid: z.string().nullable(),
});
export type TaskWorktreeCleanupImpact = z.infer<typeof taskWorktreeCleanupImpactSchema>;

/** The task actions that can remove task worktrees. */
export const taskWorktreeOwnersOperationSchema = z.enum([
  "close",
  "delete",
  "reset_task",
  "reset_implementation",
  "remove_worktree",
]);
export type TaskWorktreeOwnersOperation = z.infer<typeof taskWorktreeOwnersOperationSchema>;

const worktreeOwnersTaskFields = {
  ...workspaceRefSchema.shape,
  taskIds: z.array(z.string().min(1)).min(1),
};

export const taskWorktreeOwnersRequestSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    ...worktreeOwnersTaskFields,
    operation: taskWorktreeOwnersOperationSchema.exclude(["reset_implementation"]),
  }),
  z.strictObject({ ...worktreeOwnersTaskFields, ...resetImplementationPreviewFields }),
]);
export type TaskWorktreeOwnersRequest = z.infer<typeof taskWorktreeOwnersRequestSchema>;

/** The others that need a worktree that a task action removes. Only a confirmation reads them. */
export const taskWorktreeOwnersSchema = z.strictObject({
  owners: worktreeOwnersSchema,
  /**
   * The saved Claude chats whose native history the host could not read. A history owner only
   * warns, so a failed read only warns too.
   */
  historyReadErrors: z.array(z.string()),
});
export type TaskWorktreeOwners = z.infer<typeof taskWorktreeOwnersSchema>;
