import type { RunnerOperationInput } from "@openducktor/contracts/runner-link";
import {
  type RuntimeKind,
  type RuntimeProfileSettings,
  type UsageReport,
  type UsageReportReadInput,
  checkoutForRunner,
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
import type { RuntimeProfileService } from "../runtimes/runtime-profile-service";
import type { CheckoutSettingsReads, SettingsConfigError } from "../../ports/settings-config-port";
import type { TaskOwnershipReader, TaskStoreError } from "../../ports/task-repository-ports";
import type { WorktreeBasesPort } from "../../ports/worktree-bases-port";
import {
  toPublicUsageSource,
  type UsageIndexPort,
  type UsageIndexReadScope,
  type UsageReadInput,
} from "../../ports/usage-index-port";

export type UsageReportServiceDependencies = {
  index: UsageIndexPort;
  settingsConfig: Pick<CheckoutSettingsReads, "readWorkspaceCatalogSnapshot">;
  /** The worktree folders of the runner. */
  worktreeBases: Pick<WorktreeBasesPort, "managedBase" | "taskWorktree">;
  runtimeProfileService: Pick<RuntimeProfileService, "listActiveProfiles">;
  /** The tasks of workspaces in any state. They own their worktrees in a shared folder. */
  taskOwnership: Pick<TaskOwnershipReader, "listTaskDirectoriesForWorktreeOwnership">;
  timeZone: () => string;
  now: () => number;
};

/** Reads the workspaces and, for shared worktree folders, the tasks that own their worktrees. */
const workspaceFoldersOf = ({
  settingsConfig,
  worktreeBases,
  taskOwnership,
}: UsageReportServiceDependencies): Effect.Effect<
  UsageWorkspaceFolders,
  SettingsConfigError | TaskStoreError
> =>
  Effect.gen(function* () {
    const catalog = yield* settingsConfig.readWorkspaceCatalogSnapshot();
    // A workspace without a checkout has no folder on this runner, so no usage can match it.
    const workspaces = catalog.workspaces.flatMap((workspace) => {
      const checkout = checkoutForRunner(workspace);
      return checkout
        ? [
            {
              workspaceId: workspace.workspaceId,
              name: workspace.workspaceName,
              repoPath: checkout.repoPath,
              worktreeBase: worktreeBases.managedBase({
                workspaceId: workspace.workspaceId,
                worktreeBasePath: checkout.worktreeBasePath,
              }),
            },
          ]
        : [];
    });
    const sharing = workspacesWithSharedWorktrees(workspaces);
    // The administrative read admits every workspace and task state, also a closed workspace.
    const tasks =
      sharing.length === 0
        ? []
        : yield* taskOwnership.listTaskDirectoriesForWorktreeOwnership({ workspaces: sharing });
    return usageWorkspaceFolders(workspaces, tasks, worktreeBases.taskWorktree);
  });

/** Builds the usage report of one selection from the usage index. */
export const createUsageReportService = (dependencies: UsageReportServiceDependencies) => {
  const resolveEnabledSources = () =>
    dependencies.runtimeProfileService
      .listActiveProfiles()
      .pipe(Effect.flatMap((profiles) => dependencies.index.resolveSources(profiles)));
  const resolveSelection = (
    input: UsageReportReadInput | RunnerOperationInput<"usage.read">,
    scope: UsageIndexReadScope,
  ) =>
    Effect.gen(function* () {
      const enabledSources = yield* resolveEnabledSources();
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
      const excluded = "excludeSourceIds" in input ? input.excludeSourceIds : undefined;
      const selectedSources = enabledSources.filter(
        (source) => runtimes.includes(source.runtimeKind) && !excluded?.includes(source.id),
      );
      if (!selectedSources.length) return null;
      return {
        enabledRuntimes,
        runtimes: [...new Set(selectedSources.map((source) => source.runtimeKind))],
        enabledSources,
        selectedSources,
      };
    });

  return {
    listSources: () =>
      resolveEnabledSources().pipe(Effect.map((sources) => sources.map(toPublicUsageSource))),
    /** Sets the sources of committed profiles, when `isLatestCommit` still holds after they resolve. */
    syncCommittedProfiles: (
      profiles: readonly RuntimeProfileSettings[],
      isLatestCommit: Effect.Effect<boolean, HostOperationErrorAggregate>,
    ): Effect.Effect<void, HostOperationErrorAggregate> =>
      Effect.gen(function* () {
        const sources = yield* dependencies.index.resolveSources(profiles);
        if (!(yield* isLatestCommit)) return;
        const runtimes = [...new Set(sources.map((source) => source.runtimeKind))];
        yield* dependencies.index.setEnabledRuntimes(
          runtimes,
          sources.map((source) => source.id),
        );
      }),
    read: (
      input: UsageReportReadInput | RunnerOperationInput<"usage.read">,
    ): Effect.Effect<
      UsageReport,
      | HostOperationErrorAggregate
      | HostValidationErrorAggregate
      | SettingsConfigError
      | TaskStoreError
    > =>
      Effect.gen(function* () {
        const timeZone = "timeZone" in input ? input.timeZone : dependencies.timeZone();
        const nowMs = dependencies.now();
        const readRange =
          "timeZone" in input
            ? input.range
            : usageReadRange(input.range, createUsageCalendar(timeZone).dateOf(nowMs));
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
