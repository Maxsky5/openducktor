import {
  defaultRuntimeProfileId,
  knownRuntimeKindValues,
  type AgentRuntimesPatch,
  type RuntimeKind,
  type RuntimeProfileId,
  type RuntimeProfileSavedSessionImpact,
  type RuntimeProfileSettings,
  type RuntimeProfilesPatch,
} from "@openducktor/contracts";
import { Effect, Exit } from "effect";
import { checkRuntimeProfileKindMatch } from "../../domain/runtimes/runtime-profile-launch-fields";
import {
  HostOperationError,
  type HostError,
  type HostOperationErrorAggregate,
} from "../../effect/host-errors";
import type { DirectoryCheck } from "../../ports/runtime-profile-launch-port";
import type { RuntimeProfileSecretStorePort } from "../../ports/runtime-profile-secret-store-port";
import {
  stripStoredRuntimeProfile,
  type RemovedRuntimeProfileSummary,
  type RuntimeProfileDbWritePlan,
  type RuntimeProfileStorePort,
  type StoredRuntimeProfile,
} from "../../ports/runtime-profile-store-port";
import {
  runtimeProfileDisabledError,
  runtimeProfileRemovedError,
} from "./runtime-orchestration-errors";
import {
  resolveRuntimeProfileLaunchSettings,
  type RuntimeProfileLaunchSettings,
} from "./runtime-profile-launch";
import {
  planRuntimeProfilePatch,
  type PreparedRuntimeProfilePlan,
  type RuntimeProfileServiceError,
  type SecretChangeAction,
} from "./runtime-profile-patch-planner";

type RequireProfileForKindOptions = {
  readonly rejectRemoved?: boolean | undefined;
  readonly rejectDisabled?: boolean | undefined;
  readonly rejectMissing?: boolean | undefined;
  readonly operation?: string | undefined;
};

export type RuntimeProfileService = {
  listProfiles(options?: {
    includeRemoved?: boolean;
  }): Effect.Effect<StoredRuntimeProfile[], RuntimeProfileServiceError>;
  listActiveProfiles(): Effect.Effect<RuntimeProfileSettings[], RuntimeProfileServiceError>;
  listRemovedSummaries(): Effect.Effect<RemovedRuntimeProfileSummary[], RuntimeProfileServiceError>;
  getProfile(
    profileId: RuntimeProfileId,
  ): Effect.Effect<StoredRuntimeProfile | null, RuntimeProfileServiceError>;
  requireProfileForKind(
    kind: RuntimeKind,
    profileId?: RuntimeProfileId | undefined,
    options?: RequireProfileForKindOptions,
  ): Effect.Effect<
    { readonly profileId: RuntimeProfileId; readonly profile: StoredRuntimeProfile | null },
    HostError
  >;
  planPatch(input: {
    patch?: RuntimeProfilesPatch | undefined;
    agentRuntimesPatch?: AgentRuntimesPatch | undefined;
  }): Effect.Effect<PreparedRuntimeProfilePlan, RuntimeProfileServiceError>;
  previewSavedSessionImpacts(
    plan: PreparedRuntimeProfilePlan,
  ): Effect.Effect<RuntimeProfileSavedSessionImpact[], RuntimeProfileServiceError>;
  commitWithSecrets<A, E>(
    plan: PreparedRuntimeProfilePlan,
    commitDb: (dbPlan: RuntimeProfileDbWritePlan) => Effect.Effect<A, E>,
  ): Effect.Effect<A, E | HostOperationErrorAggregate>;
  resolveLaunchSettings(
    profile: RuntimeProfileSettings,
    options: { readonly includeSecrets: boolean },
  ): Effect.Effect<RuntimeProfileLaunchSettings, HostOperationErrorAggregate>;
  resolveLaunchSettingsById(
    profileId: RuntimeProfileId,
    options: { readonly includeSecrets: boolean; readonly expectedKind?: RuntimeKind | undefined },
  ): Effect.Effect<RuntimeProfileLaunchSettings, HostError>;
};

