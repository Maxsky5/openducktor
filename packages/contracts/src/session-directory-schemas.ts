import { z } from "zod";
import { runnerIdSchema } from "./runner-id-schemas";
import { knownRuntimeKindSchema } from "./runtime-kind-schemas";
import { runtimeProfileIdSchema } from "./runtime-profile-id-schema";
import { formatSessionId, sessionAddressSchema } from "./session-link";
import { workspaceIdSchema } from "./workspace-id-schemas";

export const SESSION_DIRECTORY_MAX_LIMIT = 100;
export const SESSION_DIRECTORY_QUERY_MAX_LENGTH = 256;

export const sessionDirectoryStatusSchema = z.enum([
  "running",
  "waiting_for_input",
  "idle",
  "error",
  "not_attached",
]);
export type SessionDirectoryStatus = z.infer<typeof sessionDirectoryStatusSchema>;

/** The model that a session uses: its provider, its model, and its effort. */
export const sessionDirectoryModelSchema = z.strictObject({
  providerId: z.string().min(1),
  modelId: z.string().min(1),
  variant: z.string().min(1).optional(),
});

/**
 * One managed session of a workspace: a task session or a chat. A runtime handoff chain is one
 * entry, for its active session.
 */
export const sessionDirectoryEntrySchema = z.strictObject({
  sessionId: z.string().min(1),
  link: z.string().min(1),
  sideChat: z
    .strictObject({
      id: z.string().min(1),
      parent: sessionAddressSchema,
      parentTitle: z.string(),
      /** Compact label of the parent task session within its task, such as `Planner #1`. */
      parentShortTitle: z.string().min(1).optional(),
      delegated: z.literal(true).optional(),
    })
    .optional(),
  address: sessionAddressSchema,
  /** The name of the workspace of the session, as the workspace list shows it. */
  workspaceName: z.string(),
  displayName: z.string(),
  kind: z.enum(["task", "workspace"]),
  taskId: z.string().min(1).optional(),
  role: z.string().min(1).optional(),
  /** Human-readable role label of a task session, such as `Planner` or `Spec`. */
  roleLabel: z.string().min(1).optional(),
  /** 1-based chronological sequence number among active sessions of the same task and role. */
  roleSessionNumber: z.number().int().min(1).optional(),
  /** True on relevance searches when the entry belongs to the active task or chat family. */
  inCurrentContext: z.boolean().optional(),
  /** The runner that runs the session. */
  runnerId: runnerIdSchema,
  runtimeKind: knownRuntimeKindSchema,
  /** The runtime profile that runs the session, when its record names one. */
  runtimeProfileId: runtimeProfileIdSchema.optional(),
  /** The model that the session uses, when its record names one. */
  model: sessionDirectoryModelSchema.optional(),
  externalSessionId: z.string().min(1),
  workingDirectory: z.string(),
  status: sessionDirectoryStatusSchema,
  lastActivityAt: z.string(),
  archived: z.boolean(),
});
export type SessionDirectoryEntry = z.infer<typeof sessionDirectoryEntrySchema>;

export const sessionDirectorySearchContextSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("task"),
    taskId: z.string().trim().min(1),
    externalSessionId: z.string().trim().min(1).optional(),
  }),
  z.strictObject({
    kind: z.literal("workspace"),
    workspaceSessionId: z.string().trim().min(1),
  }),
]);
export type SessionDirectorySearchContext = z.infer<typeof sessionDirectorySearchContextSchema>;

/** The OpenDucktor session ID named by a search context, or null for an unstarted task context. */
export const sessionDirectoryContextSessionId = (
  context: SessionDirectorySearchContext | null | undefined,
): string | null => {
  if (!context) return null;
  if (context.kind === "workspace") {
    return formatSessionId({ kind: "workspace", workspaceSessionId: context.workspaceSessionId });
  }
  if (context.externalSessionId === undefined) return null;
  return formatSessionId({
    kind: "task",
    taskId: context.taskId,
    externalSessionId: context.externalSessionId,
  });
};

export const sessionDirectoryListInputSchema = z.strictObject({
  workspaceId: workspaceIdSchema,
  /** Search text. Matching ignores case and accents. */
  query: z.string().max(SESSION_DIRECTORY_QUERY_MAX_LENGTH).optional(),
  taskId: z.string().trim().min(1).optional(),
  /** Active composer context used for `order: "relevance"` ranking and self-exclusion. */
  context: sessionDirectorySearchContextSchema.optional(),
  /** OpenDucktor session IDs. An ID without an entry in the result is not available. */
  sessionIds: z.array(z.string().min(1)).max(SESSION_DIRECTORY_MAX_LIMIT).optional(),
  includeSideChats: z.boolean().optional(),
  includeArchived: z.boolean().optional(),
  /**
   * Searches the sessions of every open workspace. The sessions of `workspaceId` rank ahead of
   * other workspaces. A lookup by `sessionIds` ignores it.
   */
  allWorkspaces: z.boolean().optional(),
  /** Leaves No project out of `allWorkspaces`. The host sets it for a client that cannot show it. */
  hideNoProject: z.boolean().optional(),
  order: z.enum(["relevance", "recent"]),
  limit: z.number().int().min(1).max(SESSION_DIRECTORY_MAX_LIMIT),
  cursor: z.string().min(1).optional(),
});
export type SessionDirectoryListInput = z.infer<typeof sessionDirectoryListInputSchema>;

export const sessionDirectoryListResultSchema = z.strictObject({
  entries: z.array(sessionDirectoryEntrySchema),
  nextCursor: z.string().nullable(),
  total: z.number().int().nonnegative(),
  /**
   * For a `sessionIds` request: the entry session ID of each requested ID that has an entry. An
   * earlier member of a runtime handoff chain maps to the active session of its chain.
   */
  matches: z.record(z.string(), z.string()).optional(),
});
export type SessionDirectoryListResult = z.infer<typeof sessionDirectoryListResultSchema>;
