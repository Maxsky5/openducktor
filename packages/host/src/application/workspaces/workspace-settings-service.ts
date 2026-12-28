import { createSerialLane } from "../../effect/serial-gate";
import { selectedRunnerId } from "../../ports/runner-registry-port";
import { requireCheckout } from "../../domain/workspace-checkout";
import {
  type AgentModelFavorite,
  agentModelFavoriteKey,
  type AgentModelCatalog,
  agentModelFavoriteEditSchema,
  repoConfigSchema,
  type RuntimeProfileSettings,
  type UsageSource,
  type WorkspaceRef,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { parseConfig } from "../../config/parse-config";
import { findCatalogModel, resolveSavedModelAlias } from "@openducktor/core";
import type { RuntimeProfileSettingsPort } from "../runtimes/runtime-profile-settings";
import type { ReadWorkflowSettingsSource } from "./task-workflow-settings";
import {
  errorMessage,
  HostValidationError,
  type HostValidationErrorAggregate,
  type HostOperationErrorAggregate,
} from "../../effect/host-errors";
import type { RepositoryFilesPort } from "../../ports/repository-files-port";
import type { ServerRepoConfig, SettingsConfigPort } from "../../ports/settings-config-port";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { WorkspaceCheckoutsPort } from "../../ports/workspace-checkouts-port";
import {
  catalogCheckoutOf,
  checkoutConfigOf,
  joinRepoConfig,
  serverRepoConfigSchema,
} from "../../config/server-settings";
import {
  effectiveRepoConfigOf,
  localRepoSettingsRead,
  workspaceNotConfigured,
  readRepoSettingsOf,
  readSavedCheckout,
} from "./shared-repo-settings-reads";
import type { ServerRunnerSettingsPort } from "./runner-settings-commit";
import {
  catalogRepoWithCheckouts,
  readCatalogWithCheckouts,
  repoWithCheckouts,
  settingsWithInventory,
} from "./runner-settings-reads";
import { applyAgentStudioStateAction } from "./workspace-agent-studio-state";
import { createCustomAgentRoleOperations } from "./custom-agent-role-operations";
import {
  buildWorkspaceCatalog,
  sortedWorkspaceIds,
  workspaceRecordFromRepo,
} from "./workspace-catalog-model";
import { createHostIdentitySettingsMethods } from "./host-identity-settings";
import { createWorkspaceLifecycleSettingsMethods } from "./workspace-lifecycle-settings";
import { withSerializedConfigWrites } from "./workspace-settings-serializer";
import {
  requireConfiguredWorkspace,
  requireRegistrable,
  saveAndReturnWorkspaceRecord,
  toSettingsSnapshot,
  touchRecentWorkspace,
  validateAndNormalizeRepoConfig,
  type WorkspaceSettingsService,
} from "./workspace-settings-model";
import { prepareSettingsSnapshot, saveSettingsSnapshotWith } from "./workspace-settings-snapshot";

export type { WorkspaceSettingsError, WorkspaceSettingsService } from "./workspace-settings-model";

/**
 * The runner of the workspaces: its checkouts, its settings values and their commit, and the path
 * checks of its disk.
 */
export type WorkspaceSettingsRunner = {
  readonly favoriteModels?: (
    target: AgentModelFavorite,
  ) => Effect.Effect<AgentModelCatalog, HostValidationErrorAggregate | HostOperationErrorAggregate>;
  readonly checkouts: WorkspaceCheckoutsPort;
  readonly runnerSettings: ServerRunnerSettingsPort;
  readonly filesystem: Pick<FilesystemPort, "canonicalize" | "exists" | "join">;
};

/** Resolves the Usage sources of runtime profiles on the runner. */
type ResolveUsageSources = (
  profiles: readonly RuntimeProfileSettings[],
) => Effect.Effect<readonly UsageSource[], HostOperationErrorAggregate>;

export const createWorkspaceSettingsService = (
  settingsConfig: SettingsConfigPort,
  runner: WorkspaceSettingsRunner,
  readWorkflowSettings: ReadWorkflowSettingsSource,
  repositoryFiles: RepositoryFilesPort,
  runtimeProfiles: RuntimeProfileSettingsPort,
  resolveUsageSources?: ResolveUsageSources,
): WorkspaceSettingsService => {
  const serialize = createSerialLane().run;
  const readCheckout = (workspace: string | WorkspaceRef) =>
    Effect.flatMap(selectedRunnerId, (runnerId) =>
      readSavedCheckout({ settingsConfig, runnerId, checkouts: runner.checkouts }, workspace),
    );
  const readCatalog = () => readCatalogWithCheckouts(settingsConfig, runner.runnerSettings);
  const withCheckouts = (repo: ServerRepoConfig) =>
    runner.runnerSettings
      .readInventory(repo.workspaceId)
      .pipe(Effect.map((inventory) => repoWithCheckouts(repo, inventory)));
  const readRepoSettings: WorkspaceSettingsService["readRepoSettings"] = (workspace) =>
    readCheckout(workspace).pipe(
      Effect.flatMap(({ config: saved, machine }) =>
        readRepoSettingsOf({ files: repositoryFiles, checkouts: runner.checkouts }, saved, machine),
      ),
    );
  const service: WorkspaceSettingsService = {
    ...createCustomAgentRoleOperations(settingsConfig),
    ...createWorkspaceLifecycleSettingsMethods(settingsConfig, runner),
    ...createHostIdentitySettingsMethods(settingsConfig),
    listWorkspaces() {
      return Effect.gen(function* () {
        const snapshot = yield* readCatalog();
        return yield* Effect.try({
          try: () => buildWorkspaceCatalog(snapshot).openWorkspaces,
          catch: (cause) => new HostValidationError({ message: errorMessage(cause), cause }),
        });
      });
    },
    addWorkspace(input) {
      return Effect.gen(function* () {
        const repoConfig = yield* validateAndNormalizeRepoConfig(
          runner.filesystem,
          input,
          yield* selectedRunnerId,
        );
        const checkout = yield* requireCheckout(repoConfig);
        const repoPath = checkout.repoPath;
        const snapshot = yield* readCatalog();
        yield* Effect.try({
          try: () =>
            requireRegistrable(snapshot.workspaces, input.workspaceId, repoPath, checkout.runnerId),
          catch: (cause) =>
            cause instanceof HostValidationError
              ? cause
              : new HostValidationError({ message: String(cause), cause }),
        });
        yield* runner.checkouts.create({
          workspaceId: input.workspaceId,
          repoPath,
          worktreeBasePath: checkout.worktreeBasePath ?? null,
        });
        const { checkouts: _checkouts, ...serverRepoConfig } = repoConfig;
        const reported = yield* runner.runnerSettings.readValues();
        const bases = reported.checkouts.get(input.workspaceId);
        if (reported.runnerId !== checkout.runnerId || !bases || bases.repoPath !== repoPath)
          return yield* new HostValidationError({
            field: "repoPath",
            message:
              "The runner did not confirm the requested checkout. Check its folder before trying again.",
          });
        return yield* saveAndReturnWorkspaceRecord(
          settingsConfig,
          (current) => {
            if (current.workspaces[input.workspaceId])
              throw new HostValidationError({
                field: "workspaceId",
                message: "This workspace already exists. Reload the workspace list.",
              });
            current.workspaces[input.workspaceId] = serverRepoConfig;
            current.workspaceOrder = [...current.workspaceOrder, input.workspaceId];
            current.activeWorkspace = input.workspaceId;
            touchRecentWorkspace(current, input.workspaceId);
            return current;
          },
          input.workspaceId,
          catalogCheckoutOf(checkout.runnerId, bases),
          input.onRegistered,
          { workspaceId: input.workspaceId, runnerId: checkout.runnerId },
        );
      });
    },
    selectWorkspace(workspaceId) {
      return Effect.gen(function* () {
        const selected = yield* Effect.gen(function* () {
          const { workspaces } = yield* settingsConfig.readWorkspaceCatalogSnapshot();
          const workspace = workspaces.find((entry) => entry.workspaceId === workspaceId);
          if (!workspace || workspace.closed || workspace.removal) {
            let message = `Workspace not found in config: ${workspaceId}. Add/select the workspace before updating configuration.`;
            if (workspace?.removal)
              message = `Workspace removal is incomplete for ${workspaceId}. Retry removal from the workspace rail before using it.`;
            else if (workspace)
              message = `Workspace is closed: ${workspaceId}. Reopen it before selecting it.`;
            return yield* new HostValidationError({ field: "workspaceId", message });
          }
          yield* settingsConfig.updatePreferences((current) => {
            const next = { ...current, activeWorkspace: workspaceId };
            touchRecentWorkspace(next, workspaceId);
            return next;
          });
          return workspace;
        }).pipe(serialize);
        // Only the runners of this workspace report its checkouts.
        const inventory = yield* runner.runnerSettings.readInventory(workspaceId);
        return yield* Effect.try({
          try: () =>
            workspaceRecordFromRepo(
              { activeWorkspace: workspaceId },
              workspaceId,
              catalogRepoWithCheckouts(selected, inventory),
            ),
          catch: (cause) => new HostValidationError({ message: errorMessage(cause), cause }),
        });
      });
    },
    reorderWorkspaces(workspaceOrder) {
      return Effect.gen(function* () {
        const snapshot = yield* readCatalog();
        const catalog = buildWorkspaceCatalog(snapshot);
        const open = new Set(catalog.openWorkspaces.map(({ workspaceId }) => workspaceId));
        if (workspaceOrder.length !== open.size)
          return yield* new HostValidationError({
            field: "workspaceOrder",
            message: `Workspace reorder must include exactly ${open.size} open workspaces.`,
          });
        const seen = new Set<string>();
        for (const id of workspaceOrder) {
          if (!open.has(id))
            return yield* new HostValidationError({
              field: "workspaceOrder",
              message: `Workspace reorder included unknown or closed workspace id: ${id}`,
            });
          if (seen.has(id))
            return yield* new HostValidationError({
              field: "workspaceOrder",
              message: `Workspace reorder included duplicate workspace id: ${id}`,
            });
          seen.add(id);
        }
        const workspaces = Object.fromEntries(
          snapshot.workspaces.map((workspace) => [workspace.workspaceId, workspace]),
        );
        const preferences = yield* settingsConfig.updatePreferences((current) => {
          let index = 0;
          return {
            ...current,
            workspaceOrder: sortedWorkspaceIds({ ...current, workspaces }).map((workspaceId) =>
              open.has(workspaceId) ? workspaceOrder[index++]! : workspaceId,
            ),
          };
        });
        return buildWorkspaceCatalog({ ...snapshot, ...preferences }).openWorkspaces;
      });
    },
    readRepoSettings,
    getEffectiveRepoConfig(workspace, source) {
      if (source === "server")
        return Effect.gen(function* () {
          const workspaceId = workspace instanceof Object ? workspace.workspaceId : workspace;
          const saved = yield* settingsConfig.readRepoConfig(workspaceId);
          if (!saved) return yield* workspaceNotConfigured(workspaceId);
          return effectiveRepoConfigOf(localRepoSettingsRead({ ...saved, checkouts: [] }));
        });
      return readRepoSettings(workspace).pipe(Effect.map(effectiveRepoConfigOf));
    },
    changeSharedFilesTrust(scope, change, expectedRepoPath) {
      return runner.checkouts.updateTrust(scope.workspaceId, change, expectedRepoPath);
    },
    getLocalRepoConfig(workspace) {
      return readCheckout(workspace).pipe(Effect.map(({ config }) => config));
    },
    getLocalRepoConfigByRepoPath(rawRepoPath) {
      return Effect.gen(function* () {
        const repoPath = yield* runner.filesystem.canonicalize(rawRepoPath);
        const matches = yield* runner.checkouts.findByRepoPath(repoPath);
        if (matches.length > 1)
          return yield* new HostValidationError({
            message: `Repository path ${repoPath} matches multiple workspaces. Select a workspace by its ID.`,
          });
        const [checkout] = matches;
        const saved = checkout ? yield* settingsConfig.readRepoConfig(checkout.workspaceId) : null;
        if (!checkout || saved === null)
          return yield* new HostValidationError({
            message: `Workspace is not configured for repository: ${repoPath}`,
            field: "repoPath",
          });
        return yield* parseConfig(
          repoConfigSchema,
          joinRepoConfig(saved, checkoutConfigOf(yield* selectedRunnerId, checkout)),
        );
      });
    },
    replaceAgentStudioState(workspaceId, rawState) {
      return settingsConfig
        .updateWorkspacePreferences(workspaceId, () => rawState)
        .pipe(serialize, Effect.flatMap(withCheckouts));
    },
    applyAgentStudioStateAction(workspaceId, action) {
      return settingsConfig
        .updateWorkspacePreferences(workspaceId, (current) =>
          applyAgentStudioStateAction(current.agentStudioState, action),
        )
        .pipe(serialize, Effect.flatMap(withCheckouts));
    },
    updateRepoGitConfig(workspaceId, git) {
      return Effect.gen(function* () {
        // One runner read gives the checkout and the worktree bases that the record shows.
        const checkout = (yield* runner.runnerSettings.readValues()).checkouts.get(workspaceId);
        return yield* saveAndReturnWorkspaceRecord(
          settingsConfig,
          (current) => {
            current.workspaces[workspaceId] = serverRepoConfigSchema.parse({
              ...requireConfiguredWorkspace(current, workspaceId),
              git,
            });
            current.activeWorkspace ??= workspaceId;
            touchRecentWorkspace(current, workspaceId);
            return current;
          },
          workspaceId,
          catalogCheckoutOf(yield* selectedRunnerId, checkout),
        );
      });
    },
    getSettingsSnapshot() {
      return Effect.gen(function* () {
        const [server, inventory] = yield* Effect.all(
          [settingsConfig.readConfig(), runner.runnerSettings.readInventory()],
          { concurrency: 2 },
        );
        const profiles = inventory.selected ? yield* runtimeProfiles.listActiveProfiles() : [];
        const config = settingsWithInventory(server, inventory);
        const usageSources =
          inventory.selected && resolveUsageSources
            ? yield* resolveUsageSources(profiles)
            : undefined;
        return yield* Effect.try({
          try: () => toSettingsSnapshot(config, profiles, usageSources),
          catch: (cause) => new HostValidationError({ message: errorMessage(cause), cause }),
        });
      });
    },
    saveSettingsSnapshotWith(prepared, commit) {
      return saveSettingsSnapshotWith(
        settingsConfig,
        runner,
        readWorkflowSettings,
        prepared,
        commit,
      );
    },
    prepareSettingsSnapshot(rawSnapshot) {
      return prepareSettingsSnapshot(
        settingsConfig,
        runner.runnerSettings,
        runner.filesystem,
        readWorkflowSettings,
        runtimeProfiles,
        rawSnapshot,
      );
    },
    // Serialize only the preference edit. Catalog reads can wait on another machine.
    updateAgentModelFavorites(change) {
      return Effect.gen(function* () {
        const { favorite, target } = yield* parseConfig(agentModelFavoriteEditSchema, change);
        let models: AgentModelCatalog | undefined;
        if (favorite) {
          if (!runner.favoriteModels)
            return yield* new HostValidationError({
              field: "target",
              message: "Connect a runner with a model catalog before adding a favorite.",
            });
          models = yield* runner.favoriteModels(target);
          if (!findCatalogModel(models, resolveSavedModelAlias(models, target)))
            return yield* new HostValidationError({
              field: "modelId",
              message:
                "This model is unavailable on the selected runner and profile. Refresh the model list.",
            });
        }
        const canonical = models ? resolveSavedModelAlias(models, target) : target;
        const key = agentModelFavoriteKey(canonical);
        const saved = yield* settingsConfig
          .updatePreferences((current) => {
            const others = current.agentModelFavorites.filter(
              (entry) =>
                agentModelFavoriteKey(
                  models &&
                    entry.runnerId === target.runnerId &&
                    entry.runtimeKind === target.runtimeKind &&
                    entry.runtimeProfileId === target.runtimeProfileId
                    ? resolveSavedModelAlias(models, entry)
                    : entry,
                ) !== key,
            );
            return { ...current, agentModelFavorites: favorite ? [...others, canonical] : others };
          })
          .pipe(serialize);
        return saved.agentModelFavorites;
      });
    },
    updateKanbanTaskCardView(taskCardView) {
      return settingsConfig
        .updatePreferences((current) => ({
          ...current,
          kanban: { ...current.kanban, taskCardView },
        }))
        .pipe(Effect.map((saved) => saved.kanban.taskCardView));
    },
    updateSidebarSessionGrouping(sidebarSessionGrouping) {
      return settingsConfig
        .updatePreferences((current) => ({
          ...current,
          appearance: { ...current.appearance, sidebarSessionGrouping },
        }))
        .pipe(Effect.map((saved) => saved.appearance.sidebarSessionGrouping));
    },
    getTheme() {
      return settingsConfig.readGlobalConfig().pipe(Effect.map(({ theme }) => theme));
    },
    setTheme(theme) {
      return settingsConfig
        .updatePreferences((current) => ({ ...current, theme }))
        .pipe(Effect.asVoid);
    },
  };
  return withSerializedConfigWrites(service, serialize);
};
