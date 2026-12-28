import { selectedRunnerId } from "../../ports/runner-registry-port";
import {
  jsonValuesEqual,
  knownRuntimeKindValues,
  settingsSnapshotSaveInputSchema,
  type AgentModelDefault,
  type AgentRuntimesPatch,
  type RunnerWorkspaceRef,
  type RuntimeKind,
  type RuntimeProfileSettings,
  type SettingsSnapshotSaveInput,
  type GlobalConfig,
  type WorkspaceSettingsPatch,
  checkoutForRunner,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { parseConfig } from "../../config/parse-config";
import {
  applyTaskWorkflowSettings,
  savedWorkflowSettingKeys,
} from "../../config/workflow-settings";
import {
  joinAgentRuntimes,
  joinCatalogRepos,
  joinCatalogSnapshot,
  joinServerConfig,
  runnerValuesOf,
  serverConfigOf,
} from "../../config/server-settings";
import { checkRuntimeProfileKindMatch } from "../../domain/runtimes/runtime-profile-launch-fields";
import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import type { RunnerRuntimeValues, SettingsConfigPort } from "../../ports/settings-config-port";
import type { ReviewedCheckout } from "../../ports/workspace-checkouts-port";
import type { RuntimeProfileEdit } from "../runtimes/runtime-profile-service";
import type { RunnerSettingsReadPort } from "../../ports/runner-settings-port";
import type {
  ReviewedRunnerSettingsCommit,
  ServerRunnerSettingsPort,
} from "./runner-settings-commit";
import {
  readConfigWithRunnerValues,
  readCatalogWithCheckouts,
  settingsWithInventory,
} from "./runner-settings-reads";
import type {
  RuntimeProfilePlan,
  RuntimeProfileSettingsPort,
} from "../runtimes/runtime-profile-settings";
import { applySettingsEdits } from "./settings-edits";
import type { ReadWorkflowSettingsSource } from "./task-workflow-settings";
import { buildWorkspaceCatalog } from "./workspace-catalog-model";
import {
  validateGitRepoPath,
  type PreparedSettingsSnapshot,
  type SettingsWriteResult,
  type WorkspaceSettingsError,
} from "./workspace-settings-model";

const applyDefaultProfileMirrors = (
  edits: SettingsSnapshotSaveInput,
  mirrors: Partial<
    Record<RuntimeKind, { readonly enabled: boolean; readonly executablePath: string }>
  >,
): SettingsSnapshotSaveInput => {
  const source = edits.global?.agentRuntimes;
  const mirrored: AgentRuntimesPatch = { ...source };
  let changed = false;
  const mergeKind = <K extends RuntimeKind>(kind: K) => {
    const mirror = mirrors[kind];
    if (!mirror) return;
    mirrored[kind] = { ...source?.[kind], ...mirror };
    changed = true;
  };
  for (const kind of knownRuntimeKindValues) {
    mergeKind(kind);
  }
  if (!changed) return edits;
  return { ...edits, global: { ...edits.global, agentRuntimes: mirrored } };
};

const findInvalidWorkspaceModelDefaultProfile = (
  workspaces: Record<
    string,
    {
      defaultModel?: AgentModelDefault | undefined;
      namingModel?: AgentModelDefault | undefined;
      agentDefaults: Record<string, AgentModelDefault | undefined>;
    }
  >,
  allProfilesById: ReadonlyMap<string, Pick<RuntimeProfileSettings, "runtimeKind" | "name">>,
): HostValidationError | null => {
  const checkModel = (
    model: AgentModelDefault | undefined,
    field: string,
  ): HostValidationError | null => {
    if (!model?.runtimeProfileId) return null;
    const profile = allProfilesById.get(model.runtimeProfileId);
    if (!profile) {
      return new HostValidationError({
        field,
        message: `Runtime profile "${model.runtimeProfileId}" does not exist.`,
      });
    }
    return checkRuntimeProfileKindMatch(profile, model.runtimeKind, field);
  };
  for (const [workspaceId, workspace] of Object.entries(workspaces)) {
    const defaultError = checkModel(
      workspace.defaultModel,
      `workspaces.${workspaceId}.defaultModel.runtimeProfileId`,
    );
    if (defaultError) return defaultError;
    const namingError = checkModel(
      workspace.namingModel,
      `workspaces.${workspaceId}.namingModel.runtimeProfileId`,
    );
    if (namingError) return namingError;
    for (const [role, roleModel] of Object.entries(workspace.agentDefaults)) {
      const roleError = checkModel(
        roleModel,
        `workspaces.${workspaceId}.agentDefaults.${role}.runtimeProfileId`,
      );
      if (roleError) return roleError;
    }
  }
  return null;
};

export const prepareSettingsSnapshot = (
  settingsConfig: SettingsConfigPort,
  runnerSettings: RunnerSettingsReadPort,
  filesystem: Parameters<typeof validateGitRepoPath>[0],
  readWorkflowSettings: ReadWorkflowSettingsSource,
  runtimeProfiles: Pick<RuntimeProfileSettingsPort, "planPatch" | "listRemovedSummaries">,
  rawSnapshot: SettingsSnapshotSaveInput,
): Effect.Effect<PreparedSettingsSnapshot, WorkspaceSettingsError> =>
  Effect.gen(function* () {
    const edits = yield* parseConfig(settingsSnapshotSaveInputSchema, rawSnapshot);
    // Server preferences and shared overrides stay writable without a machine.
    const needsRunner =
      edits.global?.runtimeProfiles ||
      edits.global?.agentRuntimes ||
      Object.values(edits.workspaces ?? {}).some(
        (patch) => patch.checkout || patch.defaultModel || patch.namingModel || patch.agentDefaults,
      );
    if (!needsRunner) {
      const server = yield* settingsConfig.readConfig(Object.keys(edits.workspaces ?? {}));
      const current = settingsWithInventory(server, null);
      const source = yield* readWorkflowSettings();
      const next = yield* Effect.try({
        try: () =>
          applyTaskWorkflowSettings(applySettingsEdits(current, edits, []), source, {
            saved: savedWorkflowSettingKeys(current),
          }),
        catch: (cause) =>
          cause instanceof HostValidationError
            ? cause
            : new HostValidationError({ message: String(cause), cause }),
      });
      return { current, next, edits, runnerCommit: null, profilePlan: null };
    }
    const profileEdit = {
      patch: edits.global?.runtimeProfiles,
      agentRuntimesPatch: edits.global?.agentRuntimes,
    };
    const profilePlan = yield* runtimeProfiles.planPatch(profileEdit);
    const effectiveEdits = applyDefaultProfileMirrors(edits, profilePlan.defaultProfileMirrors);
    // The edits apply to the whole settings: the server values and the values of the runner.
    const { config: current, runner } = yield* readConfigWithRunnerValues(
      settingsConfig,
      runnerSettings,
      Object.keys(effectiveEdits.workspaces ?? {}),
    );
    const catalog = Object.values(effectiveEdits.workspaces ?? {}).some(movesCheckout)
      ? joinCatalogSnapshot(
          yield* settingsConfig.readWorkspaceCatalogSnapshot(),
          runner.runnerId,
          runner.checkouts,
        ).workspaces
      : Object.values(current.workspaces);
    for (const [id, patch] of Object.entries(effectiveEdits.workspaces ?? {})) {
      if (patch.checkout?.repoPath !== undefined && movesCheckout(patch)) {
        const repoPath = yield* validateGitRepoPath(filesystem, patch.checkout.repoPath);
        effectiveEdits.workspaces![id] = { ...patch, checkout: { ...patch.checkout, repoPath } };
      }
    }
    const source = yield* readWorkflowSettings();
    const next = yield* Effect.try({
      try: () =>
        applyTaskWorkflowSettings(applySettingsEdits(current, effectiveEdits, catalog), source, {
          saved: savedWorkflowSettingKeys(current),
        }),
      catch: (cause) =>
        new HostValidationError({
          message: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
    });
    const allProfilesById = new Map<string, Pick<RuntimeProfileSettings, "runtimeKind" | "name">>(
      [...profilePlan.removedProfiles, ...profilePlan.nextProfiles].map((profile) => [
        profile.id,
        profile,
      ]),
    );
    const changedModels = Object.fromEntries(
      Object.entries(effectiveEdits.workspaces ?? {}).flatMap(([id, patch]) => {
        const workspace = next.workspaces[id];
        if (!workspace) return [];
        return [
          [
            id,
            {
              ...(patch.defaultModel &&
                workspace.defaultModel && { defaultModel: workspace.defaultModel }),
              ...(patch.namingModel &&
                workspace.namingModel && { namingModel: workspace.namingModel }),
              agentDefaults: Object.fromEntries(
                [
                  ...Object.keys(patch.agentDefaults?.create ?? {}),
                  ...Object.keys(patch.agentDefaults?.update ?? {}),
                ].map((role) => [role, workspace.agentDefaults[role]]),
              ),
            },
          ],
        ];
      }),
    );
    const hasMissingReference = Object.values(changedModels).some((workspace) =>
      [
        workspace.defaultModel,
        workspace.namingModel,
        ...Object.values(workspace.agentDefaults),
      ].some((model) => model?.runtimeProfileId && !allProfilesById.has(model.runtimeProfileId)),
    );
    if (hasMissingReference) {
      const removedProfiles = yield* runtimeProfiles.listRemovedSummaries();
      for (const profile of removedProfiles) {
        if (!allProfilesById.has(profile.id)) {
          allProfilesById.set(profile.id, profile);
        }
      }
    }
    const invalidProfileError = findInvalidWorkspaceModelDefaultProfile(
      changedModels,
      allProfilesById,
    );
    if (invalidProfileError) {
      return yield* invalidProfileError;
    }
    return {
      current,
      next,
      edits: effectiveEdits,
      profilePlan,
      runnerCommit: runnerCommitOf(effectiveEdits, current, next, profileEdit, profilePlan),
    };
  });

/** True when a workspace patch points its checkout to another folder. */
const movesCheckout = (patch: WorkspaceSettingsPatch): boolean =>
  patch.checkout?.repoPath !== undefined &&
  patch.checkout.repoPath !== patch.checkout.expectedRepoPath;

/** The machine settings of each runtime kind that a save changes. */
const changedRuntimeValues = (
  current: GlobalConfig["agentRuntimes"],
  next: GlobalConfig["agentRuntimes"],
): Record<string, RunnerRuntimeValues> =>
  Object.fromEntries(
    Object.entries(next).flatMap(([kind, runtime]) => {
      const before = current[kind];
      if (
        !runtime ||
        (before?.enabled === runtime.enabled && before.executablePath === runtime.executablePath)
      )
        return [];
      return [[kind, { enabled: runtime.enabled, executablePath: runtime.executablePath }]];
    }),
  );

/**
 * The edits without their checkout patches. The runner saved the checkouts before, so the server
 * config already reads the new folders.
 */
const withoutCheckoutEdits = (edits: SettingsSnapshotSaveInput): SettingsSnapshotSaveInput =>
  edits.workspaces === undefined
    ? edits
    : {
        ...edits,
        workspaces: Object.fromEntries(
          Object.entries(edits.workspaces).map(
            ([workspaceId, { checkout: _checkout, ...patch }]) => [workspaceId, patch],
          ),
        ),
      };

/**
 * The binding of a checkout whose folders a save changes. The runner holds the folders, so only
 * the event of this binding tells the other clients to read the workspaces again.
 */
const changedFolderBinding = (edits: SettingsSnapshotSaveInput): RunnerWorkspaceRef | undefined => {
  for (const [workspaceId, { checkout }] of Object.entries(edits.workspaces ?? {}))
    if (checkout && (checkout.repoPath !== undefined || checkout.worktreeBasePath !== undefined))
      return { workspaceId, runnerId: checkout.runnerId };
  return undefined;
};

/** The next checkout of each workspace whose checkout a save edits. */
const editedCheckoutsOf = (
  edits: SettingsSnapshotSaveInput,
  next: GlobalConfig,
): ReviewedCheckout[] =>
  Object.entries(edits.workspaces ?? {}).flatMap(([workspaceId, patch]) => {
    const checkout =
      patch.checkout && checkoutForRunner(next.workspaces[workspaceId], patch.checkout.runnerId);
    return checkout
      ? [
          {
            workspaceId,
            repoPath: checkout.repoPath,
            expectedRepoPath: patch.checkout?.expectedRepoPath,
            overrides: patch.checkout?.overrides,
            worktreeBasePath: checkout.worktreeBasePath ?? null,
          },
        ]
      : [];
  });

/**
 * The runner part of a save, in one runner operation: runtime profiles with their secrets, the
 * machine settings of each runtime kind, and the checkouts. It is null when the save changes none
 * of them.
 */
const runnerCommitOf = (
  edits: SettingsSnapshotSaveInput,
  current: GlobalConfig,
  next: GlobalConfig,
  profileEdit: RuntimeProfileEdit,
  profilePlan: RuntimeProfilePlan,
): ReviewedRunnerSettingsCommit | null => {
  const hasProfilePatch = edits.global?.runtimeProfiles !== undefined || profilePlan.changed;
  // The machine settings of each runtime kind that this save changes on the runner.
  const defaults = changedRuntimeValues(current.agentRuntimes, next.agentRuntimes);
  const editsCheckouts = Object.values(edits.workspaces ?? {}).some((patch) => patch.checkout);
  if (!hasProfilePatch && Object.keys(defaults).length === 0 && !editsCheckouts) return null;
  return {
    profileEdit: hasProfilePatch
      ? {
          ...profileEdit,
          createdProfileIds: profilePlan.createdProfileIds,
          reviewedProfiles: profilePlan.currentProfiles,
        }
      : undefined,
    defaults,
    checkouts: editedCheckoutsOf(edits, next),
  };
};

export const saveSettingsSnapshotWith = <A, E>(
  settingsConfig: SettingsConfigPort,
  runner: {
    readonly runnerSettings: ServerRunnerSettingsPort;
  },
  readWorkflowSettings: ReadWorkflowSettingsSource,
  prepared: PreparedSettingsSnapshot,
  commit: (
    write: Effect.Effect<SettingsWriteResult, WorkspaceSettingsError>,
  ) => Effect.Effect<A, E>,
): Effect.Effect<A, E | WorkspaceSettingsError> => {
  const { edits, runnerCommit } = prepared;
  // A save with a runner part saves it first, so a later failure leaves it saved.
  const runnerSaved = runnerCommit !== null;
  return commit(
    Effect.gen(function* () {
      const editedKinds = Object.keys(edits.global?.agentRuntimes ?? {});
      const reviewedPolicies = serverConfigOf(prepared.current).agentRuntimes;
      if (runnerSaved) {
        const { moved } = yield* runner.runnerSettings.commitReviewed(runnerCommit);
        if (moved) yield* settingsConfig.bumpCatalogRevision();
      }
      const source = yield* readWorkflowSettings();
      // The runner saved its values above, so they are the values of `prepared.next`.
      const runnerValues = prepared.profilePlan
        ? runnerValuesOf(prepared.next, yield* selectedRunnerId)
        : null;
      // Rebase the prepared edits on the current rows inside the write transaction. The edits
      // apply to the whole settings, and the server keeps its values of the result.
      const persistence = yield* settingsConfig
        .applyConfigChange(
          (current, catalog) => {
            for (const kind of editedKinds) {
              if (!jsonValuesEqual(current.agentRuntimes[kind], reviewedPolicies[kind]))
                throw new HostValidationError({
                  field: "agentRuntimes",
                  message: `Runtime ${kind} settings changed during review. Preview and save settings again.`,
                });
            }
            const whole = runnerValues
              ? joinServerConfig(current, runnerValues)
              : settingsWithInventory(current, null);
            return serverConfigOf(
              applyTaskWorkflowSettings(
                applySettingsEdits(
                  whole,
                  withoutCheckoutEdits(edits),
                  runnerValues
                    ? joinCatalogRepos(catalog, runnerValues.runnerId, runnerValues.checkouts)
                    : [],
                ),
                source,
                { saved: savedWorkflowSettingKeys(current) },
              ),
            );
          },
          Object.keys(edits.workspaces ?? {}),
          changedFolderBinding(edits),
        )
        .pipe(
          Effect.mapError((cause) =>
            runnerSaved
              ? new HostOperationError({
                  operation: "settingsSnapshot.saveShared",
                  message: `The runtime settings and repository folders are saved, but the other settings are not: ${cause.message}`,
                  cause,
                })
              : cause,
          ),
        );
      const catalog = yield* readCatalogWithCheckouts(
        settingsConfig,
        runner.runnerSettings,
        persistence.config,
        persistence.catalog,
      );
      return {
        shared: persistence.shared,
        preferences: persistence.preferences,
        ...(runnerValues && {
          agentRuntimes: joinAgentRuntimes(persistence.config.agentRuntimes, runnerValues.runtimes),
        }),
        workspaces: buildWorkspaceCatalog(catalog).openWorkspaces,
      };
    }),
  );
};
