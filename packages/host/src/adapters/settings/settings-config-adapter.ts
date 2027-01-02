import { isNoProjectWorkspace, jsonValuesEqual } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  type HostPreferences,
  hostPreferencesSchema,
  composeServerConfig,
  toHostPreferences,
} from "../../config/global-config";
import { serverConfigSchema, serverRepoConfigSchema } from "../../config/server-settings";
import { noProjectRepoConfig } from "../../config/no-project-workspace";
import { parseConfig } from "../../config/parse-config";
import { readHostPreferences, writePreferences } from "./settings-config-file";
import { HostOperationError, HostValidationError, errorMessage } from "../../effect/host-errors";
import { createSerialLane } from "../../effect/serial-gate";
import type { SharedSettingsDatabase, SettingsConfigPort } from "../../ports/settings-config-port";

const globalSettingsSchema = serverConfigSchema.omit({ workspaces: true });
const preferenceKeys = hostPreferencesSchema.keyof().options;

export type CreateSettingsConfigAdapterInput = {
  configPath: string;
  sharedSettings: SharedSettingsDatabase;
};

/** The settings of the server: the server database and the preferences file. */
export const createSettingsConfigAdapter = ({
  configPath,
  sharedSettings,
}: CreateSettingsConfigAdapterInput): SettingsConfigPort => {
  const serialize = createSerialLane().run;
  const changePreferences: SharedSettingsDatabase["withPreferenceWrite"] = (change) =>
    serialize(sharedSettings.withPreferenceWrite(change));
  const readPreferences = () => readHostPreferences(configPath);
  const withRepoPreferences = (read: ReturnType<SharedSettingsDatabase["readRepoConfig"]>) =>
    Effect.gen(function* () {
      const repo = yield* read;
      if (repo === null) return null;
      const preferences = yield* readPreferences();
      return yield* parseConfig(serverRepoConfigSchema, {
        ...repo,
        ...preferences.workspaceUi[repo.workspaceId],
      });
    });
  const applyConfigChange: SettingsConfigPort["applyConfigChange"] = (
    change,
    workspaceIds,
    additions,
  ) =>
    serialize(
      Effect.gen(function* () {
        const preferences = yield* readPreferences();
        const result = yield* sharedSettings.updateConfig(
          (current, catalog) =>
            serverConfigSchema.parse(change(composeServerConfig(current, preferences), catalog)),
          workspaceIds,
          additions,
        );
        const shared = result.changed ? ("saved" as const) : ("unchanged" as const);
        const edit = preferenceEdit(
          preferences,
          toHostPreferences(result.next),
          workspaceIds ?? Object.keys(preferences.workspaceUi),
        );
        if (edit === null)
          return { shared, preferences: "unchanged" as const, config: result.next };
        // The transaction can wait for another host. Read the file again so that this change
        // writes only the preferences that it changed and keeps the edits of the other host.
        const persisted = yield* Effect.result(
          sharedSettings.withPreferenceWrite(
            Effect.gen(function* () {
              const latest = yield* readPreferences();
              const next = edit(latest);
              if (jsonValuesEqual(latest, next))
                return { preferences: "unchanged" as const, saved: latest };
              yield* writePreferences(configPath, next);
              return { preferences: "saved" as const, saved: next };
            }),
          ),
        );
        if (persisted._tag === "Failure") {
          if (!result.changed) return yield* Effect.fail(persisted.failure);
          return {
            shared: "saved" as const,
            preferences: { message: persisted.failure.message },
            config: composeServerConfig(result.next, preferences),
          };
        }
        return {
          shared,
          preferences: persisted.success.preferences,
          config: composeServerConfig(result.next, persisted.success.saved),
        };
      }),
    );
  const savePreferences = (previous: HostPreferences, next: HostPreferences) =>
    jsonValuesEqual(previous, next)
      ? Effect.succeed(next)
      : writePreferences(configPath, next).pipe(Effect.as(next));
  return {
    readGlobalConfig() {
      return Effect.gen(function* () {
        const shared = yield* sharedSettings.readGlobalConfig();
        const {
          version: _version,
          workspaceUi: _workspaceUi,
          ...preferences
        } = yield* readPreferences();
        return yield* parseConfig(globalSettingsSchema, { ...shared, ...preferences });
      });
    },
    readAutopilotSettings: () => sharedSettings.readAutopilotSettings(),
    bumpCatalogRevision: () => sharedSettings.bumpCatalogRevision(),
    readRepoConfig: (workspaceId) =>
      withRepoPreferences(
        sharedSettings
          .readRepoConfig(workspaceId)
          .pipe(
            Effect.map(
              (saved) =>
                saved ?? (isNoProjectWorkspace(workspaceId) ? noProjectRepoConfig() : null),
            ),
          ),
      ),
    readWorkspaceCatalogSnapshot(savedPreferences) {
      return Effect.gen(function* () {
        const snapshot = yield* sharedSettings.readWorkspaceCatalogSnapshot();
        const { workspaceOrder, activeWorkspace } = savedPreferences ?? (yield* readPreferences());
        return { ...snapshot, workspaceOrder, activeWorkspace };
      });
    },
    readConfig(workspaceIds) {
      return Effect.gen(function* () {
        const shared = yield* sharedSettings.readConfig(workspaceIds);
        return composeServerConfig(shared, yield* readPreferences());
      });
    },
    applyConfigChange,
    updateConfig: (change, workspaceIds) =>
      applyConfigChange(change, workspaceIds).pipe(
        Effect.flatMap((result) =>
          result.preferences !== "saved" && result.preferences !== "unchanged"
            ? Effect.fail(
                new HostOperationError({
                  operation: "settingsConfig.updateConfig",
                  message: `Shared settings saved, but preferences could not be saved. Reload to confirm the saved settings before retrying. ${result.preferences.message}`,
                }),
              )
            : Effect.succeed(result.config),
        ),
      ),
    updatePreferences: (change) =>
      changePreferences(
        Effect.gen(function* () {
          const current = yield* readPreferences();
          const next = yield* Effect.try({
            try: () => hostPreferencesSchema.parse(change(structuredClone(current))),
            catch: (cause) =>
              cause instanceof HostValidationError
                ? cause
                : new HostValidationError({ message: errorMessage(cause), cause }),
          });
          return yield* savePreferences(current, next);
        }),
      ),
    updateWorkspacePreferences: (workspaceId, change) =>
      changePreferences(
        Effect.gen(function* () {
          const shared = yield* sharedSettings.readRepoConfig(workspaceId);
          if (shared === null)
            return yield* new HostValidationError({
              field: "workspaceId",
              message: `Workspace not found in config: ${workspaceId}. Add/select the workspace before updating configuration.`,
            });
          const preferences = yield* readPreferences();
          const current = yield* parseConfig(serverRepoConfigSchema, {
            ...shared,
            ...preferences.workspaceUi[workspaceId],
          });
          const next = yield* Effect.try({
            try: () =>
              serverRepoConfigSchema.parse({ ...current, agentStudioState: change(current) }),
            catch: (cause) =>
              cause instanceof HostValidationError
                ? cause
                : new HostValidationError({ message: errorMessage(cause), cause }),
          });
          yield* savePreferences(preferences, {
            ...preferences,
            workspaceUi: {
              ...preferences.workspaceUi,
              [workspaceId]: { agentStudioState: next.agentStudioState },
            },
          });
          return next;
        }),
      ),
  };
};

