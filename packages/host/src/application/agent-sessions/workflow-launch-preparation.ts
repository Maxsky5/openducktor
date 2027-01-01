import { CurrentLaunchPosition } from "./agent-message-queue-admission";
import { requireTransferredModel } from "./transferred-launch";
import { requireLaunchModel } from "../runtimes/runtime-model-selection";
import { checkTaskPlacement } from "../tasks/worktrees/task-placement";
import { runtimeDescriptorForProfile } from "@openducktor/contracts";
import {
  defaultRuntimeProfileId,
  type AgentSessionModelSelection,
  type AgentSessionLiveRef,
  goalCommandParts,
  type WorkflowLaunchDecision,
  type WorkflowLaunchRequest,
} from "@openducktor/contracts";
import type {
  WorkflowLaunchAttemptRequest,
  PreparedWorkflowDecision,
  WorkflowLaunchPreparationDependencies,
} from "./workflow-launch-types";
import {
  isPullRequestLaunch,
  requirePullRequestTarget,
  promptSettingsOf,
  type TaskFacts,
  type TaskWorkflow,
  type TaskWorkflowLaunchAction,
} from "@openducktor/workflows";
import { resolveRuntimeGoalAvailability } from "@openducktor/core";
import { hasForegroundTurn, isGoalDrivingWork } from "./session-foreground-readiness";
import { Effect } from "effect";
import { normalizePathForComparison } from "../../domain/path-comparison";
import { requireCheckout } from "../../domain/workspace-checkout";
import { errorMessage, HostValidationError, toHostOperationError } from "../../effect/host-errors";
import type { TaskRecord } from "../../ports/task-repository-ports";
import { validateTaskSessionWorkflowAvailable } from "../tasks/support/task-session-workflow-validation";
import { resolveRuntimeDescriptorForTaskSession } from "../tasks/support/task-worktree-cleanup";
import { findWorkflowSession } from "./task-workflow-session-storage";
import {
  decideAutomaticLaunch,
  launchValidationError,
  resolveAutomaticLaunch,
  withSpeed,
} from "./workflow-automatic-launch";
import { promptSettings, targetBranchSettings } from "../workspaces/shared-setting-needs";
import {
  requireShared,
  type RepoSettingsWithModels,
} from "../workspaces/shared-repo-settings-reads";

/**
 * The shared settings that a launch of the action reads: the prompts that the session builds and
 * the default target of a pull request launch without its own target. An automatic decision reads
 * the model default only when it needs one.
 */
const launchSettingNeeds = (
  workflow: TaskWorkflow,
  action: TaskWorkflowLaunchAction,
  request: WorkflowLaunchAttemptRequest,
  task: TaskRecord,
  sessionPrompts: Parameters<TaskWorkflow["prompts"]["sessionPromptKeys"]>[0],
) => [
  ...promptSettings(workflow.prompts.sessionPromptKeys(sessionPrompts)),
  ...(isPullRequestLaunch(action.id)
    ? targetBranchSettings([{ targetBranch: request.targetBranch ?? task.targetBranch }])
    : []),
];

