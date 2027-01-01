import { CurrentLaunchPosition } from "./agent-message-queue-admission";
import { transferredProfile } from "./transferred-launch";
import {
  resolveRuntimeProfileId,
  type AgentSessionModelSelection,
  type AgentSessionRecord,
  type WorkflowLaunchDecision,
} from "@openducktor/contracts";
import type { RepoSettingsRead } from "../workspaces/shared-repo-settings-reads";
import { readModelDefault } from "../workspaces/shared-setting-needs";
import {
  disabledSelectionMessage,
  findCatalogModel,
  resolveSavedModelAlias,
} from "@openducktor/core";
import {
  isPullRequestLaunch,
  type TaskWorkflow,
  type TaskWorkflowLaunchAction,
} from "@openducktor/workflows";
import { Effect } from "effect";
import { normalizePathForComparison } from "../../domain/path-comparison";
import { errorMessage, HostValidationError } from "../../effect/host-errors";
import type {
  WorkflowLaunchAttemptRequest,
  WorkflowLaunchPreparationDependencies,
} from "./workflow-launch-types";

export const launchValidationError = (message: string) =>
  new HostValidationError({ field: "workflowLaunch", message });

/**
 * The launch action of an Autopilot automation and the latest task session of its candidate
 * roles. The launch runs as the role of that session. A workflow launch action has one role, so
 * it runs as that role when no session exists. The core pull request launch only continues or
 * forks a session, so Autopilot skips it when no session of a pull request role exists.
 */
export const resolveAutomaticLaunch = (
  deps: WorkflowLaunchPreparationDependencies,
  workflow: TaskWorkflow,
  request: WorkflowLaunchAttemptRequest,
  actionId: string,
) =>
  Effect.gen(function* () {
    const automation = yield* Effect.try({
      try: () => workflow.automation(actionId),
      catch: (cause) => launchValidationError(errorMessage(cause)),
    });
    const records = yield* deps.tasks.agentSessionsList({
      rootsOnly: true,
      workspaceId: request.workspaceId,
      taskId: request.taskId,
    });
    const latest = records
      .filter((record) => automation.roles.includes(record.role))
      .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0];
    if (!latest && isPullRequestLaunch(automation.launchActionId))
      return {
        kind: "skipped" as const,
        reason: `No ${automation.roles.map((role) => workflow.role(role).label).join(" or ")} session is available to create the pull request for task ${request.taskId}.`,
      };
    const action = yield* Effect.try({
      try: () =>
        workflow.launchAction(automation.launchActionId, latest?.role ?? automation.roles[0]),
      catch: (cause) => launchValidationError(errorMessage(cause)),
    });
    return { kind: "resolved" as const, action, latest, sessions: records };
  });

/** Autopilot applies the same start rules as the manual start modal. */
export const decideAutomaticLaunch = (
  deps: WorkflowLaunchPreparationDependencies,
  {
    request,
    workflow,
    actionId,
    repoPath,
    action,
    latest,
    alwaysStartQaReviewsFresh,
    repoSettings,
  }: {
    request: WorkflowLaunchAttemptRequest;
    workflow: TaskWorkflow;
    actionId: string;
    repoPath: string;
    action: TaskWorkflowLaunchAction;
    /** The latest task session of the automation roles. */
    latest: AgentSessionRecord | undefined;
    alwaysStartQaReviewsFresh: boolean;
    /** The settings that the launch read. The model default comes from them. */
    repoSettings: RepoSettingsRead;
  },
) =>
  Effect.gen(function* () {
    const { startMode } = workflow.automation(actionId);
    const { role, startModes: allowedStartModes } = action;
    const sourceSession = latest && {
      externalSessionId: latest.externalSessionId,
      runtimeKind: latest.runtimeKind,
      workingDirectory: latest.workingDirectory,
    };
    const configuredModel = (options: { validateSpeed: boolean }) =>
      resolveConfiguredDefaultModel(deps, request.runnerId, repoSettings, repoPath, role, options);
    const canStartFresh = allowedStartModes.includes("fresh");
    // A role that writes a review starts each Autopilot review fresh when the setting asks for it.
    const forceFresh =
      canStartFresh &&
      alwaysStartQaReviewsFresh &&
      workflow.role(role).writes.some((code) => workflow.artifact(code)?.kind === "review");
    if (startMode === "fork" && !forceFresh) {
      if (!sourceSession)
        return {
          kind: "skipped" as const,
          reason: `No ${role} session is available to fork for task '${request.taskId}'.`,
        };
      const decision: WorkflowLaunchDecision = {
        startMode: "fork",
        sourceSession,
        // A fork starts at standard speed.
        selectedModel: latest.selectedModel
          ? withSpeed(latest.selectedModel, null)
          : withSpeed(yield* configuredModel({ validateSpeed: false }), null),
      };
      return { kind: "decided" as const, decision };
    }
    const reuse = startMode === "reuse" && !forceFresh;
    const continuation =
      reuse || action.requiresWorktree
        ? yield* deps.worktrees.getTaskWorktree({
            workspaceId: request.workspaceId,
            taskId: request.taskId,
          })
        : null;
    const roleLabel = workflow.role(role).label;
    if (action.requiresWorktree && !continuation)
      return {
        kind: "skipped" as const,
        reason: `${roleLabel} continuation needs the task worktree for ${request.taskId}. Open a session of the task and select Restore.`,
      };
    if (reuse) {
      if (
        continuation &&
        sourceSession &&
        normalizePathForComparison(sourceSession.workingDirectory) ===
          normalizePathForComparison(continuation.workingDirectory)
      ) {
        const decision: WorkflowLaunchDecision = { startMode: "reuse", sourceSession };
        return { kind: "decided" as const, decision };
      }
      // An action that also starts fresh starts fresh when no session can continue the task.
      if (!canStartFresh)
        return {
          kind: "skipped" as const,
          reason: `No ${roleLabel} session in the task worktree is available to reuse for task ${request.taskId}.`,
        };
    }
    const decision: WorkflowLaunchDecision = {
      startMode: "fresh",
      selectedModel: yield* configuredModel({ validateSpeed: true }),
    };
    return { kind: "decided" as const, decision };
  });

