import { z } from "zod";
import { workspaceChatRefSchema } from "./agent-chat-handoff-schemas";
import { runtimeKindSchema } from "./agent-runtime-schemas";
import { agentSessionLiveRefSchema } from "./agent-session-schemas";
import { gitTargetBranchSchema } from "./git-schemas";
import { runnerIdSchema } from "./runner-id-schemas";
import { runtimeProfileIdSchema } from "./runtime-profile-id-schema";
import { agentSessionModelSelectionSchema } from "./session-schemas";
import { workspaceIdSchema, workspaceRefSchema } from "./workspace-id-schemas";
import { worktreeChatOwnerSchema } from "./workspace-session-schemas";

const id = z.string().min(1);
/** Server admission metadata for a Git write from a saved chat. */
export const gitChatOwnerSchema = z.strictObject({ workspaceId: workspaceIdSchema, sessionId: id });
export type GitChatOwner = z.infer<typeof gitChatOwnerSchema>;
const task = workspaceRefSchema.extend({ kind: z.literal("task"), taskId: id });
export const forTransferOwner = <Fields extends Record<string, z.ZodType>>(fields: Fields) =>
  z.discriminatedUnion("kind", [task.extend(fields), workspaceChatRefSchema.extend(fields)]);
export const transferOwnerSchema = forTransferOwner({});
export type TransferOwner = z.infer<typeof transferOwnerSchema>;
export const transferOwnerOf = (o: TransferOwner): TransferOwner =>
  o.kind === "task"
    ? { kind: o.kind, workspaceId: o.workspaceId, taskId: o.taskId }
    : { kind: o.kind, workspaceId: o.workspaceId, sessionId: o.sessionId };
export const transferOwnerKey = (owner: TransferOwner) => JSON.stringify(transferOwnerOf(owner));

export const transferModelSchema = agentSessionModelSelectionSchema
  .pick({ providerId: true, modelId: true, variant: true, speed: true })
  .strict();
export type TransferModel = z.infer<typeof transferModelSchema>;
export const transferMappingSchema = z.strictObject({
  kind: runtimeKindSchema,
  sourceProfileId: runtimeProfileIdSchema,
  targetProfileId: runtimeProfileIdSchema,
});
export type TransferMapping = z.infer<typeof transferMappingSchema>;
const choice = z.strictObject({
  targetRunnerId: runnerIdSchema,
  profiles: z.array(transferMappingSchema),
  replacements: z.array(z.strictObject({ memberId: id, model: transferModelSchema })),
});
export const transferReviewInputSchema = forTransferOwner(choice.partial().shape);
export const transferStartInputSchema = forTransferOwner({ ...choice.shape, reviewKey: id });
export const transferControlInputSchema = forTransferOwner({
  moveId: z.uuid(),
  itemId: id.optional(),
  action: z.enum(["stop", "cancel", "retry_cleanup"]),
});
export type TransferReviewInput = z.infer<typeof transferReviewInputSchema>;
export type TransferStartInput = z.infer<typeof transferStartInputSchema>;
export type TransferControlInput = z.infer<typeof transferControlInputSchema>;
export const transferProblemSchema = z.strictObject({
  subject: id,
  cause: id,
  action: id,
  runnerId: runnerIdSchema.optional(),
});
export type TransferProblem = z.infer<typeof transferProblemSchema>;
export const transferWorktreeSchema = z.strictObject({
  source: z.enum(["task", "checkout", "shared", "worktree"]),
  sourceDirectory: id,
  sourceBranch: id.nullable(),
  removeSourceWorktree: z.boolean(),
  targetDirectory: id,
  destinationBranch: id.nullable(),
  comparison: gitTargetBranchSchema.nullable(),
});
export type TransferWorktree = z.infer<typeof transferWorktreeSchema>;
/** The folder of a No project session that moves with all its files. */
export const transferFolderSchema = z.strictObject({
  sourceDirectory: id,
  targetDirectory: id,
  /** The sessions that keep the source folder after the move. */
  activeSessions: z.array(worktreeChatOwnerSchema),
  /** The archived sessions that lose their files with the source folder. */
  archivedSessions: z.array(worktreeChatOwnerSchema),
});
export type TransferFolder = z.infer<typeof transferFolderSchema>;
const named = z.strictObject({ id, title: id });
const problems = z.array(transferProblemSchema);
export const transferReviewSchema = z.strictObject({
  title: id,
  owner: transferOwnerSchema,
  sourceRunnerId: runnerIdSchema,
  /** Null for a folder move, which has `folder`. */
  worktree: transferWorktreeSchema.nullable(),
  folder: transferFolderSchema.optional(),
  members: z.array(named),
  models: z.array(
    z.strictObject({
      memberId: id,
      sourceProfileId: runtimeProfileIdSchema,
      targetProfileId: runtimeProfileIdSchema,
      current: transferModelSchema.nullable(),
      selected: transferModelSchema.nullable(),
      selectedModelName: id.optional(),
      problem: transferProblemSchema.nullable(),
    }),
  ),
  terminals: z.array(named),
  targets: z.array(z.strictObject({ runnerId: runnerIdSchema, blockers: problems })),
  choices: z.array(
    z.strictObject({
      kind: runtimeKindSchema,
      sourceProfileId: runtimeProfileIdSchema,
      sourceName: id,
      usable: z.array(z.strictObject({ id: runtimeProfileIdSchema, name: id })),
      selectedId: runtimeProfileIdSchema.nullable(),
    }),
  ),
  blockers: problems,
  warnings: problems,
  reviewKey: id.nullable(),
});
export type TransferReview = z.infer<typeof transferReviewSchema>;
export const transferCleanupStatusSchema = z.strictObject({
  remaining: z.array(id),
  problem: transferProblemSchema.nullable(),
});
export const transferPhaseSchema = z.enum(["waiting", "preparing", "moving"]);
export const transferDecisionSchema = z.enum(["committed", "failed", "cancelled"]);
export type TransferDecision = z.infer<typeof transferDecisionSchema>;
export const transferMoveSchema = forTransferOwner({
  moveId: z.uuid(),
  sourceRunnerId: runnerIdSchema,
  targetRunnerId: runnerIdSchema,
  phase: transferPhaseSchema,
  decision: transferDecisionSchema.nullable(),
  problem: transferProblemSchema.nullable(),
  actionOutput: z.string().optional(),
  changedPaths: z.array(id).optional(),
  childSessionIds: z.array(id).optional(),
  active: z.array(
    z.strictObject({
      session: agentSessionLiveRefSchema.optional(),
      itemId: id,
      canCancelStart: z.boolean().optional(),
      label: id,
      error: id.optional(),
    }),
  ),
  held: z.array(z.strictObject({ kind: z.enum(["launch", "message"]), id, label: id, reason: id })),
  cleanup: z.array(transferCleanupStatusSchema.extend({ runnerId: runnerIdSchema })),
});
export type TransferMove = z.infer<typeof transferMoveSchema>;
export const transferSnapshotSchema = z.strictObject({
  workspaceId: workspaceIdSchema,
  revision: z.int().nonnegative(),
  moves: z.array(transferMoveSchema),
});
export type TransferSnapshot = z.infer<typeof transferSnapshotSchema>;
