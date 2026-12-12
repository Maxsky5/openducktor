import { expect, test } from "bun:test";
import { hostErrorResponseSchema } from "@openducktor/contracts";
import {
  HostOperationError,
  HostPathAccessError,
  HostResourceError,
  HostValidationError,
  SettingsFileError,
} from "../../effect/host-errors";
import {
  AgentSessionAcceptanceUnknownError,
  AgentSessionBusyError,
  AgentSessionCommandAcceptedError,
  AgentSessionMessageAcceptedError,
  AgentSessionMessageRejectedError,
} from "../../ports/agent-session-send-error";
import { AgentSessionResumeError } from "../../ports/agent-session-resume-error";
import { RepositoryFileConflictError } from "../../ports/repository-files-port";
import { SessionOperationError } from "../../ports/session-operation-error";
import { decodeRunnerLinkError, encodeRunnerLinkError } from "./runner-link-error-codec";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import {
  WorktreeActionStartError,
  WorktreeKeptForRunningActionsError,
} from "../../application/actions/worktree-action-runner";
import { RepoActionHasNoCommandError } from "../../application/actions/repo-action-command";
import { TerminalServiceError } from "../../application/terminals/terminal-service-error";

/** Sends an error as JSON, the way a runner link sends a failed operation. */
const crossLink = (error: Error) =>
  decodeRunnerLinkError(
    "test",
    hostErrorResponseSchema.parse(JSON.parse(JSON.stringify(encodeRunnerLinkError(error)))),
  );

const ref = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "codex" as const,
  workingDirectory: "/repo",
  externalSessionId: "thread-1",
};
const storeGone = new Error("The store is gone.");
const commandAccepted = new AgentSessionCommandAcceptedError(
  { sessionRef: ref, acceptedCommand: { type: "command_accepted", commandName: "goal" } },
  storeGone,
);
const messageAccepted = new AgentSessionMessageAcceptedError(
  {
    sessionRef: ref,
    acceptedMessage: {
      type: "user_message",
      externalSessionId: ref.externalSessionId,
      timestamp: "2026-07-16T10:02:00.000Z",
      messageId: "message-1",
      message: "Continue",
      parts: [{ kind: "text", text: "Continue" }],
      state: "queued",
    },
    stage: "live_update",
  },
  storeGone,
);
const observation = {
  ref,
  kind: "submission" as const,
  pending: false,
  nativeOutcome: "not_issued" as const,
};
const terminal = new TerminalServiceError({
  code: "spawn_failed",
  operation: "close",
  message: "Terminal terminal-1 did not stop.",
  terminalId: "terminal-1",
});

test.each<[string, Error, object]>([
  [
    "a validation error",
    new HostValidationError({ field: "workingDirectory", message: "Not in a repository." }),
    { field: "workingDirectory", message: "Not in a repository." },
  ],
  [
    "an operation error with the Node error code of its cause",
    new HostOperationError({
      operation: "filesystem.canonicalize",
      message: "missing",
      cause: Object.assign(new Error("missing"), { code: "ENOENT" }),
    }),
    { operation: "filesystem.canonicalize", cause: expect.objectContaining({ code: "ENOENT" }) },
  ],
  [
    "a path access error",
    new HostPathAccessError({
      operation: "filesystem.exists",
      path: "/locked",
      message: "Denied.",
    }),
    { path: "/locked", message: "Denied." },
  ],
  [
    "a resource error",
    new HostResourceError({ resource: "task", message: "Task task-9 does not exist." }),
    { resource: "task", message: "Task task-9 does not exist." },
  ],
  [
    "a settings file error",
    new SettingsFileError({ reason: "invalid", path: "/config/config.json", message: "Fix it." }),
    { reason: "invalid", path: "/config/config.json" },
  ],
  [
    "a repository file conflict",
    new RepositoryFileConflictError({ path: "settings.json" }),
    { path: "settings.json" },
  ],
  [
    "a subclass that shares its tag with its base class",
    commandAccepted,
    { failure: commandAccepted.failure, message: commandAccepted.message },
  ],
  ["an accepted message", messageAccepted, { failure: messageAccepted.failure }],
  [
    "a rejected message",
    new AgentSessionMessageRejectedError({ operation: "send", message: "Refused." }),
    { message: "Refused." },
  ],
  [
    "a busy session",
    new AgentSessionBusyError({ message: "A turn runs.", cause: storeGone }),
    { cause: expect.objectContaining({ message: "The store is gone." }) },
  ],
  [
    "an unknown acceptance",
    new AgentSessionAcceptanceUnknownError({
      message: "No answer.",
      messageId: "message-1",
      cause: storeGone,
    }),
    { messageId: "message-1" },
  ],
  [
    "a session operation error",
    new SessionOperationError(observation, storeGone),
    { observation, message: "The store is gone." },
  ],
  [
    "a resume error with its next action",
    new AgentSessionResumeError({
      reason: "live_turn",
      sessionRef: ref,
      operation: "agent-session.resume",
      message: "A turn runs.",
      nativeOutcome: "refused",
    }),
    {
      reason: "live_turn",
      sessionRef: ref,
      resumeOperation: "agent-session.resume",
      nativeOutcome: "refused",
      nextAction:
        "Wait for the live turn to finish, then retry Resume if the turn is still unfinished.",
    },
  ],
  [
    "the base class when only the base class crosses",
    new HostOperationError({ operation: "x", message: "Failed." }),
    { message: "Failed." },
  ],
  [
    "the closed terminals of a terminal error",
    new TerminalServiceError({
      code: "spawn_failed",
      operation: "close_by_task",
      message: "One terminal did not stop.",
      closedTerminalIds: ["terminal-1", "terminal-2"],
    }),
    {
      code: "spawn_failed",
      operation: "close_by_task",
      closedTerminalIds: ["terminal-1", "terminal-2"],
    },
  ],
  [
    "the terminal errors of a worktree that a rollback kept",
    new WorktreeKeptForRunningActionsError({
      worktreePath: "/worktrees/task-1",
      branch: "odt/task-1",
      terminalIds: ["terminal-1"],
      message: "The worktree stays while its action runs.",
      cause: [terminal],
    }),
    {
      worktreePath: "/worktrees/task-1",
      terminalIds: ["terminal-1"],
      cause: [expect.any(TerminalServiceError)],
    },
  ],
  [
    "the terminal cause of a worktree action that did not start",
    new WorktreeActionStartError({
      actionName: "Install",
      message: "Not started.",
      cause: terminal,
    }),
    { actionName: "Install", cause: expect.any(TerminalServiceError) },
  ],
  [
    "the command cause of a worktree action that did not start",
    new WorktreeActionStartError({
      actionName: "Install",
      message: "Not started.",
      cause: new RepoActionHasNoCommandError({
        actionName: "Install",
        message: 'Action "Install" has no command to run.',
      }),
    }),
    { actionName: "Install", cause: expect.any(RepoActionHasNoCommandError) },
  ],
])("the runner link keeps %s", (_error, sent, fields) => {
  const read = crossLink(sent);

  expect(read.constructor).toBe(sent.constructor);
  expect(read).toMatchObject(fields);
});