/**
 * Returns the edit that applies to the latest preferences only the preferences that differ
 * between `before` and `changed`, or null when none differ. `workspaceIds` names the workspaces
 * whose UI state the change can touch. `changed` holds no UI state for a workspace that the
 * change removed.
 */
const preferenceEdit = (
  before: HostPreferences,
  changed: HostPreferences,
  workspaceIds: readonly string[],
): ((latest: HostPreferences) => HostPreferences) | null => {
  const keys = preferenceKeys.filter(
    (key) => key !== "workspaceUi" && !jsonValuesEqual(before[key], changed[key]),
  );
  const workspaceUiIds = [
    ...new Set([...workspaceIds, ...Object.keys(changed.workspaceUi)]),
  ].filter((id) => !jsonValuesEqual(before.workspaceUi[id], changed.workspaceUi[id]));
  if (keys.length === 0 && workspaceUiIds.length === 0) return null;
  return (latest) => {
    const next: HostPreferences = { ...latest, workspaceUi: { ...latest.workspaceUi } };
    for (const key of keys) copyPreference(next, changed, key);
    for (const id of workspaceUiIds) {
      const value = changed.workspaceUi[id];
      if (value === undefined) delete next.workspaceUi[id];
      else next.workspaceUi[id] = value;
    }
    return next;
  };
};

const copyPreference = <Key extends keyof HostPreferences>(
  target: HostPreferences,
  source: HostPreferences,
  key: Key,
): void => {
  target[key] = source[key];
};
