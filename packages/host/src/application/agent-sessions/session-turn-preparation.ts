import { requireShared } from "../workspaces/shared-repo-settings-reads";
import { promptSettings, readModelDefault } from "../workspaces/shared-setting-needs";
import {
  resolveRuntimeProfileId,
  type AgentMessageTarget,
  type AgentSessionModelSelection,
  type RuntimeProfileId,
  type RuntimeSessionScope,
  type WorkspaceRef,
} from "@openducktor/contracts";
import { promptSettingsOf, type PromptSettings, type TaskWorkflow } from "@openducktor/workflows";
import {
  disabledSelectionMessage,
  excludedCatalogModel,
  resolveSavedSessionModel,
  savedSessionModelNeedsDefault,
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

type PreparationTarget = Omit<AgentMessageTarget, "externalSessionId" | "sessionScope"> & {
  sessionScope: RuntimeSessionScope;
  runtimeProfileId?: RuntimeProfileId | undefined;
};

export const createSessionTurnPreparation = (deps: {
  supportsSubagents: Effect.Effect<boolean, HostError>;
  settings: Pick<WorkspaceSettingsService, "readRepoSettings">;
  settingsConfig: Pick<SettingsConfigPort, "readGlobalConfig">;
  queries: Pick<AgentRuntimeQueryPort, "loadRuntimeCatalog">;
  taskReader: Pick<TaskStorePort, "getTask">;
  taskWorkflows: TaskWorkflowResolver;
}) => {
  const catalogFor = (target: PreparationTarget) =>
    Effect.gen(function* () {
      const read = yield* deps.queries.loadRuntimeCatalog({
        ...target,
        modelsOnly: true,
        ...(target.sessionScope.subagent && { forSubagent: true }),
      });
      if (read.models?.status !== "available")
        return yield* new HostValidationError({
          field: "model",
          message: `The selected runtime model catalog is unavailable: ${read.models?.status === "failed" ? read.models.message : "no catalog was returned"}. Refresh the catalog before changing session settings.`,
        });
      return read.models.catalog;
    });
  /** The role default, then the repository default. */
  const readDefaultModel = (scope: PreparationTarget["sessionScope"]) =>
    deps.settings
      .readRepoSettings({ workspaceId: scope.workspaceId })
      .pipe(
        Effect.flatMap((read) =>
          readModelDefault(read, scope.kind === "workflow" ? scope.role : null),
        ),
      );
  /** The prompt settings, with the shared entries of the prompts that the caller builds. */
  const promptSettingsFor = (scope: WorkspaceRef, promptKeys: readonly string[]) =>
    Effect.gen(function* () {
      const read = yield* deps.settings.readRepoSettings(scope);
      const config = yield* requireShared(read, promptSettings(promptKeys));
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
    /** The prompt settings of the prompts with `promptKeys`. */
    promptSettings: (
      scope: WorkspaceRef,
      promptKeys: readonly string[],
    ): Effect.Effect<PromptSettings, HostError> =>
      promptSettingsFor(scope, promptKeys).pipe(
        Effect.mapError((cause) => toHostOperationError(cause, "session.prepare-context")),
      ),
    context: (target: PreparationTarget) =>
      Effect.gen(function* () {
        if (target.sessionScope.kind === "repository") return undefined;
        const task = yield* deps.taskReader.getTask({
          workspaceId: target.sessionScope.workspaceId,
          taskId: target.sessionScope.taskId,
        });
        const workflow = deps.taskWorkflows.forTask(task);
        // The context builds the system prompt of the role, so it needs only those prompts.
        const settings = yield* promptSettingsFor(
          { workspaceId: target.sessionScope.workspaceId },
          workflow.prompts.sessionPromptKeys({ role: target.sessionScope.role }),
        );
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
          supportsSubagents: yield* deps.supportsSubagents,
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
      use?:
        | { kind: "change"; previous: AgentSessionModelSelection | null }
        | { kind: "continuation" },
    ) =>
      Effect.gen(function* () {
        if (saved?.runtimeKind && saved.runtimeKind !== target.runtimeKind)
          return yield* new HostValidationError({
            field: "model",
            message:
              "The selected model belongs to another runtime. Select a model for this session's runtime.",
          });
        const previous = use?.kind === "change" ? use.previous : undefined;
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
        const catalogProfileId = saved?.runtimeProfileId ?? targetProfileId;
        const enabled = yield* catalogFor(
          catalogProfileId ? { ...target, runtimeProfileId: catalogProfileId } : target,
        );
        const excluded = saved && excludedCatalogModel(enabled, saved);
        if (use?.kind !== "continuation") {
          const disabled = disabledSelectionMessage(
            enabled,
            saved,
            enabled.disabledProfileName ??
              resolveRuntimeProfileId(target.runtimeKind, catalogProfileId),
          );
          if (disabled)
            return yield* new HostValidationError({ field: "model", message: disabled });
        }
        const catalog = excluded
          ? {
              ...enabled,
              models: [...enabled.models, excluded],
              disabledEntries: enabled.disabledEntries?.filter((entry) => entry !== excluded),
            }
          : enabled;
        const current = saved ? resolveSavedModelAlias(catalog, saved) : null;
        const scope = target.sessionScope;
        // A saved model that the catalog has needs no default, so its read needs no shared file.
        const defaultSelection = savedSessionModelNeedsDefault({
          runtimeKind: target.runtimeKind,
          savedSelection: saved,
          catalog,
        })
          ? yield* readDefaultModel(scope)
          : null;
        const decision = resolveSavedSessionModel({
          runtimeKind: target.runtimeKind,
          savedSelection: saved,
          defaultSelection,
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
