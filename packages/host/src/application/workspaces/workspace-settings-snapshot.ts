import {
  jsonValuesEqual,
  knownRuntimeKindValues,
  settingsSnapshotSaveInputSchema,
  type AgentModelDefault,
  type AgentRuntimesPatch,
  type RuntimeKind,
  type RuntimeProfileSettings,
  type SettingsSnapshotSaveInput,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { parseConfig } from "../../config/parse-config";
import {
  applyTaskWorkflowSettings,
  savedWorkflowSettingKeys,
} from "../../config/workflow-settings";
import { checkRuntimeProfileKindMatch } from "../../domain/runtimes/runtime-profile-launch-fields";
import { HostValidationError } from "../../effect/host-errors";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import type { RuntimeProfileService } from "../runtimes/runtime-profile-service";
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
  readWorkflowSettings: ReadWorkflowSettingsSource,
  runtimeProfileService: RuntimeProfileService,
  rawSnapshot: SettingsSnapshotSaveInput,
): Effect.Effect<PreparedSettingsSnapshot, WorkspaceSettingsError> =>
  Effect.gen(function* () {
    const edits = yield* parseConfig(settingsSnapshotSaveInputSchema, rawSnapshot);
    const profilePlan = yield* runtimeProfileService.planPatch({
      patch: edits.global?.runtimeProfiles,
      agentRuntimesPatch: edits.global?.agentRuntimes,
    });
    const effectiveEdits = applyDefaultProfileMirrors(edits, profilePlan.defaultProfileMirrors);
    const current = yield* settingsConfig.readConfig(Object.keys(effectiveEdits.workspaces ?? {}));
    const catalog = Object.values(effectiveEdits.workspaces ?? {}).some(
      (patch) => patch.repoPath !== undefined && patch.repoPath !== patch.expectedRepoPath,
    )
      ? (yield* settingsConfig.readWorkspaceCatalogSnapshot()).workspaces
      : Object.values(current.workspaces);
    for (const [id, patch] of Object.entries(effectiveEdits.workspaces ?? {})) {
      if (patch.repoPath !== undefined && patch.repoPath !== patch.expectedRepoPath) {
        const repoPath = yield* validateGitRepoPath(settingsConfig, patch.repoPath);
        effectiveEdits.workspaces![id] = { ...patch, repoPath };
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
    const hasMissingReference = Object.values(next.workspaces).some((workspace) =>
      [
        workspace.defaultModel,
        workspace.namingModel,
        ...Object.values(workspace.agentDefaults),
      ].some((model) => model?.runtimeProfileId && !allProfilesById.has(model.runtimeProfileId)),
    );
    if (hasMissingReference) {
      const removedProfiles = yield* runtimeProfileService.listRemovedSummaries();
      for (const profile of removedProfiles) {
        if (!allProfilesById.has(profile.id)) {
          allProfilesById.set(profile.id, profile);
        }
      }
    }
    const invalidProfileError = findInvalidWorkspaceModelDefaultProfile(
      next.workspaces,
      allProfilesById,
    );
    if (invalidProfileError) {
      return yield* invalidProfileError;
    }
    return { current, next, edits: effectiveEdits, profilePlan };
  });

const runtimeProfileSetsEqual = (
  left: readonly RuntimeProfileSettings[],
  right: readonly RuntimeProfileSettings[],
): boolean => {
  if (left.length !== right.length) return false;
  const rightById = new Map(right.map((profile) => [profile.id, profile]));
  return left.every((profile) => {
    const candidate = rightById.get(profile.id);
    return candidate !== undefined && jsonValuesEqual(profile, candidate);
  });
};

export const saveSettingsSnapshotWith = <A, E>(
  settingsConfig: SettingsConfigPort,
  readWorkflowSettings: ReadWorkflowSettingsSource,
  runtimeProfileService: RuntimeProfileService,
  prepared: PreparedSettingsSnapshot,
  commit: (
    write: Effect.Effect<SettingsWriteResult, WorkspaceSettingsError>,
  ) => Effect.Effect<A, E>,
): Effect.Effect<A, E | WorkspaceSettingsError> => {
  const { edits, profilePlan } = prepared;
  const hasProfilePatch =
    edits.global?.runtimeProfiles !== undefined ||
    profilePlan.dbPlan.create.length > 0 ||
    profilePlan.dbPlan.update.length > 0 ||
    profilePlan.dbPlan.remove.length > 0 ||
    profilePlan.secretChangedProfileIds.size > 0;
  return commit(
    Effect.gen(function* () {
      if (hasProfilePatch) {
        const latestProfiles = yield* runtimeProfileService.listActiveProfiles();
        if (!runtimeProfileSetsEqual(latestProfiles, profilePlan.currentProfiles)) {
          return yield* new HostValidationError({
            field: "runtimeProfiles",
            message: "Runtime profiles changed during review. Preview and save settings again.",
          });
        }
      }
      const source = yield* readWorkflowSettings();
      // Rebase the prepared edits on the current rows inside the write transaction.
      const persistence = yield* runtimeProfileService.commitWithSecrets(profilePlan, (dbPlan) =>
        settingsConfig.applyConfigChange(
          (current, catalog) => {
            for (const kind of Object.keys(edits.global?.agentRuntimes ?? {})) {
              if (
                !jsonValuesEqual(current.agentRuntimes[kind], prepared.current.agentRuntimes[kind])
              )
                throw new HostValidationError({
                  field: "agentRuntimes",
                  message: `Runtime ${kind} settings changed during review. Preview and save settings again.`,
                });
            }
            return applyTaskWorkflowSettings(applySettingsEdits(current, edits, catalog), source, {
              saved: savedWorkflowSettingKeys(current),
            });
          },
          Object.keys(edits.workspaces ?? {}),
          { runtimeProfilePlan: dbPlan },
        ),
      );
      return {
        shared: persistence.shared,
        preferences: persistence.preferences,
        agentRuntimes: persistence.config.agentRuntimes,
        workspaces: buildWorkspaceCatalog(
          settingsConfig,
          yield* settingsConfig.readWorkspaceCatalogSnapshot(persistence.config),
        ).openWorkspaces,
      };
    }),
  );
};
