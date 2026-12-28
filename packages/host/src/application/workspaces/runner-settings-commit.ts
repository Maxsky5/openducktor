import {
  jsonValuesEqual,
  type RuntimeProfileId,
  type RuntimeProfileSettings,
} from "@openducktor/contracts";
import type { Effect } from "effect";
import { HostValidationError, type HostOperationErrorAggregate } from "../../effect/host-errors";
import type {
  RunnerSettingsPort,
  ServerRunnerSettingsReadPort,
} from "../../ports/runner-settings-port";
import type { RuntimeProfileDbWritePlan } from "../../ports/runtime-profile-store-port";
import type { RunnerRuntimeValues, SettingsConfigError } from "../../ports/settings-config-port";
import type { ReviewedCheckout } from "../../ports/workspace-checkouts-port";
import type {
  RuntimeProfileEdit,
  RuntimeProfileService,
} from "../runtimes/runtime-profile-service";

/** The runner part of a reviewed settings save. */
export type ReviewedRunnerSettingsCommit = {
  /** The profile edit of the save, with the plan of its review. */
  readonly profileEdit?:
    | (RuntimeProfileEdit & {
        readonly createdProfileIds: readonly RuntimeProfileId[];
        /** The profiles of the runner that the plan of the review started from. */
        readonly reviewedProfiles: readonly RuntimeProfileSettings[];
      })
    | undefined;
  /** The machine settings of each runtime kind that the save changes. */
  readonly defaults: Readonly<Record<string, RunnerRuntimeValues>>;
  readonly checkouts: readonly ReviewedCheckout[];
};

/** The settings of the runner for the server: the read of its values and the commit of a save. */
export type ServerRunnerSettingsPort = ServerRunnerSettingsReadPort & {
  /**
   * Saves the runner part of a reviewed settings save in one runner operation: the profiles with
   * their secrets, the machine settings of the changed runtime kinds, and the checkouts. It
   * refuses the save when the runtime profiles changed after the review. `moved` tells whether a
   * checkout got another folder.
   */
  commitReviewed(
    input: ReviewedRunnerSettingsCommit,
  ): Effect.Effect<{ readonly moved: boolean }, SettingsConfigError | HostOperationErrorAggregate>;
};

/** True when both lists hold the same profiles, in any order. */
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

/** The commit of the runner part of a settings save, over the profile service and runner store. */
export const createRunnerSettingsCommit = (
  service: Pick<RuntimeProfileService, "commitPatch">,
  runnerSettings: Pick<RunnerSettingsPort, "commitSettings">,
): Pick<ServerRunnerSettingsPort, "commitReviewed"> => ({
  commitReviewed: ({ profileEdit, defaults, checkouts }) => {
    const commitDb = (plan?: RuntimeProfileDbWritePlan) =>
      runnerSettings.commitSettings({ plan, defaults, checkouts });
    if (!profileEdit) return commitDb();
    const { createdProfileIds, reviewedProfiles, ...edit } = profileEdit;
    return service.commitPatch({
      edit,
      createdProfileIds,
      check: (plan) =>
        runtimeProfileSetsEqual(plan.currentProfiles, reviewedProfiles)
          ? null
          : new HostValidationError({
              field: "runtimeProfiles",
              message: "Runtime profiles changed during review. Preview and save settings again.",
            }),
      commitDb,
    });
  },
});