/** Checks the configured default against the runtime catalog and fills its default variant. */
const resolveConfiguredDefaultModel = (
  deps: WorkflowLaunchPreparationDependencies,
  runnerId: string,
  repoSettings: RepoSettingsRead,
  repoPath: string,
  role: string,
  options: { validateSpeed: boolean },
) =>
  Effect.gen(function* () {
    const workspaceId = repoSettings.local.workspaceId;
    // Only a decision that needs the configured model requires its setting.
    const savedDefault = yield* readModelDefault(repoSettings, role);
    if (!savedDefault)
      return yield* launchValidationError(
        `Configure the ${role} role default or repository default model in workspace '${workspaceId}'.`,
      );
    const runtimeKind = savedDefault.runtimeKind;
    const transfer = (yield* CurrentLaunchPosition)?.transfer;
    const runtimeProfileId = transfer
      ? yield* transferredProfile(transfer, runtimeKind, savedDefault.runtimeProfileId)
      : resolveRuntimeProfileId(runtimeKind, savedDefault.runtimeProfileId);
    const { models } = yield* deps.queries.loadRuntimeCatalog({
      runnerId,
      workspaceId,
      runtimeKind,
      runtimeProfileId,
      workingDirectory: transfer?.workingDirectory ?? repoPath,
      modelsOnly: true,
    });
    if (models?.status !== "available")
      return yield* launchValidationError(
        `The ${role} default model for runtime ${runtimeKind} could not load: ${models?.status === "failed" ? models.message : "the runtime returned no model catalog."} Update the default in repository settings.`,
      );
    const disabled = disabledSelectionMessage(
      models.catalog,
      savedDefault,
      models.catalog.disabledProfileName ?? runtimeProfileId,
    );
    if (disabled) return yield* launchValidationError(disabled);
    const configured = resolveSavedModelAlias(models.catalog, savedDefault);
    const entry = findCatalogModel(models.catalog, configured);
    const profiles = models.catalog.profiles ?? [];
    const profileAvailable =
      configured.profileId === undefined ||
      profiles.length === 0 ||
      profiles.some(
        (profile) =>
          (profile.id ?? profile.name) === configured.profileId &&
          !profile.hidden &&
          profile.mode !== "subagent",
      );
    if (
      !entry ||
      (configured.variant !== undefined && !entry.variants.includes(configured.variant)) ||
      !profileAvailable
    )
      return yield* launchValidationError(
        `The ${role} default model '${configured.providerId}/${configured.modelId}' is not available for runtime ${runtimeKind}. Update the default in repository settings.`,
      );
    if (options.validateSpeed && configured.speed !== undefined) {
      const supportsSpeed = entry.speedLevels?.some((level) => level.id === configured.speed);
      if (!supportsSpeed)
        return yield* launchValidationError(
          `The ${role} default speed '${configured.speed}' is not supported by model '${configured.providerId}/${configured.modelId}' on runtime ${runtimeKind}. Update the default in repository settings.`,
        );
      if (models.catalog.speedAvailability?.status === "blocked")
        return yield* launchValidationError(
          `The ${role} default speed '${configured.speed}' cannot be used on runtime ${runtimeKind}: ${models.catalog.speedAvailability.reason.message} Update the default in repository settings.`,
        );
    }
    const model: AgentSessionModelSelection = { ...configured };
    if (transfer || savedDefault.runtimeProfileId !== undefined) {
      model.runtimeProfileId = runtimeProfileId;
    }
    const variant = configured.variant ?? entry.variants[0];
    if (variant) model.variant = variant;
    return model;
  });

export const withSpeed = (
  model: AgentSessionModelSelection,
  speed: string | null,
): AgentSessionModelSelection => {
  const { speed: _speed, ...selection } = model;
  return speed === null ? selection : { ...selection, speed };
};
