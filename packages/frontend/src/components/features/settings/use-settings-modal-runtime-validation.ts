import type { RuntimeDescriptor, RuntimeKind, SettingsSnapshot } from "@openducktor/contracts";
import { useMemo } from "react";
import { runtimeExecutableResultForPath } from "@/state/operations/runtime-executables/runtime-executable-validation";
import type { RuntimeExecutableValidationResult } from "@openducktor/frontend-core/queries/use-runtime-executable-validation";

export type RuntimeAvailabilityValidationState = {
  runtimeExecutableErrors: string[];
  totalErrorCount: number;
};

const EMPTY_RUNTIME_AVAILABILITY_VALIDATION_STATE: RuntimeAvailabilityValidationState = {
  runtimeExecutableErrors: [],
  totalErrorCount: 0,
};

export const buildRuntimeAvailabilityValidationState = ({
  runtimeDefinitions,
  snapshotDraft,
  runtimeExecutableResults,
  checkingRuntimeKinds = [],
}: {
  runtimeDefinitions: RuntimeDescriptor[];
  snapshotDraft: SettingsSnapshot;
  runtimeExecutableResults?: RuntimeExecutableValidationResult[] | undefined;
  checkingRuntimeKinds?: readonly RuntimeKind[];
}): RuntimeAvailabilityValidationState => {
  if (runtimeDefinitions.length === 0) {
    return EMPTY_RUNTIME_AVAILABILITY_VALIDATION_STATE;
  }

  const profiles = snapshotDraft.runtimeProfiles;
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
  runtimeExecutableResults: RuntimeExecutableValidationResult[] | undefined;
  checkingRuntimeKinds: readonly RuntimeKind[];
}): RuntimeAvailabilityValidationState => {
  return useMemo(() => {
    if (!snapshotDraft) {
      return EMPTY_RUNTIME_AVAILABILITY_VALIDATION_STATE;
    }
    return buildRuntimeAvailabilityValidationState({
      runtimeDefinitions,
      snapshotDraft,
      runtimeExecutableResults,
      checkingRuntimeKinds,
    });
  }, [checkingRuntimeKinds, runtimeDefinitions, runtimeExecutableResults, snapshotDraft]);
};
