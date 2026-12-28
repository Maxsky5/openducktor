import { readRunnerId, type RunnerIdSource } from "../../ports/runner-registry-port";
import type {
  ServerCatalogRepo,
  ServerConfigEdit,
  ServerRepoConfig,
} from "../../ports/settings-config-port";
import {
  type WorkspacePathResolution,
  type WorkspaceRemovalRecord,
  checkoutForRunner,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { serverConfigSchema } from "../../config/server-settings";
import type { WorkspaceCheckoutsPort } from "../../ports/workspace-checkouts-port";
import { HostValidationError } from "../../effect/host-errors";
import type { ServerRunnerSettingsReadPort } from "../../ports/runner-settings-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import { readCatalogWithCheckouts } from "./runner-settings-reads";
import {
  buildWorkspaceCatalog,
  firstOpenWorkspaceId,
  workspacePathResolution,
} from "./workspace-catalog-model";
import {
  requireConfiguredWorkspace,
  touchRecentWorkspace,
  validateGitRepoPath,
  type WorkspaceSettingsService,
} from "./workspace-settings-model";

type WorkspaceLifecycleSettingsMethods = Pick<
  WorkspaceSettingsService,
  | "getWorkspaceCatalog"
  | "closeWorkspace"
  | "reopenWorkspace"
  | "removeWorkspaceRegistration"
  | "resolveWorkspacePath"
  | "beginWorkspaceRemoval"
  | "recordWorkspaceRemovalProgress"
  | "readPendingRemovalWorktree"
>;

export const createWorkspaceLifecycleSettingsMethods = (
  settingsConfig: SettingsConfigPort,
  {
    runnerId: runner,
    checkouts,
    runnerSettings,
    filesystem,
  }: {
    readonly runnerId: RunnerIdSource;
    readonly checkouts: WorkspaceCheckoutsPort;
    readonly runnerSettings: ServerRunnerSettingsReadPort;
    readonly filesystem: Parameters<typeof validateGitRepoPath>[0];
  },
): WorkspaceLifecycleSettingsMethods => {
  const getWorkspaceCatalog: WorkspaceLifecycleSettingsMethods["getWorkspaceCatalog"] = () =>
    Effect.gen(function* () {
      const snapshot = yield* readCatalogWithCheckouts(settingsConfig, runnerSettings);
      return yield* Effect.try({
        try: () => buildWorkspaceCatalog(snapshot),
        catch: (cause) =>
          new HostValidationError({
            message: cause instanceof Error ? cause.message : String(cause),
            cause,
          }),
      });
    });
  const edit = (
    workspaceId: string,
    change: (config: ServerConfigEdit, catalog: readonly ServerCatalogRepo[]) => void,
  ) =>
    settingsConfig.updateConfig(
      (current, catalog) => {
        const next = structuredClone(current);
        change(next, catalog);
        return serverConfigSchema.parse(next);
      },
      [workspaceId],
    );
  return {
    getWorkspaceCatalog,
    closeWorkspace(workspaceId) {
      return Effect.gen(function* () {
        yield* edit(workspaceId, (config, catalog) => {
          const workspace = requireConfiguredWorkspace(config, workspaceId);
          requireNoRemoval(workspace);
          config.workspaces[workspaceId] = { ...workspace, closed: true };
          moveActiveSelection(config, workspaceId, catalog);
        });
        return yield* getWorkspaceCatalog();
      });
    },
    reopenWorkspace(workspaceId) {
      return Effect.gen(function* () {
        yield* edit(workspaceId, (config) => {
          const workspace = requireConfiguredWorkspace(config, workspaceId);
          requireNoRemoval(workspace);
          config.workspaces[workspaceId] = { ...workspace, closed: false };
          config.activeWorkspace = workspaceId;
          touchRecentWorkspace(config, workspaceId);
        });
        return yield* getWorkspaceCatalog();
      });
    },
    removeWorkspaceRegistration(workspaceId) {
      return Effect.gen(function* () {
        yield* edit(workspaceId, (config, catalog) => {
          requireConfiguredWorkspace(config, workspaceId);
          delete config.workspaces[workspaceId];
          config.workspaceOrder = config.workspaceOrder.filter((id) => id !== workspaceId);
          config.recentWorkspaces = config.recentWorkspaces.filter((id) => id !== workspaceId);
          moveActiveSelection(config, workspaceId, catalog);
        });
        return yield* getWorkspaceCatalog();
      });
    },
    resolveWorkspacePath(rawRepoPath) {
      return Effect.gen(function* () {
        const runnerId = yield* readRunnerId(runner);
        const canonical = yield* filesystem.canonicalize(rawRepoPath);
        const snapshot = yield* readCatalogWithCheckouts(settingsConfig, runnerSettings);
        const matches = snapshot.workspaces.filter(
          (workspace) => checkoutForRunner(workspace, runnerId)?.repoPath === canonical,
        );
        if (matches.length > 1)
          return yield* new HostValidationError({
            field: "repoPath",
            message:
              "Several workspaces use this repository path. Select the workspace by its identity and retry.",
          });
        const workspace = matches[0];
        if (!workspace) return { kind: "new" as const } satisfies WorkspacePathResolution;
        return yield* Effect.try({
          try: () => workspacePathResolution(snapshot, workspace),
          catch: (cause) =>
            new HostValidationError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        });
      });
    },
    beginWorkspaceRemoval(input) {
      return Effect.gen(function* () {
        const saved = yield* edit(input.workspaceId, (config, catalog) => {
          const workspace = requireConfiguredWorkspace(config, input.workspaceId);
          if (workspace.removal) {
            if (
              workspace.removal.removeTaskWorktrees &&
              !input.removeTaskWorktrees &&
              workspace.removal.phase === "worktrees"
            ) {
              config.workspaces[input.workspaceId] = {
                ...workspace,
                removal: { removeTaskWorktrees: false, phase: "attachments" },
              };
            }
            return;
          }
          const removal: WorkspaceRemovalRecord = {
            removeTaskWorktrees: input.removeTaskWorktrees,
            phase: input.removeTaskWorktrees ? "worktrees" : "attachments",
          };
          config.workspaces[input.workspaceId] = { ...workspace, removal };
          moveActiveSelection(config, input.workspaceId, catalog);
        });
        const removal = saved.workspaces[input.workspaceId]?.removal;
        if (!removal)
          return yield* new HostValidationError({
            field: "workspaceId",
            message: `Workspace ${input.workspaceId} no longer has a pending removal. Reload workspaces.`,
          });
        return removal;
      });
    },
    readPendingRemovalWorktree: (workspaceId) => checkouts.readPendingRemovalWorktree(workspaceId),
    recordWorkspaceRemovalProgress(input) {
      return Effect.gen(function* () {
        // Only a worktree operation has a pending path on its runner.
        if (input.phase === "worktrees")
          yield* checkouts.setPendingRemovalWorktree(input.workspaceId, input.pendingWorktreePath);
        yield* edit(input.workspaceId, (config) => {
          const workspace = requireConfiguredWorkspace(config, input.workspaceId);
          if (!workspace.removal)
            throw new HostValidationError({
              message: `Workspace removal is not in progress for ${input.workspaceId}.`,
              field: "workspaceId",
            });
          config.workspaces[input.workspaceId] = {
            ...workspace,
            removal: { ...workspace.removal, phase: input.phase },
          };
        });
      });
    },
  };
};

const requireNoRemoval = (workspace: ServerRepoConfig): void => {
  if (workspace.removal)
    throw new HostValidationError({
      message: `Workspace removal is incomplete for ${workspace.workspaceId}. Retry removal from the workspace rail before using it.`,
      field: "workspaceId",
    });
};

const moveActiveSelection = (
  config: ServerConfigEdit,
  workspaceId: string,
  catalog: readonly ServerCatalogRepo[],
): void => {
  if (config.activeWorkspace !== workspaceId) return;
  const next = firstOpenWorkspaceId(
    {
      ...config,
      workspaces: {
        ...Object.fromEntries(catalog.map((workspace) => [workspace.workspaceId, workspace])),
        ...config.workspaces,
      },
    },
    workspaceId,
  );
  if (next === undefined) delete config.activeWorkspace;
  else config.activeWorkspace = next;
};
