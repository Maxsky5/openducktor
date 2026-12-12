import type {
  RuntimeProfileId,
  RuntimeProfileSavedSessionImpact,
  RuntimeProfileSettings,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type {
  RemovedRuntimeProfileSummary,
  RuntimeProfileSessionsPort,
} from "../../ports/runtime-profile-store-port";
import type {
  PreparedRuntimeProfilePlan,
  RuntimeProfileServiceError,
} from "./runtime-profile-patch-planner";
import type { RuntimeProfileEdit, RuntimeProfileService } from "./runtime-profile-service";

export type { RuntimeProfileServiceError } from "./runtime-profile-patch-planner";

/** A planned change of the runtime profiles, without its write plan and its secrets. */
export type RuntimeProfilePlan = Omit<PreparedRuntimeProfilePlan, "dbPlan"> & {
  /** True when the plan creates, updates, or removes a profile. */
  readonly changed: boolean;
  /** The IDs of the new profiles, in the order of `patch.create`. */
  readonly createdProfileIds: readonly RuntimeProfileId[];
};

/**
 * The runtime profiles of a runner, as the settings of the server read and change them. The runner
 * keeps the profiles and their secrets. A plan has no secret value, and the runner keeps nothing of
 * it: the commit sends the edit again.
 */
export type RuntimeProfileSettingsPort = {
  listActiveProfiles(): Effect.Effect<RuntimeProfileSettings[], RuntimeProfileServiceError>;
  listRemovedSummaries(): Effect.Effect<RemovedRuntimeProfileSummary[], RuntimeProfileServiceError>;
  planPatch(
    edit: RuntimeProfileEdit,
  ): Effect.Effect<RuntimeProfilePlan, RuntimeProfileServiceError>;
};

/** The runtime profile settings of a runner, over its profile service. */
export const createRunnerRuntimeProfileSettings = (
  service: RuntimeProfileService,
): RuntimeProfileSettingsPort => ({
  listActiveProfiles: () => service.listActiveProfiles(),
  listRemovedSummaries: () => service.listRemovedSummaries(),
  planPatch: (edit) =>
    service.planPatch(edit).pipe(
      Effect.map(({ dbPlan, ...plan }) => ({
        ...plan,
        changed: dbPlan.create.length + dbPlan.update.length + dbPlan.remove.length > 0,
        createdProfileIds: dbPlan.create.map((profile) => profile.id),
      })),
    ),
});

/** The saved sessions of the server that a plan affects: a removed profile or a new login folder. */
export const previewSavedSessionImpacts = (
  sessions: Pick<RuntimeProfileSessionsPort, "countSavedSessions">,
  plan: Pick<RuntimeProfilePlan, "removedProfiles" | "loginFolderChangedProfiles">,
): Effect.Effect<RuntimeProfileSavedSessionImpact[], RuntimeProfileServiceError> =>
  Effect.gen(function* () {
    const ids = [
      ...plan.removedProfiles.map((profile) => profile.id),
      ...plan.loginFolderChangedProfiles.map((profile) => profile.id),
    ];
    if (ids.length === 0) return [];
    const counts = yield* sessions.countSavedSessions(ids);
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
