import {
  resolveRuntimeProfileId,
  type SettingsRepoConfig,
  type RuntimeDescriptor,
  type RuntimeKind,
  type RuntimeProfileId,
  type RuntimeProfileSettings,
  type SettingsSnapshot,
} from "@openducktor/contracts";
import { use, useMemo } from "react";
import {
  getAvailableRuntimeDefinitions,
  runtimeLabelFor,
} from "@openducktor/frontend-core/lib/agent-runtime";
import { HostRuntimeStatusContext } from "@openducktor/frontend-core/sessions/session-contexts";
import type { HostRuntimeProfileEntryMap } from "@openducktor/frontend-core/types/diagnostics";
import { runtimeExecutableResultForPath } from "@/state/operations/runtime-executables/runtime-executable-validation";
import type { RuntimeExecutableValidationResult } from "@openducktor/frontend-core/queries/use-runtime-executable-validation";

export type RuntimeAvailabilityValidationState = {
  warningsByWorkspaceId: Record<string, string[]>;
  runtimeExecutableErrors: string[];
  totalErrorCount: number;
};

const EMPTY_RUNTIME_AVAILABILITY_VALIDATION_STATE: RuntimeAvailabilityValidationState = {
  warningsByWorkspaceId: {},
  runtimeExecutableErrors: [],
  totalErrorCount: 0,
};

export const buildRuntimeAvailabilityValidationState = ({
  runtimeDefinitions,
  snapshotDraft,
  runtimeExecutableResults,
  checkingRuntimeKinds = [],
  hostProfilesById,
}: {
  runtimeDefinitions: RuntimeDescriptor[];
  snapshotDraft: SettingsSnapshot;
  runtimeExecutableResults?: RuntimeExecutableValidationResult[];
  checkingRuntimeKinds?: readonly RuntimeKind[];
  hostProfilesById?: HostRuntimeProfileEntryMap | undefined;
}): RuntimeAvailabilityValidationState => {
  if (runtimeDefinitions.length === 0) {
    return EMPTY_RUNTIME_AVAILABILITY_VALIDATION_STATE;
  }

  const availableRuntimeDefinitions = getAvailableRuntimeDefinitions({
    runtimeDefinitions,
    agentRuntimes: snapshotDraft.agentRuntimes,
    runtimeProfiles: snapshotDraft.runtimeProfiles,
  });
  const profiles = snapshotDraft.runtimeProfiles;
  const warningsByWorkspaceId: Record<string, string[]> = {};
  for (const [workspaceId, repoConfig] of Object.entries(snapshotDraft.workspaces)) {
    const warnings = getRepoWarnings({
      allRuntimeDefinitions: runtimeDefinitions,
      availableRuntimeDefinitions,
      profiles,
      hostProfilesById,
      repoConfig,
    });
    if (warnings.length === 0) {
      continue;
    }
    warningsByWorkspaceId[workspaceId] = warnings;
  }

  const checkingKinds = new Set(checkingRuntimeKinds);
  const executableEntries =
    profiles && profiles.length > 0
      ? profiles.map((profile) => ({
          runtimeKind: profile.runtimeKind,
          executablePath: profile.executablePath,
          enabled: profile.enabled,
          label: profile.name,
        }))
      : runtimeDefinitions.map((definition) => ({
          runtimeKind: definition.kind,
          executablePath: snapshotDraft.agentRuntimes[definition.kind].executablePath,
          enabled: snapshotDraft.agentRuntimes[definition.kind].enabled,
          label: definition.label,
        }));
  const runtimeExecutableErrors = runtimeExecutableResults
    ? executableEntries.flatMap((entry) => {
        if (!entry.enabled) return [];
        const result = runtimeExecutableResultForPath(
          entry.runtimeKind,
          entry.executablePath,
          runtimeExecutableResults,
        );
        if (!result && checkingKinds.has(entry.runtimeKind)) return [];
        if (result?.ok) return [];
        return [result?.error ?? `${entry.label} needs a valid executable path.`];
      })
    : [];
  return {
    warningsByWorkspaceId,
    runtimeExecutableErrors,
    totalErrorCount: runtimeExecutableErrors.length,
  };
};

