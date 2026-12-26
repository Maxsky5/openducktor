import { runnerIdSchema } from "./runner-id-schemas";
import { z } from "zod";
import { DRAFT_OWNER_ISSUE, draftOwnerFlagSchema } from "./draft-owner-flag";
import { withMaxUtf16Length } from "./string-schemas";

const terminalCommandFailureDetailsSchema = z.record(z.string(), z.json());

export const TERMINAL_ID_MAX_LENGTH = 128;
export const terminalIdSchema = withMaxUtf16Length(
  z.string().trim().min(1),
  TERMINAL_ID_MAX_LENGTH,
);
export const terminalTaskIdSchema = z.string().trim().min(1);
const terminalWorkspaceIdSchema = z.string().trim().min(1);
const terminalSessionIdSchema = z.string().trim().min(1);

const taskTerminalContextSchema = z
  .object({
    workspaceId: terminalWorkspaceIdSchema,
    taskId: terminalTaskIdSchema,
  })
  .strict();
const workspaceSessionTerminalContextSchema = z
  .object({
    kind: z.literal("workspace_session"),
    workspaceId: terminalWorkspaceIdSchema,
    sessionId: terminalSessionIdSchema,
  })
  .strict();

export const terminalContextSchema = z.union([
  z.object({}).strict(),
  taskTerminalContextSchema,
  workspaceSessionTerminalContextSchema,
]);
export type TerminalContext = z.infer<typeof terminalContextSchema>;

export const terminalOwnedContextSchema = z.union([
  taskTerminalContextSchema,
  workspaceSessionTerminalContextSchema,
]);
export type TerminalOwnedContext = z.infer<typeof terminalOwnedContextSchema>;

export const terminalLaunchSpecSchema = z
  .object({
    /** The runner that runs the terminal. */
    runnerId: runnerIdSchema,
    workingDir: z.string().trim().min(1),
    context: terminalContextSchema,
  })
  .strict();
export type TerminalLaunchSpec = z.infer<typeof terminalLaunchSpecSchema>;

const terminalOwnedLaunchSpecSchema = terminalLaunchSpecSchema.extend({
  context: terminalOwnedContextSchema,
});
export type TerminalOwnedLaunchSpec = z.infer<typeof terminalOwnedLaunchSpecSchema>;

/** A terminal of one runner. */
export const terminalRefSchema = z
  .object({ runnerId: runnerIdSchema, terminalId: terminalIdSchema })
  .strict();
export type TerminalRef = z.infer<typeof terminalRefSchema>;

export const terminalLifecycleSchema = z.enum([
  "starting",
  "running",
  "exited",
  "closing",
  "close_failed",
]);
export type TerminalLifecycle = z.infer<typeof terminalLifecycleSchema>;

export const terminalExitSchema = z
  .object({
    exitCode: z.number().int().nullable(),
    signal: z.string().min(1).nullable(),
    finalSequence: z.number().int().nonnegative(),
    exitedAt: z.string().min(1),
  })
  .strict();
export type TerminalExit = z.infer<typeof terminalExitSchema>;

export const terminalCommandResultSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("exited"),
    exitCode: z.number().int().nullable(),
    signal: z.string().nullable(),
    outputTail: z.array(z.string()).readonly(),
  }),
  z.strictObject({ type: z.literal("closed"), outputTail: z.array(z.string()).readonly() }),
  z.strictObject({
    type: z.literal("failed"),
    message: z.string(),
    outputTail: z.array(z.string()).readonly(),
  }),
]);
export type TerminalCommandResult = z.infer<typeof terminalCommandResultSchema>;

export const terminalSummarySchema = z
  .object({
    terminalId: terminalIdSchema,
    label: z.string().min(1),
    context: terminalContextSchema,
    initialWorkingDir: z.string().min(1),
    createdAt: z.string().min(1),
    lifecycle: terminalLifecycleSchema,
    exit: terminalExitSchema.nullable(),
    /**
     * `host` marks a terminal that OpenDucktor started without a user request, such as a
     * worktree-creation action. The terminal panel does not open for it.
     */
    startedBy: z.enum(["user", "host"]),
    /**
     * Older hosts send the result of the initial command. Current hosts do not, and clients do not
     * read it. The field stays so that current clients accept terminal lists from older hosts.
     */
    initialCommandResult: terminalCommandResultSchema.optional(),
  })
  .strict();
export type TerminalSummary = z.infer<typeof terminalSummarySchema>;
export type TerminalStartedBy = TerminalSummary["startedBy"];

export const terminalActivitySchema = z
  .object({
    summary: terminalSummarySchema,
    command: z.string().min(1),
    /** True only when the host has the complete command and a shell completion hook. */
    restartable: z.boolean().optional(),
  })
  .strict();
export type TerminalActivity = z.infer<typeof terminalActivitySchema>;

