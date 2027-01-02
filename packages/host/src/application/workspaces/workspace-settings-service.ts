import { createSerialLane } from "../../effect/serial-gate";
import { selectedRunnerId } from "../../ports/runner-registry-port";
import { requireCheckout } from "../../domain/workspace-checkout";
import {
  isNoProjectWorkspace,
  NO_PROJECT_WORKSPACE_ID,
  repoConfigSchema,
  type RuntimeProfileSettings,
  type UsageSource,
  type WorkspaceRef,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { noProjectRepoConfig } from "../../config/no-project-workspace";
import { parseConfig } from "../../config/parse-config";
import type { ModelSettingsService } from "../models/model-settings-service";
import type { RuntimeProfileSettingsPort } from "../runtimes/runtime-profile-settings";
import type { ReadWorkflowSettingsSource } from "./task-workflow-settings";
import {
  errorMessage,
  HostValidationError,
  type HostOperationErrorAggregate,
} from "../../effect/host-errors";
import type { RepositoryFilesPort } from "../../ports/repository-files-port";
import type { ServerRepoConfig, SettingsConfigPort } from "../../ports/settings-config-port";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { WorkspaceCheckoutsPort } from "../../ports/workspace-checkouts-port";
import { catalogCheckoutOf, checkoutConfigOf, joinRepoConfig } from "../../config/server-settings";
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
  modelSettings: Pick<ModelSettingsService, "readInheritedDefaults" | "readFavorites">,
  resolveUsageSources?: ResolveUsageSources,
  /** Tells the clients and the other hosts that No project exists now. */
  onNoProjectCreated: Effect.Effect<void> = Effect.void,
): WorkspaceSettingsService => {
  const serialize = createSerialLane().run;
  const readCheckout = (workspace: string | WorkspaceRef) =>
    Effect.flatMap(selectedRunnerId, (runnerId) =>
      readSavedCheckout({ settingsConfig, runnerId, checkouts: runner.checkouts }, workspace),
    );
  const readCatalog = () => readCatalogWithCheckouts(settingsConfig, runner.runnerSettings);
  const withCheckouts = (repo: ServerRepoConfig) =>
    runner.runnerSettings
      .viewInventory(repo.workspaceId)
      .pipe(Effect.map((inventory) => repoWithCheckouts(repo, inventory)));
  const readRepoSettings: WorkspaceSettingsService["readRepoSettings"] = (workspace) =>
    Effect.gen(function* () {
      const { config: saved, machine } = yield* readCheckout(workspace);
      const [read, inheritedModels] = yield* Effect.all(
        [
          readRepoSettingsOf(
            { files: repositoryFiles, checkouts: runner.checkouts },
            saved,
            machine,
          ),
          modelSettings.readInheritedDefaults(yield* selectedRunnerId),
        ],
        { concurrency: 2 },
      );
      return { ...read, inheritedModels };
    });
  const lifecycle = createWorkspaceLifecycleSettingsMethods(settingsConfig, runner);
  const ensureNoProjectWorkspace: WorkspaceSettingsService["ensureNoProjectWorkspace"] = (
    firstSession,
  ) =>
    Effect.gen(function* () {
      const { workspaces } = yield* settingsConfig.readWorkspaceCatalogSnapshot();
      if (workspaces.some(({ workspaceId }) => isNoProjectWorkspace(workspaceId)))
        return { created: false };
      // The order is a preference. When only its write fails, No project gets the default place.
      yield* settingsConfig.applyConfigChange(
        (current) => {
          // Another host of this data folder can create it after the read.
          if (current.workspaces[NO_PROJECT_WORKSPACE_ID]) return current;
          current.workspaces[NO_PROJECT_WORKSPACE_ID] = noProjectRepoConfig();
          current.workspaceOrder = [
            ...current.workspaceOrder.filter((id) => !isNoProjectWorkspace(id)),
            NO_PROJECT_WORKSPACE_ID,
          ];
          return current;
        },
        [NO_PROJECT_WORKSPACE_ID],
        { firstSession },
      );
      yield* onNoProjectCreated;
      return { created: true };
    }).pipe(serialize);
  const service: WorkspaceSettingsService = {
    ...createCustomAgentRoleOperations(settingsConfig),
    ...lifecycle,
    ...createHostIdentitySettingsMethods(settingsConfig),
    listWorkspaces() {
      return lifecycle
        .getWorkspaceCatalog()
        .pipe(Effect.map(({ openWorkspaces }) => openWorkspaces));
    },
    ensureNoProjectWorkspace,
    addWorkspace(input) {
      return Effect.gen(function* () {
        if (isNoProjectWorkspace(input.workspaceId))
          return yield* new HostValidationError({
            field: "workspaceId",
            message: `Workspace ID ${input.workspaceId} is reserved for No project. Choose another ID.`,
          });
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
        // The setup wizard selects No project before its first session.
        if (isNoProjectWorkspace(workspaceId)) yield* ensureNoProjectWorkspace();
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
        const inventory = yield* runner.runnerSettings.viewInventory(workspaceId);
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
    reorderWorkspaces(requestedOrder) {
      return Effect.gen(function* () {
        const snapshot = yield* readCatalog();
        const catalog = buildWorkspaceCatalog(snapshot);
        const workspaceOrder = withNoProjectPosition(
          requestedOrder,
          catalog.openWorkspaces.map(({ workspaceId }) => workspaceId),
        );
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
          return effectiveRepoConfigOf({
            ...localRepoSettingsRead({ ...saved, checkouts: [] }),
            inheritedModels: yield* modelSettings.readInheritedDefaults(null),
          });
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
            current.workspaces[workspaceId] = {
              ...requireConfiguredWorkspace(current, workspaceId),
              git,
            };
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
        const [server, inventory, favorites] = yield* Effect.all(
          [
            settingsConfig.readConfig(),
            runner.runnerSettings.viewInventory(),
            modelSettings.readFavorites(),
          ],
          { concurrency: 3 },
        );
        const profiles = inventory.selected ? yield* runtimeProfiles.listActiveProfiles() : [];
        const config = settingsWithInventory(server, inventory);
        const usageSources =
          inventory.selected && resolveUsageSources
            ? yield* resolveUsageSources(profiles)
            : undefined;
        return yield* Effect.try({
          try: () => toSettingsSnapshot(config, favorites, profiles, usageSources),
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

/**
 * The order of a client that does not show No project leaves it out. It keeps its current
 * position among the open workspaces.
 */
const withNoProjectPosition = (requested: readonly string[], open: readonly string[]): string[] => {
  const position = open.findIndex(isNoProjectWorkspace);
  if (position === -1 || requested.some(isNoProjectWorkspace)) return [...requested];
  return requested.toSpliced(position, 0, NO_PROJECT_WORKSPACE_ID);
};