export const createRuntimeProfileService = ({
  profileStore,
  secretStore,
  readEnv,
  checkDirectory,
  now = () => Date.now(),
  createId = (runtimeKind: RuntimeKind) => `${runtimeKind}-${crypto.randomUUID().slice(0, 8)}`,
}: {
  profileStore: RuntimeProfileStorePort;
  secretStore: RuntimeProfileSecretStorePort;
  readEnv: () => NodeJS.ProcessEnv;
  checkDirectory: DirectoryCheck;
  now?: () => number;
  createId?: (runtimeKind: RuntimeKind) => RuntimeProfileId;
}): RuntimeProfileService => {
  const secretChangesByPlan = new WeakMap<
    PreparedRuntimeProfilePlan,
    ReadonlyMap<RuntimeProfileId, SecretChangeAction>
  >();

  const listActiveProfiles: RuntimeProfileService["listActiveProfiles"] = () =>
    profileStore
      .list({ includeRemoved: false })
      .pipe(Effect.map((profiles) => profiles.map(stripStoredRuntimeProfile)));

  const requireProfileForKind: RuntimeProfileService["requireProfileForKind"] = (
    kind,
    runtimeProfileId,
    options,
  ) =>
    Effect.gen(function* () {
      const profileId = runtimeProfileId ?? defaultRuntimeProfileId(kind);
      if (
        runtimeProfileId === undefined &&
        !options?.rejectMissing &&
        !options?.rejectDisabled &&
        !options?.rejectRemoved
      ) {
        return { profileId, profile: null };
      }
      const profile = yield* profileStore.getById(profileId);
      if (profile) {
        const kindMismatch = checkRuntimeProfileKindMatch(profile, kind);
        if (kindMismatch) {
          return yield* kindMismatch;
        }
        if (options?.rejectRemoved && profile.removed) {
          return yield* runtimeProfileRemovedError({
            operation: options.operation ?? "runtimeProfiles.requireProfileForKind",
            runtimeKind: profile.runtimeKind,
            runtimeProfileId: profile.id,
            profileName: profile.name,
          });
        }
        if (options?.rejectDisabled && !profile.enabled) {
          return yield* runtimeProfileDisabledError({
            operation: options.operation ?? "runtimeProfiles.requireProfileForKind",
            runtimeKind: profile.runtimeKind,
            runtimeProfileId: profile.id,
            profileName: profile.name,
          });
        }
        return { profileId, profile };
      }
      if (options?.rejectMissing) {
        const inferredKind =
          knownRuntimeKindValues.find((candidate) => candidate === profileId) ?? kind;
        return yield* runtimeProfileRemovedError({
          operation: options.operation ?? "runtimeProfiles.requireProfileForKind",
          runtimeKind: inferredKind,
          runtimeProfileId: profileId,
        });
      }
      return { profileId, profile: null };
    });

  const planPatch: RuntimeProfileService["planPatch"] = ({ patch, agentRuntimesPatch }) =>
    planRuntimeProfilePatch({
      profileStore,
      secretStore,
      checkDirectory,
      now,
      createId,
      patch,
      agentRuntimesPatch,
    }).pipe(
      Effect.map(({ plan, secretChanges }) => {
        secretChangesByPlan.set(plan, secretChanges);
        return plan;
      }),
    );

  const previewSavedSessionImpacts: RuntimeProfileService["previewSavedSessionImpacts"] = (plan) =>
    Effect.gen(function* () {
      const ids = [
        ...plan.removedProfiles.map((profile) => profile.id),
        ...plan.loginFolderChangedProfiles.map((profile) => profile.id),
      ];
      if (ids.length === 0) return [];
      const counts = yield* profileStore.countSavedSessions(ids);
      const toImpact = (
        profile: RuntimeProfileSettings,
        reason: RuntimeProfileSavedSessionImpact["reason"],
      ): RuntimeProfileSavedSessionImpact => ({
        runtimeProfileId: profile.id,
        runtimeKind: profile.runtimeKind,
        profileName: profile.name,
        reason,
        savedSessionCount: counts[profile.id] ?? 0,
      });
      return [
        ...plan.removedProfiles.map((profile) => toImpact(profile, "remove")),
        ...plan.loginFolderChangedProfiles.map((profile) =>
          toImpact(profile, "login_folder_changed"),
        ),
      ];
    });

  const commitWithSecrets: RuntimeProfileService["commitWithSecrets"] = (plan, commitDb) =>
    Effect.gen(function* () {
      const secretChanges = secretChangesByPlan.get(plan);
      if (plan.secretChangedProfileIds.size === 0 && (!secretChanges || secretChanges.size === 0)) {
        return yield* commitDb(plan.dbPlan);
      }
      if (!secretChanges) {
        return yield* new HostOperationError({
          operation: "runtimeProfiles.commitWithSecrets",
          message:
            "Prepared runtime profile secret changes are unavailable for commit. Save settings again.",
        });
      }

      const snapshots = new Map<RuntimeProfileId, string | null>();
      for (const profileId of secretChanges.keys()) {
        snapshots.set(profileId, yield* secretStore.snapshot(profileId));
      }

      const restoreAll = () =>
        Effect.forEach(
          [...snapshots.entries()],
          ([profileId, previous]) =>
            secretStore
              .restore(profileId, previous)
              .pipe(Effect.catch((error) => Effect.logWarning(error.message))),
          { discard: true },
        );

      const applyExit = yield* Effect.exit(
        Effect.gen(function* () {
          for (const [profileId, action] of secretChanges.entries()) {
            if (action.kind === "delete") {
              yield* secretStore.delete(profileId);
            } else {
              const nextSecrets: Record<string, string> = {};
              if (action.keepNames.length > 0) {
                const liveSecrets = (yield* secretStore.read(profileId)) ?? {};
                for (const name of action.keepNames) {
                  if (!Object.hasOwn(liveSecrets, name)) {
                    return yield* new HostOperationError({
                      operation: "runtimeProfiles.commitWithSecrets",
                      message: `Runtime profile "${action.profileName}" cannot keep secret variable "${name}" because no saved value exists. Enter a new value.`,
                    });
                  }
                  nextSecrets[name] = liveSecrets[name]!;
                }
              }
              Object.assign(nextSecrets, action.setSecrets);
              yield* secretStore.save(profileId, nextSecrets);
            }
          }
          return yield* commitDb(plan.dbPlan);
        }),
      );

      if (Exit.isFailure(applyExit)) {
        yield* restoreAll();
        return yield* Effect.failCause(applyExit.cause);
      }

      return applyExit.value;
    });

  const resolveLaunchSettings: RuntimeProfileService["resolveLaunchSettings"] = (
    profile,
    { includeSecrets },
  ) =>
    resolveRuntimeProfileLaunchSettings({
      profile,
      includeSecrets,
      readEnv,
      secretStore,
    });

  return {
    listProfiles: (options) => profileStore.list(options),
    listActiveProfiles,
    listRemovedSummaries: () => profileStore.listRemovedSummaries(),
    getProfile: (profileId) => profileStore.getById(profileId),
    requireProfileForKind,
    planPatch,
    previewSavedSessionImpacts,
    commitWithSecrets,
    resolveLaunchSettings,
    resolveLaunchSettingsById: (profileId, options) =>
      Effect.gen(function* () {
        const profile = yield* profileStore.getById(profileId);
        if (!profile || profile.removed) {
          const runtimeKind =
            profile?.runtimeKind ??
            knownRuntimeKindValues.find((candidate) => candidate === profileId) ??
            null;
          return yield* runtimeProfileRemovedError({
            operation: "runtimeProfiles.resolveLaunchSettings",
            runtimeKind,
            runtimeProfileId: profileId,
            profileName: profile?.name,
          });
        }
        if (options.expectedKind !== undefined) {
          const kindMismatch = checkRuntimeProfileKindMatch(profile, options.expectedKind);
          if (kindMismatch) {
            return yield* kindMismatch;
          }
        }
        if (!profile.enabled) {
          return yield* runtimeProfileDisabledError({
            operation: "runtimeProfiles.resolveLaunchSettings",
            runtimeKind: profile.runtimeKind,
            runtimeProfileId: profile.id,
            profileName: profile.name,
          });
        }
        return yield* resolveLaunchSettings(profile, options);
      }),
  };
};