export const prepareWorkflowLaunch = (
  deps: WorkflowLaunchPreparationDependencies,
  request: WorkflowLaunchAttemptRequest,
  { repoPath, repoSettings }: { repoPath: string; repoSettings: RepoSettingsWithModels },
  onReuse: (source: AgentSessionLiveRef) => void,
) =>
  Effect.gen(function* () {
    let task = yield* deps.taskReader.getTask({
      workspaceId: request.workspaceId,
      taskId: request.taskId,
    });
    yield* checkTaskPlacement(task, request.runnerId);
    const workflow = deps.taskWorkflows.forTask(task);
    const launch =
      request.policy.kind === "manual"
        ? {
            kind: "resolved" as const,
            action: yield* requireLaunchAction(workflow, { policy: request.policy }),
            latest: undefined,
            sessions: undefined,
          }
        : yield* resolveAutomaticLaunch(deps, workflow, request, request.policy.actionId);
    if (launch.kind === "skipped") return launch;
    const { action } = launch;
    // A launch builds the kickoff of its action only when the request does not bring its own first
    // message.
    const buildsKickoff =
      request.instruction.kind === "kickoff" && request.instruction.text === undefined;
    const sessionPrompts = {
      role: action.role,
      launchActionId: buildsKickoff ? action.id : undefined,
    };
    const config = yield* requireShared(
      repoSettings,
      launchSettingNeeds(workflow, action, request, task, sessionPrompts),
    );
    const actionId = action.id;
    const roleLabel = workflow.role(action.role).label;
    if (request.beforeStartAction && action.context !== "human_feedback")
      return yield* launchValidationError(
        `Action '${actionId}' collects no human feedback, so it cannot commit event '${request.beforeStartAction.eventId}' before its start. Start the launch without that event.`,
      );
    // A launch that follows an event runs in the state that the event gives. The event must be
    // allowed now; the host commits it below, after runtime admission.
    const beforeStartEventId = request.beforeStartAction?.eventId;
    const launchTask =
      beforeStartEventId === undefined
        ? task
        : yield* Effect.try({
            try: () => workflow.taskAfterEvent(beforeStartEventId, task),
            catch: (cause) => launchValidationError(errorMessage(cause)),
          });
    yield* validateLaunchAvailable(workflow, launchTask, action, request.workspaceId);
    const globalConfig = yield* deps.settingsConfig.readGlobalConfig();
    const promptSettings = promptSettingsOf(globalConfig, config);
    // Validate input before any task mutation or runtime creation.
    const layerProblem = workflow.prompts.findLayerProblem(promptSettings, sessionPrompts);
    if (layerProblem !== undefined) return yield* launchValidationError(layerProblem);
    const messageParts =
      request.instruction.kind === "message"
        ? yield* deps.resolveParts(request.instruction.parts)
        : undefined;
    const feedback =
      request.instruction.kind === "kickoff" ? request.instruction.feedback?.trim() : undefined;
    if (request.instruction.kind === "kickoff") {
      if (action.context === "human_feedback" && !feedback)
        return yield* launchValidationError("Feedback message is required before sending.");
      if (action.template.kind !== "kickoff")
        return yield* launchValidationError(
          `Action '${actionId}' does not define a kickoff prompt.`,
        );
    }
    const targetBranch = request.targetBranch ?? task.targetBranch ?? config.defaultTargetBranch;
    if (isPullRequestLaunch(action.id)) {
      const unavailable = yield* pullRequestUnavailableReason(deps, {
        workspaceId: config.workspaceId,
      });
      if (unavailable) {
        if (request.policy.kind === "automatic")
          return { kind: "skipped" as const, reason: unavailable };
        return yield* launchValidationError(unavailable);
      }
      yield* Effect.try({
        try: () => requirePullRequestTarget(action.template.id, targetBranch),
        catch: (cause) => toHostOperationError(cause, "workflow-launch.pull-request-target"),
      });
    }
    const supportsSubagents = yield* deps.supportsSubagents;
    const kickoffText = (task: TaskRecord) =>
      Effect.try({
        try: () =>
          request.instruction.kind === "kickoff" && request.instruction.text !== undefined
            ? request.instruction.text
            : workflow.prompts.kickoffPrompt({
                supportsSubagents,
                launchActionId: action.id,
                role: action.role,
                task: toPromptTask(task),
                humanFeedback: feedback || undefined,
                targetBranch: isPullRequestLaunch(action.id) ? targetBranch : undefined,
                settings: promptSettings,
              }).prompt,
        catch: (cause) => toHostOperationError(cause, "workflow-launch.instruction"),
      });
    if (request.instruction.kind === "kickoff" && !(yield* kickoffText(task)).trim())
      return yield* launchValidationError("Kickoff prompt must not be blank.");
    const resolved =
      request.policy.kind === "manual"
        ? { kind: "decided" as const, decision: request.policy.decision }
        : yield* decideAutomaticLaunch(deps, {
            request,
            workflow,
            actionId: request.policy.actionId,
            repoPath,
            action,
            latest: launch.latest,
            alwaysStartQaReviewsFresh: globalConfig.autopilot.alwaysStartQaReviewsFresh,
            repoSettings,
          });
    if (resolved.kind === "skipped") return resolved;
    const decision = resolved.decision;
    if (
      !action.startModes.includes(decision.startMode) &&
      !isStartupRepair(request, decision.startMode)
    )
      return yield* launchValidationError(
        `Action '${actionId}' does not permit '${decision.startMode}'.`,
      );
    if (decision.startMode === "reuse")
      onReuse({
        runnerId: request.runnerId,
        workspaceId: request.workspaceId,
        ...decision.sourceSession,
      });
    // A fresh start checks its worktree settings before the launch commits an event or a target.
    if (decision.startMode === "fresh") {
      const reason = yield* deps.startPreparation.validateFreshStart({
        workspaceId: request.workspaceId,
        task,
        sessions: launch.sessions,
        role: action.role,
        targetWorkingDirectory: decision.targetWorkingDirectory || null,
        repoSettings,
      });
      if (reason) {
        if (request.policy.kind === "automatic") return { kind: "skipped" as const, reason };
        return yield* launchValidationError(reason);
      }
    }
    let model: AgentSessionModelSelection | undefined;
    let prepared: PreparedWorkflowDecision;
    if (decision.startMode === "fresh") {
      model = decision.selectedModel;
      prepared = decision;
    } else {
      const source = decision.sourceSession;
      const records = yield* deps.tasks.agentSessionsList({
        rootsOnly: true,
        workspaceId: request.workspaceId,
        taskId: request.taskId,
      });
      const stored = findWorkflowSession(records, action.role, source);
      if (!stored)
        return yield* launchValidationError(
          `Task '${request.taskId}' does not own the selected ${action.role} source '${source.externalSessionId}'.`,
        );
      if (decision.startMode === "fork") {
        const sourcePath = yield* deps.git.canonicalizePath(source.workingDirectory);
        if (normalizePathForComparison(sourcePath) === normalizePathForComparison(repoPath))
          return yield* launchValidationError(
            `Legacy repository-root task sessions cannot be forked. Start a fresh ${roleLabel} session in the task worktree.`,
          );
        const sourceProfileId =
          stored.runtimeProfileId ?? defaultRuntimeProfileId(source.runtimeKind);
        if (
          decision.selectedModel.runtimeKind !== source.runtimeKind ||
          (decision.selectedModel.runtimeProfileId !== undefined &&
            decision.selectedModel.runtimeProfileId !== sourceProfileId)
        )
          return yield* launchValidationError(
            "Fork model must use the source runtime profile. Select a model from that runtime profile.",
          );
        model = { ...decision.selectedModel, runtimeProfileId: sourceProfileId };
        prepared = decision;
      } else {
        const live = yield* deps.runtime.read({
          runnerId: request.runnerId,
          workspaceId: request.workspaceId,
          ...source,
        });
        if (
          live.type === "live" &&
          (live.session.pendingApprovals.length > 0 ||
            live.session.pendingQuestions.some((question) => question.blocking !== false))
        )
          return yield* launchValidationError(
            "The selected session is waiting for an approval or question. Answer or reject it before sending a message.",
          );
        // A goal set during a turn stops that turn. Only a goal turn may give way to a new goal.
        if (
          request.goal &&
          live.type === "live" &&
          hasForegroundTurn(live.session) &&
          !isGoalDrivingWork(live.session)
        )
          return yield* launchValidationError(
            "The selected session is working. Wait until the turn ends, or start a new session.",
          );
        model = stored.selectedModel ?? undefined;
        if (decision.speed !== undefined) {
          if (!model)
            return yield* launchValidationError(
              "The source session has no model. Select a model before you change its speed.",
            );
          model = withSpeed(model, decision.speed);
        }
        prepared = { ...decision, source: stored, live };
      }
    }
    const runtimeKind =
      decision.startMode === "reuse"
        ? decision.sourceSession.runtimeKind
        : decision.selectedModel.runtimeKind;
    const runtimeProfileId =
      prepared.startMode === "reuse"
        ? (prepared.source.runtimeProfileId ?? defaultRuntimeProfileId(runtimeKind))
        : (model?.runtimeProfileId ?? defaultRuntimeProfileId(runtimeKind));
    const descriptor = yield* resolveRuntimeDescriptorForTaskSession(
      deps.definitions,
      runtimeKind,
      workflow.role(action.role),
    );
    const effective = runtimeDescriptorForProfile(
      descriptor,
      runtimeKind === "antigravity" ? yield* deps.registry.status(runtimeProfileId) : null,
    );
    if (!effective.capabilities.sessionLifecycle.supportedStartModes.includes(decision.startMode))
      return yield* launchValidationError(
        `Runtime '${runtimeKind}' does not support '${decision.startMode}'. Select a supported launch mode.`,
      );
    yield* deps.registry.requireReady(runtimeProfileId);
    const transfer = (yield* CurrentLaunchPosition)?.transfer;
    if (transfer && model && (request.policy.kind === "manual" || decision.startMode !== "fresh"))
      yield* requireTransferredModel(deps.queries, request, transfer, {
        ...model,
        runtimeProfileId,
      });
    else if (
      decision.startMode === "fork" ||
      (request.policy.kind === "manual" && decision.startMode === "fresh")
    )
      yield* requireLaunchModel(
        deps,
        {
          runnerId: request.runnerId,
          workspaceId: request.workspaceId,
          runtimeKind,
          runtimeProfileId,
          workingDirectory:
            decision.startMode === "fork" ? decision.sourceSession.workingDirectory : repoPath,
        },
        model,
      );
    if (request.goal) {
      if (request.policy.kind === "automatic")
        return yield* launchValidationError("Automatic starts cannot use Goal mode.");
      if (!action.goal || !workflow.prompts.hasGoalPrompt)
        return yield* launchValidationError(
          `Action '${actionId}' does not offer Goal mode. Start it without a goal.`,
        );
      if (request.instruction.kind !== "kickoff" || request.instruction.text !== undefined)
        return yield* launchValidationError(
          "Goal mode replaces the first message. Start the session without a custom first message.",
        );
      const status = yield* deps.registry.status(runtimeProfileId);
      const goals = resolveRuntimeGoalAvailability(descriptor, status?.version ?? null);
      if (!goals.available) return yield* launchValidationError(goals.reason);
    }
    const queuedFeedbackEvent =
      beforeStartEventId !== undefined &&
      decision.startMode === "reuse" &&
      !request.goal &&
      request.instruction.kind !== "none" &&
      workflow.eventEffects(beforeStartEventId).length === 0
        ? beforeStartEventId
        : undefined;
    // An event with host effects must complete before preparing its destination.
    if (beforeStartEventId !== undefined && queuedFeedbackEvent === undefined) {
      yield* deps.tasks.applyTaskEvent({
        workspaceId: request.workspaceId,
        taskId: request.taskId,
        eventId: beforeStartEventId,
      });
    }
    if (request.targetBranch) {
      yield* deps.tasks.updateTask({
        workspaceId: request.workspaceId,
        taskId: request.taskId,
        patch: { targetBranch: request.targetBranch },
      });
    }
    task = yield* deps.taskReader.getTask({
      workspaceId: request.workspaceId,
      taskId: request.taskId,
    });
    if (queuedFeedbackEvent !== undefined)
      task = yield* Effect.try({
        try: () => workflow.taskAfterEvent(queuedFeedbackEvent, task),
        catch: (cause) => launchValidationError(errorMessage(cause)),
      });
    yield* validateLaunchAvailable(workflow, task, action, request.workspaceId);
    const systemPrompt = workflow.prompts.systemPrompt({
      supportsSubagents,
      role: action.role,
      task: toPromptTask(task),
      settings: promptSettings,
    }).prompt;
    let parts = messageParts;
    // Goal mode sends the goal instead of the kickoff, as a `/goal` message would.
    if (request.goal) parts = goalCommandParts(request.goal.objective);
    else if (request.instruction.kind === "kickoff")
      parts = [{ kind: "text", text: yield* kickoffText(task) }];
    return {
      kind: "prepared" as const,
      action,
      decision: prepared,
      model,
      systemPrompt,
      parts,
      queuedFeedbackEvent,
    };
  });

