import {
  type RuntimeKind,
  type RuntimeProfileSettings,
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
import {
  type HostOperationErrorAggregate,
  HostValidationError,
  type HostValidationErrorAggregate,
} from "../../effect/host-errors";
import { managedWorktreeBaseForRepoConfig } from "../git/managed-worktree-roots";
import type { RuntimeProfileService } from "../runtimes/runtime-profile-service";
import type { SettingsConfigError, SettingsConfigPort } from "../../ports/settings-config-port";
import type { TaskOwnershipReader, TaskStoreError } from "../../ports/task-repository-ports";
import {
  toPublicUsageSource,
  type UsageIndexPort,
  type UsageIndexReadScope,
  type UsageReadInput,
  type UsageSourceLocation,
} from "../../ports/usage-index-port";

export type UsageReportServiceDependencies = {
  index: UsageIndexPort;
  settingsConfig: Pick<
    SettingsConfigPort,
    "readWorkspaceCatalogSnapshot" | "defaultWorktreeBasePath" | "resolveConfiguredPath" | "join"
  >;
  runtimeProfileService: Pick<RuntimeProfileService, "listActiveProfiles">;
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
  const resolveSelection = (input: UsageReportReadInput, scope: UsageIndexReadScope) =>
    Effect.gen(function* () {
      const profiles = yield* dependencies.runtimeProfileService.listActiveProfiles();
      const enabledSources: UsageSourceLocation[] = [
        ...(yield* dependencies.index.resolveSources(profiles)),
      ];
      const enabledRuntimes: RuntimeKind[] = [
        ...new Set(enabledSources.map((source) => source.runtimeKind)),
      ];
      const enabledSourceIds = enabledSources.map((source) => source.id);
      yield* scope.syncEnabledRuntimes(enabledRuntimes, enabledSourceIds);

      if (input.usageSourceId) {
        const matched = enabledSources.find((source) => source.id === input.usageSourceId);
        if (!matched) {
          return yield* new HostValidationError({
            field: "usageSourceId",
            message:
              "The selected usage source is disabled or not configured. Enable its runtime profile in Settings, or select another source.",
          });
        }
        if (input.runtime !== null && matched.runtimeKind !== input.runtime) {
          return yield* new HostValidationError({
            field: "usageSourceId",
            message: `The selected usage source belongs to ${USAGE_RUNTIME_NAMES[matched.runtimeKind]}, not ${USAGE_RUNTIME_NAMES[input.runtime]}.`,
          });
        }
        const matchedRuntimes: RuntimeKind[] = [matched.runtimeKind];
        return {
          enabledRuntimes,
          runtimes: matchedRuntimes,
          enabledSources,
          selectedSources: [matched],
        };
      }

      if (input.runtime !== null && !enabledRuntimes.includes(input.runtime)) {
        return yield* new HostValidationError({
          field: "runtime",
          message: `${USAGE_RUNTIME_NAMES[input.runtime]} is disabled or not configured. Enable and configure it in Settings, or select another runtime.`,
        });
      }
      const runtimes = input.runtime ? [input.runtime] : enabledRuntimes;
      if (runtimes.length === 0) return null;
      const selectedSources = enabledSources.filter((source) =>
        runtimes.includes(source.runtimeKind),
      );
      return { enabledRuntimes, runtimes, enabledSources, selectedSources };
    });

  return {
    syncCommittedProfiles: (
      profiles: readonly RuntimeProfileSettings[],
      isLatestCommit: () => boolean,
    ): Effect.Effect<void, HostOperationErrorAggregate> =>
      Effect.flatMap(dependencies.index.resolveSources(profiles), (sources) =>
        Effect.suspend(() => {
          if (!isLatestCommit()) return Effect.void;
          const runtimes = [...new Set(sources.map((source) => source.runtimeKind))];
          return dependencies.index.setEnabledRuntimes(
            runtimes,
            sources.map((source) => source.id),
          );
        }),
      ),
    read: (
      input: UsageReportReadInput,
    ): Effect.Effect<
      UsageReport,
      | HostOperationErrorAggregate
      | HostValidationErrorAggregate
      | SettingsConfigError
      | TaskStoreError
    > =>
      Effect.gen(function* () {
        const timeZone = dependencies.timeZone();
        const nowMs = dependencies.now();
        const today = createUsageCalendar(timeZone).dateOf(nowMs);
        const readRange = usageReadRange(input.range, today);
        const scope = dependencies.index.beginReadScope();
        if ((yield* resolveSelection(input, scope)) === null) {
          return emptyUsageReport({ timeZone, readRange, nowMs });
        }
        const folders = yield* workspaceFoldersOf(dependencies);
        // Re-read global settings after awaiting workspace folders so a concurrent settings save
        // cannot be overwritten by an older selection.
        const current = yield* resolveSelection(input, scope);
        if (current === null) {
          return emptyUsageReport({ timeZone, readRange, nowMs });
        }
        // The check and the figures come from one worker read on one snapshot of the index.
        const readInput: UsageReadInput = {
          timeZone,
          runtimes: current.runtimes,
          enabledRuntimes: current.enabledRuntimes,
          sourceIds: current.selectedSources.map((source) => source.id),
          enabledSourceIds: current.enabledSources.map((source) => source.id),
          enabledSources: current.enabledSources,
          range: readRange,
          refresh: input.refresh ?? false,
          ...folders,
        };
        const figures = yield* scope.read(readInput);
        return usageReport({
          timeZone,
          runtimes: current.runtimes,
          sources: current.enabledSources.map(toPublicUsageSource),
          selectedSources: current.selectedSources.map(toPublicUsageSource),
          figures,
        });
      }),
  };
};

export type UsageReportService = ReturnType<typeof createUsageReportService>;
