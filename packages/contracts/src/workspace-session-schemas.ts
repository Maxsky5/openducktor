import { runnerIdSchema } from "./runner-id-schemas";
import { z } from "zod";
import { runtimeKindSchema } from "./agent-runtime-schemas";
import { chatHandoffReadSchema } from "./agent-chat-handoff-schemas";
import {
  gitTargetBranchSchema,
  pullRequestSchema,
  sessionPullRequestMergeActionSchema,
} from "./git-schemas";
import { matchesSessionRuntimeProfile, runtimeProfileIdSchema } from "./runtime-profile-schemas";
import { agentSessionModelSelectionSchema } from "./session-schemas";
import { sessionMcpServerOverridesSchema } from "./session-mcp-schemas";
import { WORKSPACE_SESSION_GENERATED_TITLE_LIMIT } from "./workspace-session-limits";
import { BUILTIN_WORKSPACE_ROLE_ID_PREFIX } from "./workspace-session-builtin-roles";

export {
  WORKSPACE_SESSION_ARCHIVE_LIMIT,
  WORKSPACE_SESSION_GENERATED_TITLE_LIMIT,
  WORKSPACE_SESSION_MANUAL_TITLE_LIMIT,
} from "./workspace-session-limits";

const identitySchema = z.string().min(1);
export const workspaceSessionWorkingDirectorySchema = z
  .string()
  .regex(/^(?:\/|[a-zA-Z]:[\\/]|\\\\)/, {
    message: "Execution Target must have an absolute working directory.",
  });

/** The folder of a No project session on its runner. */
export const workspaceSessionFolderTargetSchema = z.strictObject({
  kind: z.literal("session_folder"),
  workingDirectory: workspaceSessionWorkingDirectorySchema,
  folderState: z.enum(["present", "removed"]),
});
export type WorkspaceSessionFolderTarget = z.infer<typeof workspaceSessionFolderTargetSchema>;

export const workspaceSessionExecutionTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("local_repo_root"),
    workingDirectory: workspaceSessionWorkingDirectorySchema,
  }),
  z
    .strictObject({
      kind: z.literal("local_worktree"),
      workingDirectory: workspaceSessionWorkingDirectorySchema,
      branchName: identitySchema.nullable(),
      worktreeState: z.enum(["present", "removed"]),
    })
    .refine((target) => target.worktreeState !== "removed" || target.branchName !== null, {
      message: "A removed worktree must retain its branch name.",
      path: ["branchName"],
    }),
  workspaceSessionFolderTargetSchema,
]);
export type WorkspaceSessionExecutionTarget = z.infer<typeof workspaceSessionExecutionTargetSchema>;

export const worktreeChatOwnerSchema = z.strictObject({
  workspaceId: identitySchema,
  sessionId: identitySchema,
  title: identitySchema,
});
export type WorktreeChatOwner = z.infer<typeof worktreeChatOwnerSchema>;
const worktreeTaskOwnerSchema = z.strictObject({
  workspaceId: identitySchema,
  taskId: identitySchema,
  title: z.string(),
});

export const workspaceSessionArchivePreviewSchema = z.strictObject({
  branchName: identitySchema.nullable(),
  worktreeExists: z.boolean(),
  /** True also when the folder of a dropped worktree has files, for older clients. */
  hasUncommittedChanges: z.boolean(),
  /**
   * The files in the folder that Git no longer tracks after an incomplete removal, up to
   * `LEFTOVER_FILE_COUNT_LIMIT`. Omitted when Git tracks the folder.
   */
  leftoverFileCount: z.number().int().nonnegative().optional(),
  /** The sessions that protect the worktree or the session folder from a removal. */
  sharedWith: z.array(worktreeChatOwnerSchema),
  /** The archived sessions that lose their files with a removed session folder. */
  archivedWith: z.array(worktreeChatOwnerSchema).optional(),
  taskOwners: z.array(worktreeTaskOwnerSchema),
});
export type WorkspaceSessionArchivePreview = z.infer<typeof workspaceSessionArchivePreviewSchema>;

/**
 * The others that still need worktrees that a task cleanup removes. The first three kinds stop the
 * cleanup until the user releases them. `historyChats` only warns: a confirmed cleanup runs, and
 * these chats cannot resume after it.
 */
export const worktreeOwnersSchema = z.strictObject({
  /** The names of other workspaces that use a worktree as their repository checkout. */
  checkoutWorkspaces: z.array(z.string()),
  /** Other open tasks whose worktree or session uses a worktree. */
  tasks: z.array(worktreeTaskOwnerSchema),
  /** Saved chats that are not archived and work in a worktree. */
  chats: z.array(worktreeChatOwnerSchema),
  /** Saved Claude chats whose native history uses a worktree, also archived chats. */
  historyChats: z.array(worktreeChatOwnerSchema),
});
export type WorktreeOwners = z.infer<typeof worktreeOwnersSchema>;