export const isStartupRepair = (
  request: WorkflowLaunchAttemptRequest,
  startMode: WorkflowLaunchDecision["startMode"],
): boolean =>
  request.policy.kind === "manual" &&
  request.instruction.kind === "none" &&
  request.startup !== undefined &&
  startMode === "reuse";

/**
 * The launch action of a manual start. A manual start of the core pull request launch names the
 * role of its source session.
 */
export const requireLaunchAction = (
  workflow: TaskWorkflow,
  request: Pick<WorkflowLaunchRequest, "policy">,
): Effect.Effect<TaskWorkflowLaunchAction, HostValidationError> =>
  Effect.try({
    try: () => workflow.launchAction(request.policy.actionId, request.policy.role),
    catch: (cause) => launchValidationError(errorMessage(cause)),
  });

/**
 * The role that the result of a launch names before the launch runs. An automatic launch names
 * the first candidate role of its automation until it selects its source session.
 */
export const requireInitialLaunchRole = (
  workflow: TaskWorkflow,
  request: Pick<WorkflowLaunchAttemptRequest, "policy">,
): Effect.Effect<string, HostValidationError> =>
  request.policy.kind === "manual"
    ? requireLaunchAction(workflow, { policy: request.policy }).pipe(Effect.map(({ role }) => role))
    : Effect.try({
        try: () => workflow.automation(request.policy.actionId).roles[0]!,
        catch: (cause) => launchValidationError(errorMessage(cause)),
      });

