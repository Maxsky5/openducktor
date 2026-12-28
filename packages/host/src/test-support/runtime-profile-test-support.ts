import {
  defaultRuntimeProfileFromSetting,
  knownRuntimeKindValues,
  type AgentRuntimes,
  type RuntimeKind,
  type RuntimeProfileId,
  type RuntimeProfileSettings,
} from "@openducktor/contracts";
import { Effect } from "effect";
import {
  createRuntimeProfileService,
  type RuntimeProfileService,
} from "../application/runtimes/runtime-profile-service";
import { createRunnerRuntimeProfileSettings } from "../application/runtimes/runtime-profile-settings";
import { createDefaultGlobalConfig } from "../config/global-config";
import {
  createRunnerSettingsCommit,
  type ServerRunnerSettingsPort,
} from "../application/workspaces/runner-settings-commit";
import type { RunnerSettingsPort, RunnerSettingsReadPort } from "../ports/runner-settings-port";
import { withTestInventory } from "./runner-store-test-doubles";
import type {
  RuntimeProfileSecretMap,
  RuntimeProfileSecretStorePort,
} from "../ports/runtime-profile-secret-store-port";
import type {
  RuntimeProfileDbWritePlan,
  RuntimeProfileStorePort,
  StoredRuntimeProfile,
} from "../ports/runtime-profile-store-port";
import { joinAgentRuntimes, serverConfigOf } from "../config/server-settings";

export const defaultRuntimeProfilesFromAgentRuntimes = (
  agentRuntimes: Record<
    RuntimeKind,
    { readonly enabled: boolean; readonly executablePath: string }
  >,
): RuntimeProfileSettings[] =>
  knownRuntimeKindValues.map((kind) => defaultRuntimeProfileFromSetting(kind, agentRuntimes[kind]));

const toStoredProfile = (
  profile: RuntimeProfileSettings | StoredRuntimeProfile,
): StoredRuntimeProfile =>
  "removed" in profile
    ? { ...profile }
    : { ...profile, createdAt: 0, removedAt: null, removed: false };

const createInMemorySecretStore = (
  initial: Record<string, RuntimeProfileSecretMap> = {},
): RuntimeProfileSecretStorePort => {
  const secrets = new Map<string, RuntimeProfileSecretMap>(
    Object.entries(initial).map(([id, map]) => [id, { ...map }]),
  );
  const snapshots = new Map<string, RuntimeProfileSecretMap>();
  let nextSnapshotId = 1;
  return {
    read: (profileId) => Effect.sync(() => ({ ...secrets.get(profileId) })),
    save: (profileId, map) =>
      Effect.sync(() => {
        secrets.set(profileId, { ...map });
      }),
    delete: (profileId) =>
      Effect.sync(() => {
        secrets.delete(profileId);
      }),
    snapshot: (profileId) =>
      Effect.sync(() => {
        const existing = secrets.get(profileId);
        if (!existing) return null;
        const token = String(nextSnapshotId++);
        snapshots.set(token, { ...existing });
        return token;
      }),
    restore: (profileId, snapshot) =>
      Effect.sync(() => {
        if (snapshot === null) {
          secrets.delete(profileId);
          return;
        }
        const saved = snapshots.get(snapshot);
        if (saved) secrets.set(profileId, { ...saved });
        else secrets.delete(profileId);
      }),
  };
};

