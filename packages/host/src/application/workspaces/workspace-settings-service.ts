import {
  type AgentModelFavorite,
  agentModelFavoriteKey,
  agentModelFavoritesSchema,
  isDefaultRuntimeProfileId,
  repoConfigSchema,
  type RuntimeProfileId,
  type RuntimeProfileSettings,
  type UsageSource,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { parseConfig } from "../../config/parse-config";
import { checkRuntimeProfileKindMatch } from "../../domain/runtimes/runtime-profile-launch-fields";
import type {
  RuntimeProfileServiceError,
  RuntimeProfileSettingsPort,
} from "../runtimes/runtime-profile-settings";
import type { ReadWorkflowSettingsSource } from "./task-workflow-settings";
import {
  errorMessage,
  HostValidationError,
  type HostOperationErrorAggregate,
} from "../../effect/host-errors";
import type { RepositoryFilesPort } from "../../ports/repository-files-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { WorkspaceCheckoutsPort } from "../../ports/workspace-checkouts-port";
import {
  catalogCheckoutOf,
  checkoutConfigOf,
  joinRepoConfig,
  joinServerConfig,
  serverRepoConfigSchema,
} from "../../config/server-settings";
import {
  effectiveRepoConfigOf,
  readRepoSettingsOf,
  readSavedRepoConfig,
} from "./shared-repo-settings-reads";
import type { ServerRunnerSettingsPort } from "./runner-settings-commit";
import { readCatalogWithCheckouts } from "./runner-settings-reads";
import { applyAgentStudioStateAction } from "./workspace-agent-studio-state";
import { createCustomAgentRoleOperations } from "./custom-agent-role-operations";
import { buildWorkspaceCatalog, sortedWorkspaceIds } from "./workspace-catalog-model";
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
 * The runner of the workspaces: its ID, its checkouts, its settings values and their commit, and the
 * path checks of its disk.
 */
export type WorkspaceSettingsRunner = {
  readonly runnerId: string;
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
): WorkspaceSettingsService =>
  withSerializedConfigWrites(
    createSettingsService(
      settingsConfig,
      runner,
      readWorkflowSettings,
      repositoryFiles,
      runtimeProfiles,
      resolveUsageSources,
    ),
  );

type NamedFavoriteEntry = {
  readonly index: number;
  readonly favorite: AgentModelFavorite;
  readonly profileId: RuntimeProfileId;
};

type ValidateSavedFavorites = (currentFavorites: readonly AgentModelFavorite[]) => void;

const noSavedFavoriteCheck: ValidateSavedFavorites = () => {};

const isNamedProfileFavorite = (favorite: AgentModelFavorite): boolean =>
  favorite.runtimeProfileId !== undefined &&
  !isDefaultRuntimeProfileId(favorite.runtimeKind, favorite.runtimeProfileId);

const validateNamedFavoriteProfiles = (
  favorites: readonly AgentModelFavorite[],
  runtimeProfiles: Pick<RuntimeProfileSettingsPort, "listActiveProfiles">,
): Effect.Effect<ValidateSavedFavorites, HostValidationError | RuntimeProfileServiceError> =>
  Effect.gen(function* () {
    const namedEntries: NamedFavoriteEntry[] = [];
    for (const [index, favorite] of favorites.entries()) {
      if (favorite.runtimeProfileId !== undefined) {
        namedEntries.push({ index, favorite, profileId: favorite.runtimeProfileId });
      }
    }
    if (namedEntries.length === 0) {
      return noSavedFavoriteCheck;
    }
    const activeProfiles = yield* runtimeProfiles.listActiveProfiles();
    const activeById = new Map(activeProfiles.map((profile) => [profile.id, profile]));
    const unmatchedEntries: NamedFavoriteEntry[] = [];
    for (const entry of namedEntries) {
      const profile = activeById.get(entry.profileId);
      if (!profile) {
        unmatchedEntries.push(entry);
        continue;
      }
      const mismatch = checkRuntimeProfileKindMatch(
        profile,
        entry.favorite.runtimeKind,
        `${entry.index}.runtimeProfileId`,
      );
      if (mismatch) {
        return yield* mismatch;
      }
    }
    if (unmatchedEntries.length === 0) {
      return noSavedFavoriteCheck;
    }
    return (currentFavorites) => {
      const savedKeys = new Set(currentFavorites.map(agentModelFavoriteKey));
      for (const { index, favorite, profileId } of unmatchedEntries) {
        if (!savedKeys.has(agentModelFavoriteKey(favorite))) {
          throw new HostValidationError({
            field: `${index}.runtimeProfileId`,
            message: `Runtime profile "${profileId}" does not exist.`,
          });
        }
      }
    };
  });

const createSettingsService = (
  settingsConfig: SettingsConfigPort,
  runner: WorkspaceSettingsRunner,
  readWorkflowSettings: ReadWorkflowSettingsSource,
  repositoryFiles: RepositoryFilesPort,
  runtimeProfiles: RuntimeProfileSettingsPort,
  resolveUsageSources?: ResolveUsageSources,
): WorkspaceSettingsService => {
  const savedRepoConfigs = { settingsConfig, ...runner };
  const readCatalog = () => readCatalogWithCheckouts(settingsConfig, runner.runnerSettings);
  /** Joins a saved workspace with its checkout, which the runner reads. */
  const withCheckout = <Repo extends Parameters<typeof joinRepoConfig>[0]>(repo: Repo) =>
    runner.checkouts
      .read(repo.workspaceId)
      .pipe(
        Effect.map((checkout) => joinRepoConfig(repo, checkoutConfigOf(runner.runnerId, checkout))),
      );
  const readRepoSettings: WorkspaceSettingsService["readRepoSettings"] = (workspace) =>
    readSavedRepoConfig(savedRepoConfigs, workspace).pipe(
      Effect.flatMap((saved) =>
        readRepoSettingsOf({ files: repositoryFiles, checkouts: runner.checkouts }, saved),
      ),
    );
  return {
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
          runner.runnerId,
        );
        const repoPath = repoConfig.checkout?.repoPath ?? input.repoPath;
        const snapshot = yield* readCatalog();
        yield* Effect.try({
          try: () => requireRegistrable(snapshot.workspaces, input.workspaceId, repoPath),
          catch: (cause) =>
            cause instanceof HostValidationError
              ? cause
              : new HostValidationError({ message: String(cause), cause }),
        });
        // The runner keeps the checkout. It creates it first, so the server registers a workspace
        // whose folder exists on its runner. A checkout of the workspace that another host created
        // stays as it is, and a different folder fails here. When the server cannot read the
        // runner settings or register the workspace, the runner forgets a checkout that this call
        // created, so no orphan holds the folder. The checkout stays after the registration, also
        // when a later step fails.
        let keepCheckout = false;
        const { inserted } = yield* runner.checkouts.create({
          workspaceId: input.workspaceId,
          repoPath,
          worktreeBasePath: repoConfig.checkout?.worktreeBasePath ?? null,
        });
        const { checkout, ...serverRepoConfig } = repoConfig;
        // The runner resolves the worktree bases of the new checkout, which the record shows.
        return yield* runner.runnerSettings.readValues().pipe(
          Effect.flatMap((reported) => {
            const bases = reported.checkouts.get(input.workspaceId);
            return saveAndReturnWorkspaceRecord(
              settingsConfig,
              (current) => {
                current.workspaces[input.workspaceId] = serverRepoConfig;
                current.workspaceOrder = [...current.workspaceOrder, input.workspaceId];
                current.activeWorkspace = input.workspaceId;
                touchRecentWorkspace(current, input.workspaceId);
                return current;
              },
              input.workspaceId,
              checkout && bases
                ? {
                    ...checkout,
                    defaultWorktreeBasePath: bases.defaultWorktreeBasePath,
                    effectiveWorktreeBasePath: bases.effectiveWorktreeBasePath,
                  }
                : null,
              (record) => {
                keepCheckout = true;
                input.onRegistered?.(record);
              },
            );
          }),
          Effect.tapError(() =>
            inserted && !keepCheckout ? runner.checkouts.forget(input.workspaceId) : Effect.void,
          ),
        );
      });
    },
    selectWorkspace(workspaceId) {
      return Effect.gen(function* () {
        const snapshot = yield* readCatalog();
        const catalog = buildWorkspaceCatalog(snapshot);
        const selected = catalog.openWorkspaces.find(
          (workspace) => workspace.workspaceId === workspaceId,
        );
        if (!selected) {
          const workspace = snapshot.workspaces.find((entry) => entry.workspaceId === workspaceId);
          let message = `Workspace not found in config: ${workspaceId}. Add/select the workspace before updating configuration.`;
          if (workspace?.closed)
            message = `Workspace is closed: ${workspaceId}. Reopen it before selecting it.`;
          else if (workspace?.removal)
            message = `Workspace removal is incomplete for ${workspaceId}. Retry removal from the workspace rail before using it.`;
          return yield* new HostValidationError({ field: "workspaceId", message });
        }
        yield* settingsConfig.updatePreferences((current) => {
          const next = { ...current, activeWorkspace: workspaceId };
          touchRecentWorkspace(next, workspaceId);
          return next;
        });
        return { ...selected, isActive: true };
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
    getEffectiveRepoConfig(workspace) {
      return readRepoSettings(workspace).pipe(Effect.map(effectiveRepoConfigOf));
    },
    changeSharedFilesTrust(scope, change) {
      return runner.checkouts.updateTrust(scope.workspaceId, change);
    },
    getLocalRepoConfig(workspace) {
      return readSavedRepoConfig(savedRepoConfigs, workspace);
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
          joinRepoConfig(saved, checkoutConfigOf(runner.runnerId, checkout)),
        );
      });
    },
    replaceAgentStudioState(workspaceId, rawState) {
      return settingsConfig
        .updateWorkspacePreferences(workspaceId, () => rawState)
        .pipe(Effect.flatMap(withCheckout));
    },
    applyAgentStudioStateAction(workspaceId, action) {
      return settingsConfig
        .updateWorkspacePreferences(workspaceId, (current) =>
          applyAgentStudioStateAction(current.agentStudioState, action),
        )
        .pipe(Effect.flatMap(withCheckout));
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
          catalogCheckoutOf(runner.runnerId, checkout),
        );
      });
    },
    getSettingsSnapshot() {
      return Effect.gen(function* () {
        const [server, runnerValues, profiles] = yield* Effect.all(
          [
            settingsConfig.readConfig(),
            runner.runnerSettings.readValues(),
            runtimeProfiles.listActiveProfiles(),
          ],
          { concurrency: 3 },
        );
        const config = joinServerConfig(server, runnerValues);
        const usageSources = resolveUsageSources ? yield* resolveUsageSources(profiles) : undefined;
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
    updateAgentModelFavorites(rawFavorites, options) {
      return Effect.gen(function* () {
        const favorites = yield* parseConfig(agentModelFavoritesSchema, rawFavorites);
        if (options?.preserveNamedProfiles) {
          const namedIndex = favorites.findIndex(isNamedProfileFavorite);
          if (namedIndex !== -1) {
            return yield* new HostValidationError({
              field: `${namedIndex}.runtimeProfileId`,
              message: "Named runtime profile favorites require per-profile favorite support.",
            });
          }
          return yield* settingsConfig
            .updatePreferences((current) => {
              const preservedNamed = current.agentModelFavorites.filter(isNamedProfileFavorite);
              return {
                ...current,
                agentModelFavorites: [...favorites, ...preservedNamed],
              };
            })
            .pipe(
              Effect.map((saved) =>
                saved.agentModelFavorites.filter((favorite) => !isNamedProfileFavorite(favorite)),
              ),
            );
        }
        const validateSavedFavorites = yield* validateNamedFavoriteProfiles(
          favorites,
          runtimeProfiles,
        );
        return yield* settingsConfig
          .updatePreferences((current) => {
            validateSavedFavorites(current.agentModelFavorites);
            return { ...current, agentModelFavorites: favorites };
          })
          .pipe(Effect.map((saved) => saved.agentModelFavorites));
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
    setTheme(theme) {
      return settingsConfig
        .updatePreferences((current) => ({ ...current, theme }))
        .pipe(Effect.asVoid);
    },
  };
};
