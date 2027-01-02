import { runnerIdSchema } from "./runner-id-schemas";
import { z } from "zod";
import { runtimeKindSchema } from "./agent-runtime-schemas";
import { matchesSessionRuntimeProfile, runtimeProfileIdSchema } from "./runtime-profile-schemas";
import { agentSessionControlSendInputSchema } from "./agent-session-control-schemas";
import { gitTargetBranchSchema } from "./git-schemas";
import { sessionLaunchResultSchema } from "./session-launch-schemas";
import { agentSessionModelSelectionSchema } from "./session-schemas";
import { sessionMcpServerOverridesSchema } from "./session-mcp-schemas";
import { startupOperationContextSchema } from "./session-startup-context-schemas";
import { isNoProjectWorkspace, workspaceIdSchema } from "./workspace-id-schemas";
import {
  WORKSPACE_SESSION_UPSTREAM_TARGET_MESSAGE,
  workspaceSessionAllowsTargetBranch,
  workspaceSessionWorktreeInputSchema,
} from "./workspace-session-command-schemas";
import {
  workspaceSessionSchema,
  workspaceSessionWorkingDirectorySchema,
} from "./workspace-session-schemas";

/** A Git diff comment that the first message carries. `id` is the ID that the client gave to it. */
export const firstMessageCommentSchema = z.object({
  id: z.string().min(1),
  text: z.string(),
});
export type FirstMessageComment = z.infer<typeof firstMessageCommentSchema>;

const workspaceSessionLaunchBaseFields = {
  startup: startupOperationContextSchema.optional(),
  runnerId: runnerIdSchema,
  workspaceId: workspaceIdSchema,
  draftId: z.string().min(1),
  /**
   * The ID of the new session. A client reserves it for a draft with terminals or web pages, so
   * they keep their owner. The host must have `REMOTE_SESSION_DRAFT_TOOLS_CAPABILITY`.
   */
  sessionId: z.uuid().optional(),
  /**
   * The comments that `parts` already contain. `workspace_session_first_message_comments` returns
   * them for a launch with a reserved `sessionId`.
   */
  firstMessageComments: z.array(firstMessageCommentSchema).optional(),
  runtimeKind: runtimeKindSchema,
  runtimeProfileId: runtimeProfileIdSchema.optional(),
  selectedModel: agentSessionModelSelectionSchema.nullable(),
  customAgentRoleId: z.string().min(1).nullable(),
  parts: agentSessionControlSendInputSchema.shape.parts,
  mcpServerOverrides: sessionMcpServerOverridesSchema.optional(),
};
const repositoryLaunchFields = {
  ...workspaceSessionLaunchBaseFields,
  targetBranch: gitTargetBranchSchema,
};

export const workspaceSessionLaunchRequestSchema = z
  .discriminatedUnion("location", [
    z.strictObject({
      ...repositoryLaunchFields,
      location: z.literal("local_repo_root"),
    }),
    z.strictObject({
      ...repositoryLaunchFields,
      location: z.literal("local_worktree"),
      worktree: workspaceSessionWorktreeInputSchema,
    }),
    z.strictObject({
      ...repositoryLaunchFields,
      location: z.literal("existing_worktree"),
      existingWorktree: z.strictObject({
        workingDirectory: workspaceSessionWorkingDirectorySchema,
      }),
    }),
    /** A No project session. The runner creates its folder. */
    z.strictObject({
      ...workspaceSessionLaunchBaseFields,
      location: z.literal("session_folder"),
    }),
  ])
  .refine(
    (input) => (input.location === "session_folder") === isNoProjectWorkspace(input.workspaceId),
    {
      path: ["location"],
      message: "Only a No project session works in a session folder.",
    },
  )
  .refine(
    (input) =>
      input.location === "session_folder" ||
      workspaceSessionAllowsTargetBranch(input.location, input.targetBranch),
    {
      path: ["targetBranch"],
      message: WORKSPACE_SESSION_UPSTREAM_TARGET_MESSAGE,
    },
  )
  .refine(
    (input) =>
      input.selectedModel === null || input.selectedModel.runtimeKind === input.runtimeKind,
    {
      path: ["selectedModel", "runtimeKind"],
      message: "Model Runtime must match the Workspace Session Runtime.",
    },
  )
  .refine(
    (input) =>
      input.selectedModel === null ||
      input.selectedModel.runtimeKind !== input.runtimeKind ||
      matchesSessionRuntimeProfile(
        input.runtimeKind,
        input.runtimeProfileId,
        input.selectedModel.runtimeProfileId,
      ),
    {
      path: ["selectedModel", "runtimeProfileId"],
      message: "Model runtime profile must match the Workspace Session runtime profile.",
    },
  );
export type WorkspaceSessionLaunchRequest = z.infer<typeof workspaceSessionLaunchRequestSchema>;
export const workspaceSessionLaunchResultSchema = sessionLaunchResultSchema.extend({
  sessionId: z.string().min(1).optional(),
  record: workspaceSessionSchema.optional(),
});
export type WorkspaceSessionLaunchResult = z.infer<typeof workspaceSessionLaunchResultSchema>;