export const createTestRuntimeProfileService = (options?: {
  profiles?: readonly (RuntimeProfileSettings | StoredRuntimeProfile)[];
  readAgentRuntimes?: () => AgentRuntimes;
  /** The runner values whose runtime machine settings the default profiles follow. */
  runnerValues?: Pick<RunnerSettingsPort, "readValues">;
  readEnv?: () => NodeJS.ProcessEnv;
  secrets?: Record<string, RuntimeProfileSecretMap>;
}): RuntimeProfileService => {
  const initialProfiles =
    options?.profiles ??
    defaultRuntimeProfilesFromAgentRuntimes(createDefaultGlobalConfig().agentRuntimes);
  const stored = new Map<RuntimeProfileId, StoredRuntimeProfile>(
    initialProfiles.map((profile) => [profile.id, toStoredProfile(profile)]),
  );

  const loadProfiles = (): Effect.Effect<Map<RuntimeProfileId, StoredRuntimeProfile>> => {
    if (options?.readAgentRuntimes) {
      const read = options.readAgentRuntimes;
      return Effect.sync(
        () =>
          new Map(
            defaultRuntimeProfilesFromAgentRuntimes(read()).map((profile) => [
              profile.id,
              toStoredProfile(profile),
            ]),
          ),
      );
    }
    if (options?.runnerValues) {
      const runnerValues = options.runnerValues;
      return runnerValues.readValues().pipe(
        Effect.map(({ runtimes }) =>
          joinAgentRuntimes(serverConfigOf(createDefaultGlobalConfig()).agentRuntimes, runtimes),
        ),
        Effect.catch(() => Effect.succeed(createDefaultGlobalConfig().agentRuntimes)),
        Effect.map((agentRuntimes) => {
          const merged = new Map(stored);
          for (const profile of defaultRuntimeProfilesFromAgentRuntimes(agentRuntimes)) {
            const existing = merged.get(profile.id);
            merged.set(
              profile.id,
              existing
                ? {
                    ...existing,
                    enabled: profile.enabled,
                    executablePath: profile.executablePath,
                  }
                : toStoredProfile(profile),
            );
          }
          return merged;
        }),
      );
    }
    return Effect.sync(() => new Map(stored));
  };

  const applyPlan = (dbPlan: RuntimeProfileDbWritePlan) => {
    for (const removed of dbPlan.remove) {
      const existing = stored.get(removed.id);
      if (existing) {
        stored.set(removed.id, {
          ...existing,
          enabled: false,
          removed: true,
          removedAt: removed.removedAt,
        });
      }
    }
    for (const updated of dbPlan.update) {
      const existing = stored.get(updated.id);
      stored.set(updated.id, {
        ...updated,
        createdAt: existing?.createdAt ?? 0,
        removedAt: null,
        removed: false,
      });
    }
    for (const created of dbPlan.create) {
      stored.set(created.id, { ...created, removedAt: null, removed: false });
    }
  };

  const profileStore: RuntimeProfileStorePort = {
    list: (listOptions) =>
      loadProfiles().pipe(
        Effect.map((map) =>
          [...map.values()].filter((profile) => listOptions?.includeRemoved || !profile.removed),
        ),
      ),
    listRemovedSummaries: () =>
      loadProfiles().pipe(
        Effect.map((map) =>
          [...map.values()]
            .filter((profile) => profile.removed)
            .map(({ id, runtimeKind, name }) => ({ id, runtimeKind, name })),
        ),
      ),
    getById: (profileId) => loadProfiles().pipe(Effect.map((map) => map.get(profileId) ?? null)),
  };

  const base = createRuntimeProfileService({
    profileStore,
    secretStore: createInMemorySecretStore(options?.secrets),
    readEnv: options?.readEnv ?? (() => process.env),
    checkDirectory: () => Effect.succeed({ exists: true, isDirectory: true }),
  });

  return {
    ...base,
    commitPatch: (input) =>
      base.commitPatch({
        ...input,
        commitDb: (dbPlan) =>
          input.commitDb(dbPlan).pipe(Effect.tap(() => Effect.sync(() => applyPlan(dbPlan)))),
      }),
  };
};

/**
 * The runtime profile settings and the runner settings of a test runner, over one test profile
 * service. The runner settings read the values of `runnerSettings`, and a commit saves to it.
 */
export const createTestRunnerProfileSettings = (
  runnerSettings: RunnerSettingsReadPort & Pick<RunnerSettingsPort, "commitSettings">,
  options?: Parameters<typeof createTestRuntimeProfileService>[0],
) => {
  const service = createTestRuntimeProfileService(options);
  return {
    runtimeProfiles: createRunnerRuntimeProfileSettings(service),
    runnerSettings: {
      ...withTestInventory({ readValues: () => runnerSettings.readValues() }),
      ...createRunnerSettingsCommit(service, runnerSettings),
    } satisfies ServerRunnerSettingsPort,
  };
};
