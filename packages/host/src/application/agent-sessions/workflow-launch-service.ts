import {
  HostOperationError,
  HostValidationError,
  toHostOperationError,
} from "../../effect/host-errors";
import type {
  AgentSessionControlResumeInput,
  AgentSessionControlSendInput,
  AgentSessionControlSummary,
  StartupStep,
  WorkflowLaunchResult,
} from "@openducktor/contracts";
import type { AgentWorkStartOptions } from "@openducktor/core";
import { Effect } from "effect";
import { normalizePathForComparison } from "../../domain/path-comparison";
import { finalizeStartup, startupStep, updateStartup } from "./session-startup-progress";
import { existingCheckoutStepMeta } from "./worktree-setup-plan";
import type { TaskServiceError } from "../tasks/task-service";
import type { QueuedSubmissionCommit } from "./agent-message-queue-admission";
import { createSessionLaunchService } from "./session-launch-service";
import type { SessionLaunchContext } from "./session-launch-types";
import type { TaskSessionProgress } from "./task-session-operations";
import { toControlSessionRef } from "./task-workflow-session-storage";
import type { TaskWorkflowSessionStartInput } from "./task-workflow-session-start";
import {
  prepareWorkflowLaunch,
  resolveLaunchWorkspace,
  requireInitialLaunchRole,
  isStartupRepair,
} from "./workflow-launch-preparation";
import type {
  WorkflowLaunchAttemptRequest,
  WorkflowLaunchDependencies,
  WorkflowLaunchService,
} from "./workflow-launch-types";

export type { WorkflowLaunchService } from "./workflow-launch-types";