export const terminalFailureCodeSchema = z.enum([
  "invalid_working_directory",
  "working_directory_not_found",
  "working_directory_inaccessible",
  "working_directory_not_directory",
  "task_worktree_unavailable",
  "workspace_session_unavailable",
  "action_not_found",
  "shell_unavailable",
  "unsupported_shell",
  "unsupported_runtime",
  "spawn_failed",
  "terminal_not_found",
  "terminal_forgotten",
  "host_terminal_limit",
  "context_terminal_limit",
  "invalid_input",
  "invalid_grid",
  "confirmation_required",
  "output_overflow",
  "close_failed",
  "authentication_failed",
  "invalid_origin",
  "protocol_error",
  "unsupported_protocol_version",
  "message_too_large",
  "outbound_queue_overflow",
]);
export type TerminalFailureCode = z.infer<typeof terminalFailureCodeSchema>;

export const terminalFailureSchema = z
  .object({
    code: terminalFailureCodeSchema,
    message: z.string().min(1),
    terminalId: terminalIdSchema.optional(),
    workingDir: z.string().min(1).optional(),
    details: terminalCommandFailureDetailsSchema.optional(),
  })
  .strict();
export type TerminalFailure = z.infer<typeof terminalFailureSchema>;

export const terminalCreateRequestSchema = terminalLaunchSpecSchema
  .extend({ draft: draftOwnerFlagSchema })
  .refine(
    ({ context, draft }) => !draft || ("kind" in context && context.kind === "workspace_session"),
    DRAFT_OWNER_ISSUE,
  );
export type TerminalCreateRequest = z.infer<typeof terminalCreateRequestSchema>;

export const terminalRunActionRequestSchema = terminalOwnedLaunchSpecSchema.extend({
  actionId: z.string().trim().min(1),
});
export type TerminalRunActionRequest = z.infer<typeof terminalRunActionRequestSchema>;

export const terminalListFilterSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("all") }).strict(),
  z
    .object({
      kind: z.literal("task"),
      workspaceId: terminalWorkspaceIdSchema,
      taskId: terminalTaskIdSchema,
    })
    .strict(),
  z.object({ kind: z.literal("unassociated") }).strict(),
  z
    .object({
      kind: z.literal("workspace_session"),
      workspaceId: terminalWorkspaceIdSchema,
      sessionId: terminalSessionIdSchema,
    })
    .strict(),
]);
export type TerminalListFilter = z.infer<typeof terminalListFilterSchema>;

export const terminalListRequestSchema = z
  .object({ runnerId: runnerIdSchema, filter: terminalListFilterSchema })
  .strict();
export type TerminalListRequest = z.infer<typeof terminalListRequestSchema>;

export const terminalListResponseSchema = z
  .object({
    hostInstanceId: z.string().min(1),
    revision: z.number().int().nonnegative(),
    terminals: z.array(terminalSummarySchema),
  })
  .strict();
export type TerminalListResponse = z.infer<typeof terminalListResponseSchema>;

export const terminalCreateResponseSchema = z
  .object({
    ref: terminalRefSchema,
    summary: terminalSummarySchema,
    list: terminalListResponseSchema,
  })
  .strict();
export type TerminalCreateResponse = z.infer<typeof terminalCreateResponseSchema>;

export const terminalPreparePathInputRequestSchema = z
  .object({
    runnerId: runnerIdSchema,
    terminalId: terminalIdSchema,
    paths: z
      .array(withMaxUtf16Length(z.string().min(1), 32_768))
      .min(1)
      .max(8),
  })
  .strict();
export type TerminalPreparePathInputRequest = z.infer<typeof terminalPreparePathInputRequestSchema>;

export const terminalPreparePathInputResponseSchema = z
  .object({ text: withMaxUtf16Length(z.string().min(1), 262_144) })
  .strict();
export type TerminalPreparePathInputResponse = z.infer<
  typeof terminalPreparePathInputResponseSchema
>;

export const terminalCloseRequestSchema = z
  .object({
    runnerId: runnerIdSchema,
    terminalId: terminalIdSchema,
    confirmTerminate: z.boolean(),
  })
  .strict();
export type TerminalCloseRequest = z.infer<typeof terminalCloseRequestSchema>;

export const terminalCloseResponseSchema = z.discriminatedUnion("closed", [
  z.object({ closed: z.literal(true), list: terminalListResponseSchema }).strict(),
  z.object({ closed: z.literal(false), confirmationRequired: z.literal(true) }).strict(),
]);
export type TerminalCloseResponse = z.infer<typeof terminalCloseResponseSchema>;

export const terminalRestartRequestSchema = z
  .object({
    runnerId: runnerIdSchema,
    terminalId: terminalIdSchema,
    expectedCommand: withMaxUtf16Length(z.string().min(1), 1024),
  })
  .strict();
export type TerminalRestartRequest = z.infer<typeof terminalRestartRequestSchema>;

export const terminalRestartResponseSchema = z.object({ restarted: z.literal(true) }).strict();
export type TerminalRestartResponse = z.infer<typeof terminalRestartResponseSchema>;
