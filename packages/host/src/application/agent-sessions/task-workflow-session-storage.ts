import {
  defaultRuntimeProfileId,
  type AgentSessionLiveRef,
  type AgentSessionControlStopInput,
  type AgentSessionControlSummary,
  type AgentSessionRecord,
  type AgentSessionWorkflowScope,
  type AgentTranscriptModelSelection,
  type RuntimeProfileId,
  type SessionMcpServerOverrides,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { startupStep, updateStartup } from "./session-startup-progress";
import { TaskSessionOwnershipCommittedError } from "./task-session-ownership-error";
import {
  HostValidationError,
  type HostError,
  toHostOperationError,
} from "../../effect/host-errors";
import type { TaskService } from "../tasks/task-service";

type WorkflowSessionInput = {
  sessionScope: AgentSessionWorkflowScope;
  runtimeProfileId?: RuntimeProfileId | undefined;
  model: AgentTranscriptModelSelection | undefined;
  selectedModel: AgentSessionRecord["selectedModel"] | undefined;
  mcpServerOverrides?: SessionMcpServerOverrides | undefined;
  summary: AgentSessionControlSummary;
};

export const toControlSessionRef = (
  workspaceId: string,
  summary: AgentSessionControlSummary,
): AgentSessionControlStopInput => ({
  runnerId: summary.runnerId,
  workspaceId,
  runtimeKind: summary.runtimeKind,
  workingDirectory: summary.workingDirectory,
  externalSessionId: summary.externalSessionId,
});

export const storeWorkflowSession = <Saved, Failure>(
  save: (input: Parameters<TaskService["agentSessionUpsert"]>[0]) => Effect.Effect<Saved, Failure>,
  input: WorkflowSessionInput,
): Effect.Effect<Saved, HostError> => {
  const record = workflowSessionRecord(input);
  const ownership = {
    state: "saved",
    target: { kind: "task", record: record.session, runtimeSession: input.summary },
  } as const;
  return startupStep({ id: "save", label: "Save task session" }, save(record)).pipe(
    Effect.tap(() => updateStartup((progress) => progress.ownership(ownership))),
    Effect.tapError((failure) =>
      updateStartup((progress) =>
        progress.ownership(
          failure instanceof TaskSessionOwnershipCommittedError ? ownership : { state: "unknown" },
        ),
      ),
    ),
    Effect.mapError((cause) =>
      cause instanceof TaskSessionOwnershipCommittedError
        ? cause
        : toHostOperationError(cause, "task-workflow-session.create", {
            workspaceId: input.sessionScope.workspaceId,
            taskId: input.sessionScope.taskId,
          }),
    ),
  );
};

export const findWorkflowSession = (
  records: readonly AgentSessionRecord[],
  role: string,
  ref: Pick<AgentSessionRecord, "externalSessionId" | "runtimeKind" | "workingDirectory">,
): AgentSessionRecord | undefined =>
  records.find(
    (record) =>
      record.role === role &&
      record.externalSessionId === ref.externalSessionId &&
      record.runtimeKind === ref.runtimeKind &&
      record.workingDirectory === ref.workingDirectory,
  );

export const readStoredWorkflowSession = (
  tasks: Pick<TaskService, "agentSessionsList">,
  input: AgentSessionLiveRef & { sessionScope: AgentSessionWorkflowScope },
  operation: "read-fork" | "read-resume" | "send" | "update-model",
): Effect.Effect<AgentSessionRecord, HostError> => {
  const scope = input.sessionScope;
  return tasks
    .agentSessionsList({
      workspaceId: scope.workspaceId,
      taskId: scope.taskId,
    })
    .pipe(
      Effect.mapError((cause) =>
        toHostOperationError(cause, `task-workflow-session.${operation}`, {
          workspaceId: scope.workspaceId,
          taskId: scope.taskId,
          externalSessionId: input.externalSessionId,
        }),
      ),
      Effect.flatMap((sessions) =>
        Effect.gen(function* () {
          const stored = findWorkflowSession(sessions, scope.role, input);
          if (!stored)
            return yield* new HostValidationError({
              field: "externalSessionId",
              message: `Task '${scope.taskId}' does not own session '${input.externalSessionId}' for role '${scope.role}'.`,
              details: {
                workspaceId: scope.workspaceId,
                taskId: scope.taskId,
                externalSessionId: input.externalSessionId,
              },
            });
          if (operation === "read-resume")
            yield* updateStartup((progress) =>
              progress.ownership({ state: "saved", target: { kind: "task", record: stored } }),
            );
          return stored;
        }),
      ),
    );
};

export const workflowSessionRecord = (input: WorkflowSessionInput) => {
  const runtimeProfileId =
    input.runtimeProfileId ??
    input.model?.runtimeProfileId ??
    input.selectedModel?.runtimeProfileId ??
    defaultRuntimeProfileId(input.summary.runtimeKind);
  const session: AgentSessionRecord = {
    runnerId: input.summary.runnerId,
    externalSessionId: input.summary.externalSessionId,
    role: input.sessionScope.role,
    startedAt: input.summary.startedAt,
    runtimeKind: input.summary.runtimeKind,
    runtimeProfileId,
    workingDirectory: input.summary.workingDirectory,
    selectedModel: input.model
      ? { ...input.model, runtimeKind: input.summary.runtimeKind, runtimeProfileId }
      : input.selectedModel
        ? { ...input.selectedModel, runtimeProfileId }
        : null,
  };
  if (input.mcpServerOverrides && Object.keys(input.mcpServerOverrides).length > 0) {
    session.mcpServerOverrides = input.mcpServerOverrides;
  }
  return {
    workspaceId: input.sessionScope.workspaceId,
    taskId: input.sessionScope.taskId,
    session,
  };
};