/** Runs workflow launches one at a time for each task. */
export const createWorkflowLaunchService = (
  deps: WorkflowLaunchDependencies,
): WorkflowLaunchService => {
  const run = (attempt: SessionLaunchContext<WorkflowLaunchAttemptRequest, WorkflowLaunchResult>) =>
    Effect.gen(function* () {
      const request = attempt.request;
      yield* attempt.checkCanceled();
      if (request.policy.kind === "automatic") {
        const check = yield* request.policy.startCheck;
        if (!check.start) {
          attempt.skip(check.reason);
          return;
        }
      }
      const workspace = yield* startupStep(
        { id: "request", label: "Check startup request" },
        resolveLaunchWorkspace(deps, request),
      );
      const { repoPath } = workspace;
      const { workspaceId } = request;
      const runnerId = deps.runnerId;
      const prepared = yield* startupStep(
        { id: "checks", label: "Check task and runtime choices" },
        prepareWorkflowLaunch(deps, request, workspace, attempt.targetSession),
      );
      if (prepared.kind === "skipped") {
        attempt.skip(prepared.reason);
        return;
      }
      yield* attempt.checkCanceled();
      const { decision, action, model, systemPrompt, parts, queuedFeedbackEvent } = prepared;
      const originalInstruction =
        request.instruction.kind === "message" ? request.instruction.parts : parts;
      // A feedback retry must also carry the workflow event.
      const retryInstruction = queuedFeedbackEvent === undefined ? originalInstruction : undefined;
      if (retryInstruction !== undefined) attempt.keepInstruction(retryInstruction);
      attempt.setResultFields({ role: action.role, startMode: decision.startMode });
      if (model) attempt.setResultFields({ model });
      const sessionScope = {
        kind: "workflow" as const,
        workspaceId: request.workspaceId,
        taskId: request.taskId,
        role: action.role,
      };
      const progress: TaskSessionProgress = {
        checkCanceled: attempt.checkCanceled,
        workStartGuard: { assertCurrent: attempt.assertCurrent },
        created: (summary) =>
          attempt.createdSession(workspaceId, summary, { hold: parts !== undefined }),
        saved: attempt.ownershipSaved,
        stop: attempt.stopSession,
      };
      let session: AgentSessionControlSummary;
      let publish: Effect.Effect<void, TaskServiceError> | null = null;
      const instructionPlan =
        parts !== undefined
          ? [{ id: "instruction", label: "Submit initial instruction", state: "pending" as const }]
          : [];
      if (decision.startMode === "fresh") {
        yield* updateStartup((startup) =>
          startup.plan([
            { id: "prepare", label: "Start session", state: "pending" },
            ...instructionPlan,
          ]),
        );
        const startInput: TaskWorkflowSessionStartInput & {
          mcpServerOverrides?: typeof decision.mcpServerOverrides;
        } = {
          repoSettings: workspace.repoSettings,
          runnerId,
          workspaceId,
          runtimeKind: decision.selectedModel.runtimeKind,
          runtimeProfileId: decision.selectedModel.runtimeProfileId,
          sessionScope,
          systemPrompt,
          model: decision.selectedModel,
        };
        if (decision.targetWorkingDirectory)
          startInput.targetWorkingDirectory = decision.targetWorkingDirectory;
        if (decision.mcpServerOverrides !== undefined)
          startInput.mcpServerOverrides = decision.mcpServerOverrides;
        ({ session, publish } = yield* deps.sessions.start(startInput, progress));
      } else if (decision.startMode === "fork") {
        yield* updateStartup((startup) =>
          startup.plan([
            {
              id: "checkout",
              label: "Reuse task worktree",
              state: "completed",
              details: [decision.sourceSession.workingDirectory],
              resources: [
                {
                  kind: "worktree",
                  value: decision.sourceSession.workingDirectory,
                  state: "reused",
                },
              ],
            },
            { id: "prepare", label: "Fork session", state: "pending" },
            ...instructionPlan,
          ]),
        );
        const baseForkInput = {
          runnerId,
          workspaceId,
          ...decision.sourceSession,
          runtimeProfileId: decision.selectedModel.runtimeProfileId,
          parentExternalSessionId: decision.sourceSession.externalSessionId,
          sessionScope,
          model: decision.selectedModel,
          systemPrompt,
        };
        ({ session, publish } = yield* deps.sessions.fork(
          decision.mcpServerOverrides !== undefined
            ? { ...baseForkInput, mcpServerOverrides: decision.mcpServerOverrides }
            : baseForkInput,
          progress,
        ));
      } else {
        const { source, live } = decision;
        const isMainCheckout =
          normalizePathForComparison(source.workingDirectory) ===
          normalizePathForComparison(repoPath);
        const checkoutStep: StartupStep = {
          ...existingCheckoutStepMeta(
            source.workingDirectory,
            isMainCheckout,
            "Reuse task worktree",
          ),
          state: "completed",
        };
        yield* updateStartup((startup) =>
          startup.plan([
            checkoutStep,
            ...(live.type !== "live"
              ? [{ id: "prepare", label: "Resume session", state: "pending" as const }]
              : []),
            ...instructionPlan,
          ]),
        );
        session = {
          ...decision.sourceSession,
          runnerId: source.runnerId,
          startedAt: source.startedAt,
          status: "idle",
        };
        attempt.reusedSession(workspaceId, session);
        yield* updateStartup((progress) =>
          progress.ownership({
            state: "saved",
            target: { kind: "task", record: source, runtimeSession: session },
          }),
        );
        if (live.type !== "live") {
          const resumeInput: AgentSessionControlResumeInput & AgentWorkStartOptions = {
            runnerId: source.runnerId,
            workspaceId,
            ...decision.sourceSession,
            sessionScope,
            resumeMode: "reattach",
            systemPrompt,
            workStartGuard: { assertCurrent: attempt.assertCurrent },
          };
          if (model) resumeInput.model = model;
          ({ session, publish } = yield* startupStep(
            { id: "prepare", label: "Resume session" },
            deps.sessions.resume(resumeInput),
          ));
          attempt.reusedSession(workspaceId, session);
        }
        if (model && model.speed !== source.selectedModel?.speed)
          yield* deps.runtime.updateSessionModel({
            runnerId: source.runnerId,
            workspaceId,
            ...decision.sourceSession,
            sessionScope,
            model,
            workStartGuard: { assertCurrent: attempt.assertCurrent },
          });
      }
      if (publish) {
        yield* startupStep({ id: "publish", label: "Publish saved session" }, publish);
        const agentSessions = yield* deps.tasks.agentSessionsList({
          rootsOnly: true,
          workspaceId: request.workspaceId,
          taskId: request.taskId,
        });
        // Readers bind the saved owner with its live activity before the first instruction.
        yield* deps.runtime.publishTaskSessionRecords(toControlSessionRef(workspaceId, session), {
          workspaceId: request.workspaceId,
          taskId: request.taskId,
          agentSessions,
        });
      }
      if (isStartupRepair(request, decision.startMode))
        yield* deps.sessions.completeSavedStart({ sessionScope, session });
      yield* finalizeStartup(toControlSessionRef(workspaceId, session));
      if (parts === undefined) return;
      const input: AgentSessionControlSendInput = {
        ...toControlSessionRef(workspaceId, session),
        sessionScope,
        systemPrompt,
        parts,
        delivery: "new_turn",
      };
      yield* attempt.send(retryInstruction, (options) => {
        if (request.goal) {
          // The launch holds its new session as running, so it sets the goal without the `/goal`
          // busy check of a composer message.
          return deps.runtime.controlGoal(
            {
              runnerId: input.runnerId,
              workspaceId: input.workspaceId,
              runtimeKind: input.runtimeKind,
              workingDirectory: input.workingDirectory,
              externalSessionId: input.externalSessionId,
              sessionScope: input.sessionScope,
              systemPrompt: input.systemPrompt,
              command: { kind: "set", objective: request.goal.objective },
            },
            options,
          );
        }
        if (request.policy.kind === "manual" && decision.startMode !== "reuse")
          return deps.runtime.sendUserMessage(input, options);

        const commitFeedback: QueuedSubmissionCommit | undefined =
          queuedFeedbackEvent === undefined
            ? undefined
            : (enqueueMessage, onCommitted) =>
                deps.tasks
                  .applyTaskEvent(
                    {
                      workspaceId: request.workspaceId,
                      taskId: request.taskId,
                      eventId: queuedFeedbackEvent,
                      enqueueMessage,
                    },
                    onCommitted,
                  )
                  .pipe(
                    Effect.mapError((cause) =>
                      toHostOperationError(cause, "workflow-launch.commit-feedback"),
                    ),
                  );
        return deps.messageDelivery
          .submit(
            {
              runnerId: input.runnerId,
              workspaceId: input.workspaceId,
              runtimeKind: input.runtimeKind,
              workingDirectory: input.workingDirectory,
              externalSessionId: input.externalSessionId,
              sessionScope: input.sessionScope,
              parts: input.parts,
              submissionId: crypto.randomUUID(),
              mode: "default",
            },
            options,
            commitFeedback,
          )
          .pipe(
            Effect.map((result) =>
              result.kind === "accepted" ? result.acceptedMessage : undefined,
            ),
          );
      });
    });
  return createSessionLaunchService<WorkflowLaunchAttemptRequest, WorkflowLaunchResult>({
    runtime: deps.runtime,
    unconfirmedDeliveryError: (request) =>
      request.policy.kind === "manual"
        ? new HostOperationError({
            operation: "workflow-launch.instruction",
            message: "The runtime did not confirm the instruction.",
          })
        : undefined,
    // The launch result names the role, so a missing task fails the launch before it starts.
    initial: (request) =>
      deps.taskReader
        .getTask({
          workspaceId: request.workspaceId,
          taskId: request.taskId,
        })
        .pipe(
          Effect.mapError(
            (cause) => new HostValidationError({ field: "taskId", message: cause.message, cause }),
          ),
          Effect.flatMap((task) =>
            requireInitialLaunchRole(deps.taskWorkflows.forTask(task), request),
          ),
          Effect.map((role) => ({
            workspaceId: request.workspaceId,
            taskId: request.taskId,
            role,
            status: "completed" as const,
          })),
        ),
    key: (request) => JSON.stringify([request.workspaceId, request.taskId]),
    target: (request) =>
      request.policy.kind === "manual" && request.policy.decision.startMode === "reuse"
        ? {
            runnerId: deps.runnerId,
            workspaceId: request.workspaceId,
            ...request.policy.decision.sourceSession,
          }
        : undefined,
    run,
  });
};
