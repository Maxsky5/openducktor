import { z } from "zod";
import {
  BROWSER_OPERATIONS,
  HTML_PREVIEW_OPERATIONS,
} from "./runner-operations/browser-operation-schemas";
import {
  FILESYSTEM_OPERATIONS,
  REPOSITORY_FILE_OPERATIONS,
  WORKTREE_FILE_OPERATIONS,
} from "./runner-operations/file-operation-schemas";
import { GIT_OPERATIONS } from "./runner-operations/git-operation-schemas";
import { LIFECYCLE_OPERATIONS } from "./runner-operations/lifecycle-operation-schemas";
import { LIVE_OPERATIONS } from "./runner-operations/live-operation-schemas";
import { MCP_SERVER_REQUESTS } from "./runner-operations/mcp-request-schemas";
import {
  BRANCH_CLAIM_OPERATIONS,
  CHECKOUT_OPERATIONS,
  RUNNER_SETTINGS_OPERATIONS,
} from "./runner-operations/runner-store-operation-schemas";
import {
  RUNTIME_OPERATIONS,
  RUNTIME_QUERY_OPERATIONS,
  WORKTREE_GATE_OPERATIONS,
} from "./runner-operations/runtime-operation-schemas";
import {
  RUNTIME_PROFILE_OPERATIONS,
  USAGE_OPERATIONS,
  USAGE_SERVER_REQUESTS,
} from "./runner-operations/runtime-settings-operation-schemas";
import {
  RUNTIME_HOST_OPERATIONS,
  RUNTIME_HOST_SERVER_REQUESTS,
} from "./runner-operations/runtime-host-operation-schemas";
import { SERVER_READ_REQUESTS } from "./runner-operations/server-read-request-schemas";
import { TASK_CLEANUP_OPERATIONS } from "./runner-operations/task-cleanup-operation-schemas";
import { TASK_GIT_OPERATIONS } from "./runner-operations/task-git-operation-schemas";
import {
  CLAUDE_SESSION_OPERATIONS,
  RUNTIME_ADMISSION_OPERATIONS,
  SESSION_IMPORT_OPERATIONS,
  SESSION_MCP_OPERATIONS,
} from "./runner-operations/session-tool-operation-schemas";
import { SESSION_FACT_OPERATIONS } from "./runner-operations/session-fact-schemas";
import { SESSION_AUTOMATION_SERVER_REQUESTS } from "./runner-operations/session-automation-schemas";
import { SESSION_FOLDER_OPERATIONS } from "./runner-operations/session-folder-operation-schemas";
import {
  ROLE_POLICY_OPERATIONS,
  SESSION_SERVER_REQUESTS,
} from "./runner-operations/session-request-schemas";
import {
  ATTACHMENT_OPERATIONS,
  QUEUE_ATTACHMENT_OPERATIONS,
  TERMINAL_OPERATIONS,
} from "./runner-operations/workspace-tool-operation-schemas";
import {
  CHECKOUT_READ_OPERATIONS,
  SESSION_WORKTREE_OPERATIONS,
  WORKTREE_START_OPERATIONS,
} from "./runner-operations/worktree-start-operation-schemas";
import {
  emptyOperationInputSchema,
  voidOperationResultSchema,
  type ReadonlyInput,
  type RunnerLinkOperationSchema,
} from "./runner-operations/runner-operation-base";

export * from "./runner-operations/browser-operation-schemas";
export * from "./runner-operations/file-operation-schemas";
export * from "./runner-operations/git-operation-schemas";
export * from "./runner-operations/lifecycle-operation-schemas";
export * from "./runner-operations/live-operation-schemas";
export * from "./runner-operations/mcp-request-schemas";
export * from "./runner-operations/runner-operation-base";
export * from "./runner-operations/runner-store-operation-schemas";
export * from "./runner-operations/runtime-operation-schemas";
export * from "./runner-operations/runtime-host-operation-schemas";
export * from "./runner-operations/runtime-settings-operation-schemas";
export * from "./runner-operations/server-read-request-schemas";
export * from "./runner-operations/session-automation-schemas";
export * from "./runner-operations/session-fact-schemas";
export * from "./runner-operations/session-folder-operation-schemas";
export * from "./runner-operations/session-request-schemas";
export * from "./runner-operations/session-tool-operation-schemas";
export * from "./runner-operations/task-cleanup-operation-schemas";
export * from "./runner-operations/task-git-operation-schemas";
export * from "./runner-operations/workspace-tool-operation-schemas";
import { TRANSFER_OPERATIONS } from "./runner-operations/transfer-schemas";
export * from "./runner-operations/transfer-schemas";
export * from "./runner-operations/worktree-start-operation-schemas";

/**
 * The server calls these operations on a runner. Each family adds its operations here, so one map
 * types the server port and the runner handlers.
 */
