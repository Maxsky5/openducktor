import {
  defaultRuntimeProfileId,
  knownRuntimeKindValues,
  type AgentRuntimesPatch,
  type RuntimeKind,
  type RuntimeProfileId,
  type RuntimeProfileSettings,
  type RuntimeProfilesPatch,
} from "@openducktor/contracts";
import { Effect, Exit } from "effect";
import type { ReadEnvironment } from "../../ports/user-environment-port";
import { checkRuntimeProfileKindMatch } from "../../domain/runtimes/runtime-profile-launch-fields";
import {
  HostValidationError,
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
} from "./runtime-profile-patch-planner";

/** An edit of the runtime profiles. A secret variable carries the value that the user entered. */
export type RuntimeProfileEdit = {
  readonly patch?: RuntimeProfilesPatch | undefined;
  readonly agentRuntimesPatch?: AgentRuntimesPatch | undefined;
};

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
  /** Plans an edit. The plan keeps no secret value, and the service keeps nothing of it. */
  planPatch(
    edit: RuntimeProfileEdit,
  ): Effect.Effect<PreparedRuntimeProfilePlan, RuntimeProfileServiceError>;
  /**
   * Plans an edit again and commits it with its secret changes. The new profiles take the IDs
   * `createdProfileIds`, which a plan of the same edit gave them. `check` can refuse the plan
   * before a secret changes. A failure of `commitDb` restores the secrets.
   */
  commitPatch<A, E>(input: {
    readonly edit: RuntimeProfileEdit;
    readonly createdProfileIds: readonly RuntimeProfileId[];
    readonly check: (plan: PreparedRuntimeProfilePlan) => HostValidationError | null;
    readonly commitDb: (dbPlan: RuntimeProfileDbWritePlan) => Effect.Effect<A, E>;
  }): Effect.Effect<A, E | RuntimeProfileServiceError | HostOperationErrorAggregate>;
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
  readEnv: ReadEnvironment;
  checkDirectory: DirectoryCheck;
  now?: () => number;
  createId?: (runtimeKind: RuntimeKind) => RuntimeProfileId;
}): RuntimeProfileService => {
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

  const plan = (
    { patch, agentRuntimesPatch }: RuntimeProfileEdit,
    planCreateId: (runtimeKind: RuntimeKind) => RuntimeProfileId,
  ) =>
    planRuntimeProfilePatch({
      profileStore,
      secretStore,
      checkDirectory,
      now,
      createId: planCreateId,
      patch,
      agentRuntimesPatch,
    });

  const commitPatch: RuntimeProfileService["commitPatch"] = ({
    edit,
    createdProfileIds,
    check,
    commitDb,
  }) =>
    Effect.gen(function* () {
      const ids = [...createdProfileIds];
      const planned = yield* plan(edit, () => ids.shift()!);
      const refused = check(planned.plan);
      if (refused) return yield* refused;
      const { plan: prepared, secretChanges } = planned;
      if (secretChanges.size === 0) {
        return yield* commitDb(prepared.dbPlan);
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
              yield* secretStore.save(profileId, { ...action.keptSecrets, ...action.setSecrets });
            }
          }
          return yield* commitDb(prepared.dbPlan);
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
    planPatch: (edit) => plan(edit, createId).pipe(Effect.map((planned) => planned.plan)),
    commitPatch,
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