export const useSettingsModalRuntimeValidation = ({
  runtimeDefinitions,
  snapshotDraft,
  runtimeExecutableResults,
  checkingRuntimeKinds,
}: {
  runtimeDefinitions: RuntimeDescriptor[];
  snapshotDraft: SettingsSnapshot | null;
  runtimeExecutableResults?: RuntimeExecutableValidationResult[];
  checkingRuntimeKinds?: readonly RuntimeKind[];
}): RuntimeAvailabilityValidationState => {
  const hostProfilesById = use(HostRuntimeStatusContext)?.profilesById;
  return useMemo(() => {
    if (!snapshotDraft) {
      return EMPTY_RUNTIME_AVAILABILITY_VALIDATION_STATE;
    }
    const input: Parameters<typeof buildRuntimeAvailabilityValidationState>[0] = {
      runtimeDefinitions,
      snapshotDraft,
      hostProfilesById,
    };
    if (runtimeExecutableResults) input.runtimeExecutableResults = runtimeExecutableResults;
    if (checkingRuntimeKinds) {
      input.checkingRuntimeKinds = checkingRuntimeKinds;
    }
    return buildRuntimeAvailabilityValidationState(input);
  }, [
    checkingRuntimeKinds,
    hostProfilesById,
    runtimeDefinitions,
    runtimeExecutableResults,
    snapshotDraft,
  ]);
};

const getRepoWarnings = ({
  allRuntimeDefinitions,
  availableRuntimeDefinitions,
  profiles,
  hostProfilesById,
  repoConfig,
}: {
  allRuntimeDefinitions: RuntimeDescriptor[];
  availableRuntimeDefinitions: RuntimeDescriptor[];
  profiles: readonly RuntimeProfileSettings[] | undefined;
  hostProfilesById?: HostRuntimeProfileEntryMap | undefined;
  repoConfig: SettingsRepoConfig;
}): string[] => {
  const warnings: string[] = [];
  const availableKinds = new Set(availableRuntimeDefinitions.map(({ kind }) => kind));
  const profilesById =
    profiles && profiles.length > 0
      ? new Map(profiles.map((profile) => [profile.id, profile]))
      : null;
  const warnIfUnavailable = (
    label: string,
    runtimeKind: RuntimeKind | undefined,
    runtimeProfileId: RuntimeProfileId | undefined,
  ) => {
    if (!runtimeKind) return;
    if (profilesById) {
      const resolvedId = resolveRuntimeProfileId(runtimeKind, runtimeProfileId);
      const profile = profilesById.get(resolvedId);
      if (!profile) {
        const removedName = hostProfilesById?.[resolvedId]?.name ?? resolvedId;
        warnings.push(`${label} runtime profile "${removedName}" was removed.`);
        return;
      }
      if (!profile.enabled) {
        const runtimeLabel =
          profile.id === runtimeKind
            ? runtimeLabelFor({ runtimeDefinitions: allRuntimeDefinitions, runtimeKind })
            : profile.name;
        warnings.push(`${label} runtime "${runtimeLabel}" is disabled.`);
      }
      return;
    }
    if (availableKinds.has(runtimeKind)) return;
    warnings.push(
      `${label} runtime "${runtimeLabelFor({ runtimeDefinitions: allRuntimeDefinitions, runtimeKind })}" is disabled.`,
    );
  };
  warnIfUnavailable(
    "Default Model",
    repoConfig.defaultModel?.runtimeKind,
    repoConfig.defaultModel?.runtimeProfileId,
  );
  warnIfUnavailable(
    "Naming model",
    repoConfig.namingModel?.runtimeKind,
    repoConfig.namingModel?.runtimeProfileId,
  );
  for (const role of Object.keys(repoConfig.agentDefaults)) {
    warnIfUnavailable(
      `${role} agent`,
      repoConfig.agentDefaults[role]?.runtimeKind,
      repoConfig.agentDefaults[role]?.runtimeProfileId,
    );
  }
  return warnings;
};