/**
 * The core pull request launch runs while the task is not closed and its approval is available.
 * A workflow launch runs while the step of its role is available.
 */
const validateLaunchAvailable = (
  workflow: TaskWorkflow,
  task: TaskFacts,
  action: TaskWorkflowLaunchAction,
  workspaceId: string,
) => {
  if (!isPullRequestLaunch(action.id))
    return validateTaskSessionWorkflowAvailable(workflow, task, action.role, workspaceId);
  return workflow.pullRequestLaunchAvailable(task)
    ? Effect.void
    : Effect.fail(
        launchValidationError(
          `Pull request generation is not available for task ${task.id} in its current state. Move the task to a state where it can be approved.`,
        ),
      );
};

export const resolveLaunchWorkspace = (
  deps: Pick<WorkflowLaunchPreparationDependencies, "settings" | "git">,
  request: Pick<WorkflowLaunchRequest, "workspaceId">,
) =>
  Effect.gen(function* () {
    // The launch reads its settings once. Each step requires only the shared settings it uses.
    const repoSettings = yield* deps.settings.readRepoSettings(request.workspaceId);
    const checkout = yield* requireCheckout(repoSettings.local);
    const repoPath = yield* deps.git.canonicalizePath(checkout.repoPath);
    return { repoPath, repoSettings };
  });

/**
 * Returns why Pull Request generation cannot run, or null. A provider read failure becomes the
 * reason, so Autopilot skips the launch and a manual launch shows the reason.
 */
const pullRequestUnavailableReason = (
  deps: Pick<WorkflowLaunchPreparationDependencies, "provider">,
  workspace: { workspaceId: string },
) =>
  deps.provider.getContext(workspace).pipe(
    Effect.map((context) => {
      if (!context?.descriptor.capabilities.supportsPullRequests)
        return "The current Git provider does not support Pull Requests.";
      if (!context.health.available)
        return (
          context.health.reason ?? `${context.descriptor.label} is not available for Pull Requests.`
        );
      return null;
    }),
    Effect.catch((cause) =>
      Effect.succeed(`Could not load the current Git provider: ${errorMessage(cause)}`),
    ),
  );

const toPromptTask = (task: TaskRecord) => ({
  taskId: task.id,
  title: task.title,
  issueType: task.issueType,
  status: task.status,
  description: task.description,
});
