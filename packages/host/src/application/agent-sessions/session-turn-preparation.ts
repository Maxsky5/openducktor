import { getScopedRepoConfig } from "../workspaces/scoped-repo-config";
import {
  resolveRuntimeProfileId,
  type AgentMessageTarget,
  type AgentSessionModelSelection,
  type RuntimeProfileId,
  type WorkspaceRef,
} from "@openducktor/contracts";
import { promptSettingsOf, type PromptSettings, type TaskWorkflow } from "@openducktor/workflows";
import {
  resolveSavedSessionModel,
  isSameSelection,
  canChangeLiveProfile,
  findCatalogModel,
  resolveSavedModelAlias,
} from "@openducktor/core";
import { Effect } from "effect";
import {
  type HostError,
  HostValidationError,
  toHostOperationError,
} from "../../effect/host-errors";
import type { AgentRuntimeQueryPort } from "../../ports/agent-runtime-query-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import type { TaskStorePort } from "../../ports/task-repository-ports";
import type { TaskWorkflowResolver } from "../../ports/task-workflow-port";
import type { WorkspaceSettingsService } from "../workspaces/workspace-settings-service";

type PreparationTarget = Omit<AgentMessageTarget, "externalSessionId"> & {
  runtimeProfileId?: RuntimeProfileId | undefined;
};

export const createSessionTurnPreparation = (deps: {
  settings: Pick<WorkspaceSettingsService, "getRepoConfig">;
  settingsConfig: Pick<SettingsConfigPort, "readGlobalConfig">;
  queries: Pick<AgentRuntimeQueryPort, "loadRuntimeCatalog">;
  taskReader: Pick<TaskStorePort, "getTask">;
  taskWorkflows: TaskWorkflowResolver;
}) => {
  const catalogFor = (target: PreparationTarget) =>
    Effect.gen(function* () {
      const read = yield* deps.queries.loadRuntimeCatalog(target);
      if (read.models?.status !== "available")
        return yield* new HostValidationError({
          field: "model",
          message: `The selected runtime model catalog is unavailable: ${read.models?.status === "failed" ? read.models.message : "no catalog was returned"}. Refresh the catalog before changing session settings.`,
        });
      return read.models.catalog;
    });
  const promptSettingsFor = (scope: WorkspaceRef) =>
    Effect.gen(function* () {
      const config = yield* getScopedRepoConfig(deps.settings, scope);
      const global = yield* deps.settingsConfig.readGlobalConfig();
      return promptSettingsOf(global, config);
    });
  return {
    /** The task workflow of the task of a workflow session. */
    taskWorkflow: (
      scope: WorkspaceRef & { taskId: string },
    ): Effect.Effect<TaskWorkflow, HostError> =>
      deps.taskReader.getTask(scope).pipe(
        Effect.map((task) => deps.taskWorkflows.forTask(task)),
        Effect.mapError((cause) => toHostOperationError(cause, "session.prepare-context")),
      ),
    /** The saved prompt layers of the global settings and of the repository of a scope. */
    promptSettings: (scope: WorkspaceRef): Effect.Effect<PromptSettings, HostError> =>
      promptSettingsFor(scope).pipe(
        Effect.mapError((cause) => toHostOperationError(cause, "session.prepare-context")),
      ),
    context: (target: PreparationTarget) =>
      Effect.gen(function* () {
        if (target.sessionScope.kind === "repository") return undefined;
        const task = yield* deps.taskReader.getTask({
          workspaceId: target.sessionScope.workspaceId,
          repoPath: target.repoPath,
          taskId: target.sessionScope.taskId,
        });
        const workflow = deps.taskWorkflows.forTask(task);
        const settings = yield* promptSettingsFor({
          workspaceId: target.sessionScope.workspaceId,
          repoPath: target.repoPath,
        });
        const layerProblem = workflow.prompts.findLayerProblem(settings, {
          role: target.sessionScope.role,
        });
        if (layerProblem !== undefined) {
          return yield* new HostValidationError({
            field: "promptSettings",
            message: layerProblem,
          });
        }
        return workflow.prompts.systemPrompt({
          role: target.sessionScope.role,
          task: {
            taskId: task.id,
            title: task.title,
            issueType: task.issueType,
            status: task.status,
            description: task.description,
          },
          settings,
        }).prompt;
      }).pipe(Effect.mapError((cause) => toHostOperationError(cause, "session.prepare-context"))),
    model: (
      target: PreparationTarget,
      saved: AgentSessionModelSelection | null,
      previous?: AgentSessionModelSelection | null,
    ) =>
      Effect.gen(function* () {
        if (saved?.runtimeKind && saved.runtimeKind !== target.runtimeKind)
          return yield* new HostValidationError({
            field: "model",
            message:
              "The selected model belongs to another runtime. Select a model for this session's runtime.",
          });
        const targetProfileId = target.runtimeProfileId ?? previous?.runtimeProfileId;
        if (
          saved?.runtimeProfileId &&
          targetProfileId &&
          resolveRuntimeProfileId(target.runtimeKind, saved.runtimeProfileId) !==
            resolveRuntimeProfileId(target.runtimeKind, targetProfileId)
        )
          return yield* new HostValidationError({
            field: "model",
            message:
              "The selected model belongs to another runtime profile. Select a model for this session's runtime profile.",
          });
        const config = yield* getScopedRepoConfig(deps.settings, {
          workspaceId: target.sessionScope.workspaceId,
          repoPath: target.repoPath,
        });
        const catalogProfileId = saved?.runtimeProfileId ?? targetProfileId;
        const catalog = yield* catalogFor(
          catalogProfileId ? { ...target, runtimeProfileId: catalogProfileId } : target,
        );
        const current = saved ? resolveSavedModelAlias(catalog, saved) : null;
        const decision = resolveSavedSessionModel({
          runtimeKind: target.runtimeKind,
          savedSelection: saved,
          defaultSelection:
            target.sessionScope.kind === "workflow"
              ? (config.agentDefaults[target.sessionScope.role] ?? config.defaultModel ?? null)
              : (config.defaultModel ?? null),
          catalog,
        });
        if (decision.kind === "blocked")
          return yield* new HostValidationError({
            field: decision.reason,
            message: decision.message,
          });
        if (!isSameSelection(current, decision.selection))
          return yield* new HostValidationError({
            field: "model",
            message:
              "The selected session settings are no longer permitted. Select a supported model in session settings.",
          });
        if (previous !== undefined && current) {
          const model = findCatalogModel(catalog, current);
          if (!canChangeLiveProfile(model, true) && current.profileId !== previous?.profileId)
            return yield* new HostValidationError({
              field: "profile",
              message:
                "This runtime cannot change the agent of a live session. Start a new session with the required agent.",
            });
          if (
            current.variant !== previous?.variant &&
            current.variant &&
            !model?.variants.includes(current.variant)
          )
            return yield* new HostValidationError({
              field: "model",
              message:
                "The model does not support this variant. Select a variant of the model or start a new session.",
            });
        }
        return decision.selection;
      }).pipe(Effect.mapError((cause) => toHostOperationError(cause, "session.prepare-model"))),
  };
};
