import {
  type RuntimeKind,
  type RuntimeLifecycleImpact,
  type RuntimeProfileId,
  type RuntimeSettingsApplication,
} from "@openducktor/contracts";
import {
  formatRuntimeProfileLabel,
  type RuntimeProfileDescriptorLike,
} from "@openducktor/frontend-core/lib/runtime-profile-labels";
import type { RuntimeImpactPathChange } from "@/components/features/runtimes/runtime-impact-dialog";
import type { SettingsSaveOutcome } from "@/types/state-slices";

const formatAffectedRuntimeLabel = (
  kind: RuntimeKind,
  runtimeProfileId: RuntimeProfileId | undefined,
  profiles?: readonly RuntimeProfileDescriptorLike[],
): string =>
  formatRuntimeProfileLabel({
    runtimeKind: kind,
    runtimeProfileId,
    profiles,
  }).label;

export const runtimeImpactPathChanges = (
  impact: RuntimeLifecycleImpact,
  profiles?: readonly RuntimeProfileDescriptorLike[],
): RuntimeImpactPathChange[] =>
  impact.kinds
    .filter((kind) => kind.effect === "replace")
    .map((kind) => {
      const change: RuntimeImpactPathChange = {
        kind: kind.kind,
        label: formatAffectedRuntimeLabel(kind.kind, kind.runtimeProfileId, profiles),
        oldExecutablePath: kind.oldExecutablePath,
        newExecutablePath: kind.newExecutablePath,
      };
      if (kind.runtimeProfileId) {
        change.runtimeProfileId = kind.runtimeProfileId;
      }
      return change;
    });

/**
 * Accepts only a written save. A save that would stop live sessions needs the review in
 * Settings, so this path fails with that next action.
 */
export const requireSavedSettings = (
  result: SettingsSaveOutcome,
): Extract<SettingsSaveOutcome, { type: "saved" }> => {
  if (result.type === "saved") return result;
  if (result.type === "partial")
    throw new Error(
      `Shared settings saved, but preferences did not save. ${result.preferences.message} Retry the preference changes.`,
    );
  throw new Error(
    "This change stops live agent sessions. Open Settings to review the sessions, then save again.",
  );
};

/** Reports what a written save could not finish, apart from the save itself. */
export const reportSettingsSaveFollowUps = (
  result: Extract<SettingsSaveOutcome, { type: "saved" | "partial" }>,
  warn: (title: string, description: string) => void,
  profiles?: readonly RuntimeProfileDescriptorLike[],
): void => {
  if (result.type === "partial")
    warn("Shared settings saved, but preferences did not save", result.preferences.message);
  const failures = describeRuntimeApplicationFailures(result.runtimeApplications, profiles);
  if (failures) warn("Settings saved, but a runtime change failed", failures);
  if (result.usageRefreshError) {
    warn(
      "Settings saved, but Usage sources could not refresh",
      `${result.usageRefreshError} Save settings again or restart OpenDucktor to refresh Usage.`,
    );
  }
  if (result.refreshError) {
    warn(
      "Settings saved, but the app could not reload them",
      `${result.refreshError} Reopen Settings to see the saved values.`,
    );
  }
};

/** Describes runtime changes that failed after the settings were saved. */
const describeRuntimeApplicationFailures = (
  applications: ReadonlyArray<RuntimeSettingsApplication>,
  profiles?: readonly RuntimeProfileDescriptorLike[],
): string | null => {
  const failures = applications
    .filter((application) => application.outcome === "failed")
    .map(
      (application) =>
        `${formatAffectedRuntimeLabel(application.kind, application.runtimeProfileId, profiles)}: ${
          application.message ?? "The runtime change failed."
        }`,
    );
  if (failures.length === 0) return null;
  return `${failures.join(" ")} Check Diagnostics to restart the runtime or retry the change.`;
};
