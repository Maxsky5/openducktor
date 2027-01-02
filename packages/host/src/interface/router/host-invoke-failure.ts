import { readRunnerFailure } from "../../application/runners/runner-failure";
import {
  gitlabAccountRefusedDetailsSchema,
  hostInvokeFailureSchema,
  routineSettingRefusedDetailsSchema,
  workflowDraftStaleDetailsSchema,
  workflowNotFoundDetailsSchema,
  type AgentSessionResumeFailure,
  type HostErrorDetails,
  type HostErrorResponse,
  type HostInvokeFailure,
} from "@openducktor/contracts";
import { z } from "zod";
import { backgroundOperationFailureProgress } from "../../application/operation-progress/background-operation-progress";
import { RuntimeQueryError } from "../../ports/runtime-query-error";
import {
  AgentSessionMessageAcceptedError,
  AgentSessionCommandAcceptedError,
} from "../../ports/agent-session-send-error";
import { AgentSessionResumeError } from "../../ports/agent-session-resume-error";
import { WorkspaceTextFileWriteError } from "../../application/filesystem/workspace-text-file-service";
import {
  TerminalServiceError,
  terminalServiceErrorToFailure,
} from "../../application/terminals/terminal-service";
import {
  BrowserServiceError,
  browserServiceErrorToFailure,
} from "../../application/browser/browser-service-error";
import { TaskAssetError, taskAssetErrorToFailure } from "../../effect/task-asset-error";
import { CodexSessionHistoryError } from "../../ports/codex-session-history-error";
import {
  errorMessage,
  HostOperationError,
  HostValidationError,
  RunnerOperationError,
  readRuntimeOperationFailure,
} from "../../effect/host-errors";
import { SessionOperationError } from "../../ports/session-operation-error";
import { WorkflowIntentRejectedError } from "../../ports/workflow-intent-rejected-error";
import { startupFailureProgress } from "../../application/agent-sessions/session-startup-progress";

/** The validation details that clients act on. Other details stay on the host. */
const clientErrorDetailsSchema = z.discriminatedUnion("reason", [
  workflowDraftStaleDetailsSchema,
  workflowNotFoundDetailsSchema,
  gitlabAccountRefusedDetailsSchema,
  routineSettingRefusedDetailsSchema,
]);

/**
 * The error response of the other end of a runner link that a failure carries: the failure
 * itself, or the `HostOperationError` that wraps it. The client gets this response unchanged.
 */
const runnerResponseOf = (cause: unknown): HostErrorResponse | undefined => {
  if (cause instanceof RunnerOperationError) return cause.response;
  if (cause instanceof HostOperationError && cause.cause instanceof RunnerOperationError)
    return cause.cause.response;
  return undefined;
};

/** The details of a host error that a client acts on, or undefined. */
export const hostErrorDetailsFromError = (cause: unknown): HostErrorDetails | undefined => {
  if (!(cause instanceof HostValidationError)) return undefined;
  const parsed = clientErrorDetailsSchema.safeParse(cause.details);
  return parsed.success ? parsed.data : undefined;
};

export const hostInvokeFailureFromError = (cause: unknown): HostInvokeFailure | undefined => {
  const runnerResponse = runnerResponseOf(cause);
  if (runnerResponse) return runnerResponse.failure;
  const runnerFailure = readRunnerFailure(cause);
  const failure: HostInvokeFailure | undefined = runnerFailure
    ? { kind: "runner", runnerFailure }
    : mapHostInvokeFailure(cause);
  const startupProgress = startupFailureProgress(cause);
  if (!startupProgress) return failure;
  return failure ? { ...failure, startupProgress } : { kind: "session_startup", startupProgress };
};

const mapHostInvokeFailure = (cause: unknown): HostInvokeFailure | undefined => {
  if (cause instanceof SessionOperationError)
    return { kind: "session_operation", observation: cause.observation };
  if (cause instanceof WorkflowIntentRejectedError) return { kind: "workflow_intent_rejected" };
  if (cause instanceof HostOperationError && cause.details?.hostInvokeFailure !== undefined) {
    return hostInvokeFailureSchema.parse(cause.details.hostInvokeFailure);
  }
  if (cause instanceof AgentSessionCommandAcceptedError) return cause.failure;
  if (cause instanceof RuntimeQueryError) {
    return { kind: "runtime_query", runtimeQueryFailure: cause.failure };
  }
  if (cause instanceof AgentSessionMessageAcceptedError) {
    return cause.failure;
  }
  if (cause instanceof AgentSessionResumeError) {
    const agentSessionResumeFailure: AgentSessionResumeFailure = {
      reason: cause.reason,
      sessionRef: cause.sessionRef,
      operation: cause.resumeOperation,
      message: cause.message,
      nextAction: cause.nextAction,
    };
    if (cause.nativeOutcome) agentSessionResumeFailure.nativeOutcome = cause.nativeOutcome;
    if (cause.cause instanceof Error) {
      agentSessionResumeFailure.cause = cause.cause.message;
    }
    return { kind: "agent_session_resume", agentSessionResumeFailure };
  }
  if (cause instanceof HostValidationError && cause.field === "confirmStop") {
    return { kind: "workspace_session_confirmation", field: cause.field };
  }
  if (
    cause instanceof HostValidationError &&
    (cause.field === "worktree.name" || cause.field === "worktree.branchName")
  ) {
    return { kind: "workspace_session_validation", field: cause.field };
  }
  if (cause instanceof WorkspaceTextFileWriteError) {
    return {
      kind: "workspace_text_file_write",
      workspaceTextFileWriteFailure: cause.failure,
    };
  }
  if (cause instanceof BrowserServiceError) {
    return { kind: "browser", browserFailure: browserServiceErrorToFailure(cause) };
  }
  if (cause instanceof TerminalServiceError) {
    return {
      kind: "terminal",
      terminalFailure: terminalServiceErrorToFailure(cause),
    };
  }
  if (cause instanceof TaskAssetError) {
    return {
      kind: "task_asset",
      taskAssetFailure: taskAssetErrorToFailure(cause),
    };
  }
  if (cause instanceof CodexSessionHistoryError) {
    return {
      kind: "session_history",
      sessionHistoryFailure: cause.failure,
    };
  }
  return readRuntimeOperationFailure(cause);
};

/** The error payload of a host command that ran and failed. */
export const hostErrorResponse = (cause: unknown): HostErrorResponse => {
  // A runner error goes to the client unchanged.
  const runnerResponse = runnerResponseOf(cause);
  if (runnerResponse) return runnerResponse;
  const response: HostErrorResponse = {};
  // An error without a message, such as a tagged error with only data fields, sends none.
  const message = errorMessage(cause);
  if (message.trim().length > 0) response.message = message;
  const failure = hostInvokeFailureFromError(cause);
  if (failure) response.failure = failure;
  const details = hostErrorDetailsFromError(cause);
  if (details) response.details = details;
  const progress = backgroundOperationFailureProgress(cause);
  if (progress) response.operationProgress = progress;
  return response;
};

/** The reply of a command that ran and failed. */
export const hostCommandFailure = (cause: unknown, encode = hostErrorResponse) => ({
  error: { kind: "host" as const, response: encode(cause) },
});
