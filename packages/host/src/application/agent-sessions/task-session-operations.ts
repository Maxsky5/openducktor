import type { AgentSessionControlSummary, SessionMcpServerOverrides } from "@openducktor/contracts";
import { Cause, Effect, Exit, type Scope } from "effect";
import type { PreparedRolePolicy } from "./session-role-policies";
import {
  causeMessage,
  HostOperationError,
  toHostOperationError,
  type HostError,
} from "../../effect/host-errors";
import { resumeAndSaveSession } from "./session-resume";
import type { TaskService, TaskServiceError } from "../tasks/task-service";
import type { TaskRecordData } from "@openducktor/contracts";
import type { TaskStorePort } from "../../ports/task-repository-ports";
import type { TaskWorkflowResolver } from "../../ports/task-workflow-port";
import type { TaskSessionStartPreparationService } from "../tasks/worktrees/task-session-start-preparation-service";
import type { AgentSessionLiveStateService } from "./agent-session-live-state-service";
import type { TaskSessionLifecycleCoordinator } from "../tasks/worktrees/task-session-lifecycle-coordinator";
import { createStartTaskWorkflowSession } from "./task-workflow-session-start";
import {
  readStoredWorkflowSession,
  storeWorkflowSession,
  toControlSessionRef,
} from "./task-workflow-session-storage";
import { TaskSessionOwnershipCommittedError } from "./task-session-ownership-error";
import { validateTaskSessionWorkflowAvailable } from "../tasks/support/task-session-workflow-validation";
import type { SessionMcpService } from "../agent-assets/session-mcp-service";
import type { AgentSessionLiveMcpLaunchOptions } from "./agent-session-live-state-service.types";
import { startupStep, stopStartupSession } from "./session-startup-progress";
import type { AgentSessionWorkflowScope } from "@openducktor/contracts";

export type RuntimeControl = Pick<
  AgentSessionLiveStateService,
  | "startSession"
  | "resumeSession"
  | "forkSession"
  | "sendUserMessage"
  | "updateSessionModel"
  | "stopSession"
  | "releaseSession"
>;

export type TaskLifecycle = Pick<TaskSessionLifecycleCoordinator, "acquireLifecycle">;
/**
 * Reads the task workflow with current role copies and holds the role policy of the session that
 * starts, forks, or resumes now, while the scope is open. A new session has no runtime identity
 * yet, so it passes `externalSessionId: null` and keeps the policy once the runtime returns its
 * identity. Other live sessions keep their policy, so a role save reaches later sessions only.
 */
export type PrepareRolePolicy = (
  scope: AgentSessionWorkflowScope & { repoPath: string; externalSessionId: string | null },
) => Effect.Effect<PreparedRolePolicy, HostError, Scope.Scope>;
export type CanonicalizeRepoPath = (repoPath: string) => Effect.Effect<string, HostError>;
export type PreparedTaskSession = {
  session: AgentSessionControlSummary;
  mcpServerOverrides?: SessionMcpServerOverrides | undefined;
  publish: Effect.Effect<void, TaskServiceError>;
};
export type TaskSessionProgress = {
  checkCanceled: () => Effect.Effect<void, HostError>;
  workStartGuard?: import("@openducktor/core").AgentWorkStartGuard | undefined;
  created: (session: AgentSessionControlSummary) => Effect.Effect<void, HostError>;
  saved: () => void;
  stop: RuntimeControl["stopSession"];
};
export type TaskSessionWrites = {
  saveSession: (
    input: Parameters<TaskService["agentSessionUpsert"]>[0],
  ) => Effect.Effect<{ publish: Effect.Effect<void, TaskServiceError> }, TaskServiceError>;
  applyStartEvent: (input: Parameters<TaskService["applyStartEvent"]>[0]) => Effect.Effect<
    {
      task: TaskRecordData;
      publish: Effect.Effect<void, TaskServiceError>;
    },
    TaskServiceError
  >;
};
export type TaskSessionOperationDependencies = {
  canonicalizeRepoPath: CanonicalizeRepoPath;
  runtime: Pick<
    RuntimeControl,
    "startSession" | "forkSession" | "resumeSession" | "releaseSession"
  >;
  taskReader: Pick<TaskStorePort, "getTask">;
  taskWorkflows: TaskWorkflowResolver;
  prepareRolePolicy: PrepareRolePolicy;
  tasks: Pick<TaskService, "agentSessionsList">;
  taskLifecycle: TaskLifecycle;
  taskSessionStart: Pick<TaskSessionStartPreparationService, "prepare" | "complete">;
  writes: TaskSessionWrites;
  sessionMcp: Pick<SessionMcpService, "resolveStrict" | "resolveLenient">;
};

