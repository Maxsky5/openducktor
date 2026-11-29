import {
  configuredEnabledRuntimeKinds,
  type UsageReport,
  type UsageReportReadInput,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { createUsageCalendar, usageReadRange } from "../../domain/usage/usage-calendar";
import {
  emptyUsageReport,
  USAGE_RUNTIME_NAMES,
  usageReport,
} from "../../domain/usage/usage-report";
import {
  type UsageWorkspaceFolders,
  usageWorkspaceFolders,
  workspacesWithSharedWorktrees,
} from "../../domain/usage/usage-workspace-folders";
import { type HostOperationErrorAggregate, HostValidationError } from "../../effect/host-errors";
import { managedWorktreeBaseForRepoConfig } from "../git/managed-worktree-roots";
import type { SettingsConfigError, SettingsConfigPort } from "../../ports/settings-config-port";
import type { TaskOwnershipReader, TaskStoreError } from "../../ports/task-repository-ports";
import type { UsageIndexPort } from "../../ports/usage-index-port";

export type UsageReportServiceDependencies = {
  index: UsageIndexPort;
  settingsConfig: Pick<
    SettingsConfigPort,
    | "readGlobalConfig"
    | "readWorkspaceCatalogSnapshot"
    | "defaultWorktreeBasePath"
    | "resolveConfiguredPath"
    | "join"
  >;
  /** The tasks of workspaces in any state. They own their worktrees in a shared folder. */
  taskOwnership: Pick<TaskOwnershipReader, "listTaskDirectoriesForWorktreeOwnership">;
  timeZone: () => string;
  now: () => number;
};

/** Reads the workspaces and, for shared worktree folders, the tasks that own their worktrees. */
const workspaceFoldersOf = ({
  settingsConfig,
  taskOwnership,
}: UsageReportServiceDependencies): Effect.Effect<
  UsageWorkspaceFolders,
  SettingsConfigError | TaskStoreError
> =>
  Effect.gen(function* () {
    const catalog = yield* settingsConfig.readWorkspaceCatalogSnapshot();
    const workspaces = catalog.workspaces.map((workspace) => ({
      workspaceId: workspace.workspaceId,
      name: workspace.workspaceName,
      repoPath: workspace.repoPath,
      worktreeBase: managedWorktreeBaseForRepoConfig(settingsConfig, workspace),
    }));
    const sharing = workspacesWithSharedWorktrees(workspaces);
    // The administrative read admits every workspace and task state, also a closed workspace.
    const tasks =
      sharing.length === 0
        ? []
        : yield* taskOwnership.listTaskDirectoriesForWorktreeOwnership({ workspaces: sharing });
    return usageWorkspaceFolders(workspaces, tasks, settingsConfig.join);
  });

/** Builds the usage report of one selection from the usage index. */
export const createUsageReportService = (dependencies: UsageReportServiceDependencies) => {
  const syncEnabledIfCurrent = (
    observedVersion: number,
    enabledRuntimes: readonly ReturnType<typeof configuredEnabledRuntimeKinds>[number][],
  ) =>
    Effect.suspend(() =>
      dependencies.index.settingsVersion() === observedVersion
        ? dependencies.index.setEnabledRuntimes(enabledRuntimes)
        : Effect.void,
    );

  const resolveSelection = (input: UsageReportReadInput, observedVersion: number) =>
    Effect.gen(function* () {
      const globalConfig = yield* dependencies.settingsConfig.readGlobalConfig();
      const enabledRuntimes = configuredEnabledRuntimeKinds(globalConfig.agentRuntimes);
      if (input.runtime !== null && !enabledRuntimes.includes(input.runtime)) {
        yield* syncEnabledIfCurrent(observedVersion, enabledRuntimes);
        return yield* new HostValidationError({
          field: "runtime",
          message: `${USAGE_RUNTIME_NAMES[input.runtime]} is disabled or not configured. Enable and configure it in Settings, or select another runtime.`,
        });
      }
      const runtimes = input.runtime ? [input.runtime] : enabledRuntimes;
      return { enabledRuntimes, runtimes };
    });

  return {
    read: (
      input: UsageReportReadInput,
    ): Effect.Effect<
      UsageReport,
      HostOperationErrorAggregate | SettingsConfigError | TaskStoreError
    > =>
      Effect.gen(function* () {
        const timeZone = dependencies.timeZone();
        const nowMs = dependencies.now();
        const today = createUsageCalendar(timeZone).dateOf(nowMs);
        const readRange = usageReadRange(input.range, today);
        const observedVersion = dependencies.index.settingsVersion();
        const initial = yield* resolveSelection(input, observedVersion);
        if (initial.runtimes.length === 0) {
          yield* syncEnabledIfCurrent(observedVersion, []);
          return emptyUsageReport({ timeZone, readRange, nowMs });
        }
        const folders = yield* workspaceFoldersOf(dependencies);
        // Re-read global settings after awaiting workspace folders so a concurrent settings save
        // cannot be overwritten by an older selection.
        const current = yield* resolveSelection(input, observedVersion);
        if (current.runtimes.length === 0) {
          yield* syncEnabledIfCurrent(observedVersion, []);
          return emptyUsageReport({ timeZone, readRange, nowMs });
        }
        // The check and the figures come from one worker read on one snapshot of the index.
        const figures = yield* dependencies.index.read({
          timeZone,
          runtimes: current.runtimes,
          enabledRuntimes: current.enabledRuntimes,
          settingsVersion: observedVersion,
          range: readRange,
          refresh: input.refresh ?? false,
          ...folders,
        });
        return usageReport({ timeZone, runtimes: current.runtimes, figures });
      }),
  };
};

export type UsageReportService = ReturnType<typeof createUsageReportService>;