export const RUNNER_OPERATIONS = {
  ...TRANSFER_OPERATIONS,
  /** The runner answers when it takes operations. */
  "runner.ping": {
    input: emptyOperationInputSchema,
    result: voidOperationResultSchema,
    access: "read",
  },
  ...GIT_OPERATIONS,
  ...WORKTREE_FILE_OPERATIONS,
  ...REPOSITORY_FILE_OPERATIONS,
  ...FILESYSTEM_OPERATIONS,
  ...LIVE_OPERATIONS,
  ...LIFECYCLE_OPERATIONS,
  ...ROLE_POLICY_OPERATIONS,
  ...RUNTIME_OPERATIONS,
  ...RUNTIME_QUERY_OPERATIONS,
  ...WORKTREE_GATE_OPERATIONS,
  ...CHECKOUT_OPERATIONS,
  ...RUNNER_SETTINGS_OPERATIONS,
  ...BRANCH_CLAIM_OPERATIONS,
  ...ATTACHMENT_OPERATIONS,
  ...QUEUE_ATTACHMENT_OPERATIONS,
  ...TERMINAL_OPERATIONS,
  ...RUNTIME_PROFILE_OPERATIONS,
  ...USAGE_OPERATIONS,
  ...RUNTIME_HOST_OPERATIONS,
  ...BROWSER_OPERATIONS,
  ...HTML_PREVIEW_OPERATIONS,
  ...SESSION_FACT_OPERATIONS,
  ...RUNTIME_ADMISSION_OPERATIONS,
  ...SESSION_IMPORT_OPERATIONS,
  ...CLAUDE_SESSION_OPERATIONS,
  ...SESSION_MCP_OPERATIONS,
  ...TASK_CLEANUP_OPERATIONS,
  ...TASK_GIT_OPERATIONS,
  ...CHECKOUT_READ_OPERATIONS,
  ...WORKTREE_START_OPERATIONS,
  ...SESSION_WORKTREE_OPERATIONS,
  ...SESSION_FOLDER_OPERATIONS,
} satisfies Record<string, RunnerLinkOperationSchema>;

/** Losing a read leaves no change pending. Every other operation counts as a write. */
export const RUNNER_READ_OPERATIONS: ReadonlySet<string> = new Set(
  Object.entries(RUNNER_OPERATIONS)
    .filter(([, operation]) => "access" in operation)
    .map(([name]) => name),
);

export type RunnerOperationName = keyof typeof RUNNER_OPERATIONS;
/** These operations need durable acceptance and recovery on both ends of a runner link. */
export const RUNNER_REPLAY_OPERATIONS: ReadonlySet<string> = new Set<RunnerOperationName>([
  "live.startSession",
  "live.forkSession",
  "live.resumeSession",
  "live.continueInterruptedTurn",
  "live.sendUserMessage",
  "live.controlGoal",
  "queueAttachments.list",
]);

export type RunnerOperationInput<Name extends RunnerOperationName> = ReadonlyInput<
  z.input<(typeof RUNNER_OPERATIONS)[Name]["input"]>
>;
export type RunnerOperationResult<Name extends RunnerOperationName> = z.output<
  (typeof RUNNER_OPERATIONS)[Name]["result"]
>;
/** The event of a running operation, or `never` for an operation without events. */
export type RunnerOperationEvent<Name extends RunnerOperationName> =
  (typeof RUNNER_OPERATIONS)[Name] extends { event: infer Event extends z.ZodType }
    ? z.output<Event>
    : never;

/** A runner calls these requests on the server. */
export const SERVER_REQUESTS = {
  ...MCP_SERVER_REQUESTS,
  ...SERVER_READ_REQUESTS,
  ...SESSION_SERVER_REQUESTS,
  ...SESSION_AUTOMATION_SERVER_REQUESTS,
  ...USAGE_SERVER_REQUESTS,
  ...RUNTIME_HOST_SERVER_REQUESTS,
} satisfies Record<string, RunnerLinkOperationSchema>;

export type ServerRequestName = keyof typeof SERVER_REQUESTS;
export type ServerRequestInput<Name extends ServerRequestName> = ReadonlyInput<
  z.input<(typeof SERVER_REQUESTS)[Name]["input"]>
>;
export type ServerRequestResult<Name extends ServerRequestName> = z.output<
  (typeof SERVER_REQUESTS)[Name]["result"]
>;
/** The event of a running server request, or `never` for a request without events. */
export type ServerRequestEvent<Name extends ServerRequestName> =
  (typeof SERVER_REQUESTS)[Name] extends { event: infer Event extends z.ZodType }
    ? z.output<Event>
    : never;

/**
 * The typed error of a failed operation. The calling end of the link rebuilds the error class of
 * a known tag from these fields of the error response, so its error handling stays the same.
 * `hostErrorClass` names a subclass that shares its tag with other classes, such as an
 * `AgentSessionMessageAcceptedError`, so the calling end rebuilds that exact class.
 */
export const runnerLinkErrorSchema = z.object({
  hostErrorTag: z.string().min(1),
  hostErrorClass: z.string().min(1).optional(),
  hostErrorFields: z.record(z.string(), z.json()),
});