export const customAgentRoleInputSchema = z.strictObject({
  name: z.string().trim().min(1),
  systemPrompt: z.string().min(1),
});
export type CustomAgentRoleInput = z.infer<typeof customAgentRoleInputSchema>;

/** A user custom role. The `builtin:` ID prefix belongs to built-in roles. */
export const customAgentRoleSchema = customAgentRoleInputSchema.extend({
  id: identitySchema.refine((id) => !id.startsWith(BUILTIN_WORKSPACE_ROLE_ID_PREFIX), {
    message: `A custom role ID cannot start with "${BUILTIN_WORKSPACE_ROLE_ID_PREFIX}".`,
  }),
});
export type CustomAgentRole = z.infer<typeof customAgentRoleSchema>;

/** The role of a Workspace Session when it started: a user custom role or a built-in role. */
export const workspaceSessionRoleSnapshotSchema = customAgentRoleInputSchema.extend({
  id: identitySchema,
});
export type WorkspaceSessionRoleSnapshot = z.infer<typeof workspaceSessionRoleSnapshotSchema>;

export const workspaceSessionGeneratedTitleSchema = z
  .string()
  .min(1)
  .max(WORKSPACE_SESSION_GENERATED_TITLE_LIMIT);

export const workspaceSessionSchema = z
  .strictObject({
    id: identitySchema,
    runtimeKind: runtimeKindSchema,
    runtimeProfileId: runtimeProfileIdSchema.optional(),
    /** The runner that runs the session. */
    runnerId: runnerIdSchema,
    externalSessionId: identitySchema.nullable(),
    executionTarget: workspaceSessionExecutionTargetSchema,
    roleSnapshot: workspaceSessionRoleSnapshotSchema.nullable(),
    selectedModel: agentSessionModelSelectionSchema.nullable(),
    generatedTitle: workspaceSessionGeneratedTitleSchema.nullable(),
    manualTitle: z.string().min(1).nullable(),
    targetBranch: gitTargetBranchSchema.nullable(),
    createdAt: z.number().int(),
    lastActivityAt: z.number().int().nonnegative().optional(),
    updatedAt: z.number().int(),
    archivedAt: z.number().int().nullable(),
    handoff: chatHandoffReadSchema.optional(),
    mcpServerOverrides: sessionMcpServerOverridesSchema.optional(),
    /** The pull request that the pull request sync linked from the branch of the session. */
    pullRequest: pullRequestSchema.optional(),
    /** The merge action of this session. Absent: the global setting. */
    pullRequestMergeAction: sessionPullRequestMergeActionSchema.optional(),
  })
  .refine(
    (session) =>
      session.selectedModel === null || session.selectedModel.runtimeKind === session.runtimeKind,
    {
      path: ["selectedModel", "runtimeKind"],
      message: "Model Runtime must match the Workspace Session Runtime.",
    },
  )
  .refine(
    (session) =>
      session.selectedModel === null ||
      session.selectedModel.runtimeKind !== session.runtimeKind ||
      matchesSessionRuntimeProfile(
        session.runtimeKind,
        session.runtimeProfileId,
        session.selectedModel.runtimeProfileId,
      ),
    {
      path: ["selectedModel", "runtimeProfileId"],
      message: "Model runtime profile must match the Workspace Session runtime profile.",
    },
  );
export type WorkspaceSession = z.infer<typeof workspaceSessionSchema>;

/**
 * The folder for the catalog and MCP reads of a session. A failed first start removes the folder of
 * a No project session, so such a session has none until it starts.
 */
export const workspaceSessionReadDirectory = ({
  executionTarget,
  externalSessionId,
}: Pick<WorkspaceSession, "executionTarget" | "externalSessionId">): string | null =>
  executionTarget.kind === "session_folder" && externalSessionId === null
    ? null
    : executionTarget.workingDirectory;

/** The title of a side chat until its first message names it. */
export const SIDE_CHAT_TITLE = "Side chat";

/**
 * Whether a started session took no message and has no messages of another conversation. Each
 * accepted message moves `updatedAt`. A fork, a subagent, and an import have a manual title, and a
 * side chat has its own first title. A session that the user renamed counts as used.
 */
export const isUnusedWorkspaceSession = (session: WorkspaceSession): boolean =>
  session.externalSessionId !== null &&
  session.updatedAt === session.createdAt &&
  session.handoff === undefined &&
  session.manualTitle === null &&
  session.generatedTitle !== SIDE_CHAT_TITLE;

/** The branch of a session that works in a worktree. Null in the repository root or detached. */
export const workspaceSessionWorktreeBranch = ({
  executionTarget,
}: Pick<WorkspaceSession, "executionTarget">): string | null =>
  executionTarget.kind === "local_worktree" ? executionTarget.branchName : null;

export const workspaceSessionActivitySchema = z.strictObject({
  type: z.enum(["user_message", "assistant_response", "session_activity"]),
  occurredAt: z.number().int(),
});
export type WorkspaceSessionActivity = z.infer<typeof workspaceSessionActivitySchema>;
