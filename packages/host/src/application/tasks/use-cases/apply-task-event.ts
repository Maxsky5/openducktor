import {
  backgroundStep,
  CurrentBackgroundOperation,
} from "../../operation-progress/background-operation-progress";
import type { TaskArtifactChange, TaskCard } from "@openducktor/contracts";
import type { TaskWorkflow } from "@openducktor/workflows";
import { Effect, Result, type Scope } from "effect";
import { TaskPolicyError } from "../../../domain/task";
import {
  HostValidationError,
  type HostValidationErrorAggregate,
} from "../../../effect/host-errors";
import type { DecideTaskTransition, TaskRecord } from "../../../ports/task-repository-ports";
import {
  createHostEffectRegistry,
  type HostEffectError,
} from "../host-effects/host-effect-registry";
import { decideTaskTransition } from "../support/task-workflow-events";
import { commitWorkflowEvent, enrichTask } from "../support/task-workflow-helpers";
import { mapTaskMutationProgressErrors } from "../task-error-mapping";
import { taskCleanupRunner } from "../worktrees/task-placement";
import type { ApplyTaskEventInput } from "../task-inputs";
import type { TaskServiceUseCaseInput, TaskServiceWithMutationProgress } from "../task-service";

type TaskTransition = Result.Result.Success<ReturnType<typeof decideTaskTransition>>;

/**
 * Decides an event that an available event action of the task sends. Other events have their own
 * paths: artifact saves, step starts, and agent events.
 */
const decideEventAction = (
  workflow: TaskWorkflow,
  task: TaskRecord,
  { workspaceId, taskId, eventId }: ApplyTaskEventInput,
): Result.Result<TaskTransition, TaskPolicyError | HostValidationErrorAggregate> => {
  const actionIds = workflow.definition.actions.flatMap((action) =>
    action.kind === "event" && action.eventId === eventId ? [action.id] : [],
  );
  if (actionIds.length === 0)
    return Result.fail(
      new HostValidationError({
        field: "eventId",
        message: `Event ${eventId} is not sent by an event action of task workflow "${workflow.definition.id}".`,
        details: { workspaceId, taskId, eventId },
      }),
    );
  const available = workflow.project(task).availableActions;
  if (!actionIds.some((actionId) => available.includes(actionId)))
    return Result.fail(
      TaskPolicyError.policy(
        `No action that sends ${eventId} is available for task ${taskId} in ${task.status}.`,
      ),
    );
  return decideTaskTransition(workflow, eventId, task);
};

/**
 * The store decision of an admitted event. An event without host effects decides again against the
 * locked task row. An event with host effects commits the decision that admitted it, because its
 * effects can change the data that its action and guards read. It fails when another change moved
 * the task from the state that the decision used.
 */
const commitDecision = (
  workflow: TaskWorkflow,
  taskWorkflows: TaskServiceUseCaseInput["taskWorkflows"],
  admittedOn: TaskRecord,
  admitted: TaskTransition,
  request: ApplyTaskEventInput,
): DecideTaskTransition<TaskPolicyError | HostValidationErrorAggregate> => {
  if (workflow.eventEffects(request.eventId).length === 0)
    return (task) => decideEventAction(taskWorkflows.forTask(task), task, request);
  return (task) =>
    task.status === admittedOn.status
      ? Result.succeed(admitted)
      : Result.fail(
          TaskPolicyError.policy(
            `Another change moved task ${request.taskId} from ${admittedOn.status} to ${task.status} while ${request.eventId} ran its host effects, so ${request.eventId} did not commit. Check the task, then apply ${request.eventId} again if it still applies.`,
            { reason: "task_state_changed", taskId: request.taskId },
          ),
        );
};

/**
 * Applies a workflow event by its ID. The host decides the event against the task as the user saw
 * it, runs the host effects of the event in order, then commits that decision through the one
 * workflow event commit. When an effect fails, the event does not commit.
 */
export const createTaskEventUseCase = (
  input: TaskServiceUseCaseInput,
): Pick<TaskServiceWithMutationProgress, "applyTaskEvent"> => {
  const { taskStore, taskWorkflows } = input;
  const hostEffects = createHostEffectRegistry(input);
  return {
    applyTaskEvent(request) {
      return Effect.gen(function* () {
        const current = yield* taskStore.getTask(request);
        const workflow = taskWorkflows.forTask(current);
        const admitted = yield* Effect.fromResult(decideEventAction(workflow, current, request));
        const effects = workflow.eventEffects(request.eventId);
        const resetsWorktree = effects.some((effect) => effect.id === "worktree.reset");
        if ((yield* CurrentBackgroundOperation) && !resetsWorktree)
          return yield* new HostValidationError({
            field: "eventId",
            message: "This action does not reset the implementation. Refresh the task actions.",
          });
        const artifactChanges: TaskArtifactChange[] = [];
        const commit: Effect.Effect<TaskCard, HostEffectError, Scope.Scope> = backgroundStep(
          { id: "task-reset", label: "Reset task status" },
          commitWorkflowEvent(
            taskStore,
            request,
            commitDecision(workflow, taskWorkflows, current, admitted, request),
            request.enqueueMessage,
          ).pipe(
            Effect.map((updated) => enrichTask(taskWorkflows.forTask(updated), updated)),
            mapTaskMutationProgressErrors,
          ),
          (updated) => updated.status !== current.status && {},
        );
        const { workspaceId, taskId, eventId } = request;
        const context = { input: { workspaceId, taskId }, eventId, artifactChanges };
        const transition = effects.reduceRight(
          (next, effect) => hostEffects[effect.id]({ ...context, effect }, next),
          commit,
        );
        const runnerId = resetsWorktree ? taskCleanupRunner(current) : null;
        const task = yield* runnerId
          ? input.onCheckout({ workspaceId, runnerId })(transition)
          : transition;
        return { task, artifactChanges };
      }).pipe(Effect.scoped, mapTaskMutationProgressErrors);
    },
  };
};