/** Creates native sessions and saves ownership before returning publication work. */
export const createTaskSessionOperations = (deps: TaskSessionOperationDependencies) => {
  const {
    canonicalizeRepoPath,
    runtime,
    taskReader,
    taskWorkflows,
    tasks,
    taskLifecycle,
    writes,
    prepareRolePolicy,
    sessionMcp,
  } = deps;
  return {
    start: createStartTaskWorkflowSession(deps),
    completeSavedStart: (input: {
      repoPath: string;
      sessionScope: AgentSessionWorkflowScope;
      session: AgentSessionControlSummary;
    }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const repoPath = yield* canonicalizeRepoPath(input.repoPath);
          const scope = input.sessionScope;
          yield* taskLifecycle.acquireLifecycle(repoPath, [scope.taskId], "repair session startup");
          yield* readStoredWorkflowSession(
            tasks,
            { ...input.session, repoPath, sessionScope: scope },
            "read-resume",
          );
          const task = yield* taskReader.getTask({
            workspaceId: scope.workspaceId,
            repoPath,
            taskId: scope.taskId,
          });
          yield* startupStep(
            { id: "workflow", label: "Apply task workflow updates" },
            deps.taskSessionStart.complete(
              {
                workspaceId: scope.workspaceId,
                canonicalRepoPath: repoPath,
                task,
                preparedStatus: task.status,
                role: scope.role,
                runtimeKind: input.session.runtimeKind,
                workingDirectory: input.session.workingDirectory,
                rollback: () => Effect.void,
              },
              (start) =>
                writes.applyStartEvent(start).pipe(
                  Effect.tap(({ publish }) => publish),
                  Effect.map(({ task }) => task),
                ),
            ),
          );
        }),
      ),
    resume: (
      input: Parameters<RuntimeControl["resumeSession"]>[0],
    ): Effect.Effect<PreparedTaskSession, HostError> =>
      Effect.scoped(
        Effect.gen(function* () {
          if (input.sessionScope.kind !== "workflow")
            return yield* runtime
              .resumeSession(input)
              .pipe(Effect.map((session) => ({ session, publish: Effect.void })));
          const scope = input.sessionScope;
          const repoPath = yield* canonicalizeRepoPath(input.repoPath);
          yield* taskLifecycle.acquireLifecycle(repoPath, [scope.taskId], "resume session");
          yield* prepareRolePolicy({
            ...scope,
            repoPath,
            externalSessionId: input.externalSessionId,
          });
          const stored = yield* readStoredWorkflowSession(
            tasks,
            { ...input, repoPath, sessionScope: scope },
            "read-resume",
          );
          const resolvedMcp = stored.mcpServerOverrides
            ? yield* sessionMcp.resolveLenient({
                repoPath,
                runtimeKind: stored.runtimeKind,
                runtimeProfileId: stored.runtimeProfileId,
                sessionDirectory: stored.workingDirectory,
                overrides: stored.mcpServerOverrides,
              })
            : null;
          const nextOverrides = resolvedMcp
            ? resolvedMcp.prunedOverrides
            : stored.mcpServerOverrides;
          return yield* resumeAndSaveSession({
            ref: { ...input, repoPath },
            resume: runtime.resumeSession({
              ...input,
              repoPath,
              runtimeKind: stored.runtimeKind,
              workingDirectory: stored.workingDirectory,
              mcpPlan: resolvedMcp?.plan,
              preLaunchMcpNotices: resolvedMcp?.notices,
            }),
            save: (session) =>
              storeWorkflowSession(writes.saveSession, {
                repoPath,
                sessionScope: scope,
                runtimeProfileId: stored.runtimeProfileId,
                model: input.model,
                selectedModel: stored.selectedModel,
                mcpServerOverrides: nextOverrides,
                summary: session,
              }),
            release: runtime.releaseSession,
          }).pipe(
            Effect.map(({ session, saved }) => ({
              session,
              mcpServerOverrides: nextOverrides,
              publish: saved.publish,
            })),
          );
        }),
      ),
    fork: (
      input: Parameters<RuntimeControl["forkSession"]>[0] & {
        readonly mcpServerOverrides?: SessionMcpServerOverrides | undefined;
      },
      progress: TaskSessionProgress,
    ): Effect.Effect<PreparedTaskSession, HostError> => {
      if (input.sessionScope.kind !== "workflow") {
        return runtime
          .forkSession(input)
          .pipe(Effect.map((session) => ({ session, publish: Effect.void })));
      }
      const scope = input.sessionScope;
      return Effect.scoped(
        Effect.gen(function* () {
          const repoPath = yield* canonicalizeRepoPath(input.repoPath);
          yield* taskLifecycle.acquireLifecycle(repoPath, [scope.taskId], "fork session");
          const rolePolicy = yield* prepareRolePolicy({
            ...scope,
            repoPath,
            externalSessionId: null,
          });
          const task = yield* taskReader
            .getTask({ workspaceId: scope.workspaceId, repoPath, taskId: scope.taskId })
            .pipe(
              Effect.mapError((cause) =>
                toHostOperationError(cause, "task-workflow-session.read-fork-task", {
                  repoPath,
                  taskId: scope.taskId,
                }),
              ),
            );
          if (!input.forkPoint)
            yield* validateTaskSessionWorkflowAvailable(
              taskWorkflows.forTask(task),
              task,
              scope.role,
              repoPath,
            );
          const parent = yield* readStoredWorkflowSession(
            tasks,
            {
              repoPath,
              runtimeKind: input.runtimeKind,
              workingDirectory: input.sourceWorkingDirectory ?? input.workingDirectory,
              externalSessionId: input.parentExternalSessionId,
              sessionScope: scope,
            },
            "read-fork",
          );
          let mcpOverridesToSave: SessionMcpServerOverrides | undefined;
          let mcpLaunchOptions: AgentSessionLiveMcpLaunchOptions = {};
          if (input.forkPoint) {
            if (parent.mcpServerOverrides) {
              const lenient = yield* sessionMcp.resolveLenient({
                repoPath,
                runtimeKind: parent.runtimeKind,
                runtimeProfileId: parent.runtimeProfileId,
                sessionDirectory: parent.workingDirectory,
                overrides: parent.mcpServerOverrides,
              });
              mcpOverridesToSave = lenient.prunedOverrides;
              mcpLaunchOptions = {
                mcpPlan: lenient.plan,
                preLaunchMcpNotices: lenient.notices,
              };
            }
          } else if (input.mcpServerOverrides) {
            const strict = yield* sessionMcp.resolveStrict({
              repoPath,
              runtimeKind: parent.runtimeKind,
              runtimeProfileId: parent.runtimeProfileId,
              sessionDirectory: parent.workingDirectory,
              overrides: input.mcpServerOverrides,
              inheritedOverrides: parent.mcpServerOverrides,
            });
            mcpOverridesToSave = strict.effectiveOverrides;
            mcpLaunchOptions = {
              mcpPlan: strict.plan,
              preLaunchMcpNotices: strict.notices.length > 0 ? strict.notices : undefined,
            };
          }
          const runtimeInput: Parameters<typeof runtime.forkSession>[0] = {
            ...input,
            repoPath,
            runtimeKind: parent.runtimeKind,
            workingDirectory: parent.workingDirectory,
            workStartGuard: progress.workStartGuard ?? input.workStartGuard,
            ...mcpLaunchOptions,
          };
          if (parent.runtimeProfileId) {
            runtimeInput.runtimeProfileId = parent.runtimeProfileId;
          }
          // An interruption must not lose the forked identity, so cleanup can stop the session.
          return yield* Effect.uninterruptible(
            Effect.gen(function* () {
              yield* progress.checkCanceled();
              const summary = yield* startupStep(
                { id: "prepare", label: "Fork session" },
                runtime.forkSession(runtimeInput),
              );
              const saved = yield* Effect.exit(
                Effect.gen(function* () {
                  if (
                    input.forkPoint &&
                    (summary.externalSessionId === parent.externalSessionId ||
                      summary.status !== "idle" ||
                      summary.runtimeKind !== parent.runtimeKind ||
                      summary.workingDirectory !== parent.workingDirectory)
                  )
                    return yield* new HostOperationError({
                      operation: "task-workflow-session.fork.validate",
                      message:
                        "The runtime did not return a distinct idle fork in the source checkout. Reopen the source session and retry.",
                    });
                  yield* rolePolicy.keep(summary.externalSessionId);
                  yield* progress.created(summary);
                  yield* progress.checkCanceled();
                  const stored = yield* storeWorkflowSession(writes.saveSession, {
                    repoPath,
                    sessionScope: scope,
                    runtimeProfileId: parent.runtimeProfileId,
                    model: input.model,
                    selectedModel: undefined,
                    mcpServerOverrides: mcpOverridesToSave,
                    summary,
                  });
                  progress.saved();
                  return {
                    session: summary,
                    mcpServerOverrides: mcpOverridesToSave,
                    publish: stored.publish,
                  };
                }),
              );
              if (Exit.isSuccess(saved)) return saved.value;
              const saveFailure = Cause.findErrorOption(saved.cause);
              if (
                saveFailure._tag === "Some" &&
                saveFailure.value instanceof TaskSessionOwnershipCommittedError
              ) {
                progress.saved();
                return yield* Effect.failCause(saved.cause);
              }
              if (
                summary.externalSessionId === parent.externalSessionId ||
                (!input.forkPoint && saved.cause.reasons.some(Cause.isDieReason))
              )
                return yield* Effect.failCause(saved.cause);
              const ref = toControlSessionRef(repoPath, summary);
              const stopped = yield* Effect.exit(stopStartupSession(ref, progress.stop(ref)));
              if (
                !input.forkPoint &&
                Exit.isFailure(stopped) &&
                stopped.cause.reasons.some(Cause.isDieReason)
              )
                return yield* Effect.failCause(stopped.cause);
              const cleanupFailures = Exit.isFailure(stopped) ? [stopped.cause] : [];
              if (Exit.isSuccess(stopped) || input.forkPoint) {
                const released = yield* Effect.exit(runtime.releaseSession(ref));
                if (Exit.isFailure(released)) {
                  if (!input.forkPoint && released.cause.reasons.some(Cause.isDieReason))
                    return yield* Effect.failCause(released.cause);
                  cleanupFailures.push(released.cause);
                }
              }
              if (cleanupFailures.length > 0 || input.forkPoint) {
                let message = causeMessage(saved.cause);
                if (cleanupFailures.length > 0)
                  message += " Cleanup failed: " + cleanupFailures.map(causeMessage).join("; ");
                if (input.forkPoint)
                  message += ` Native history for runtime session '${summary.externalSessionId}' can remain. Inspect that conversation before retrying.`;
                return yield* new HostOperationError({
                  operation: "task-workflow-session.store-control-result",
                  message,
                  cause: {
                    storeFailure: saveFailure._tag === "Some" ? saveFailure.value : saved.cause,
                    cleanupFailures,
                  },
                  details: {
                    repoPath,
                    externalSessionId: summary.externalSessionId,
                    storeFailure: saved.cause,
                    cleanupFailures,
                  },
                });
              }
              return yield* Effect.failCause(saved.cause);
            }),
          );
        }),
      );
    },
  };
};
export type TaskSessionOperations = ReturnType<typeof createTaskSessionOperations>;
