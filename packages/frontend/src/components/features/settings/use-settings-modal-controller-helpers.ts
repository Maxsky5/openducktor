import type {
  AgentRuntimes,
  RuntimeDescriptor,
  RuntimeProfileId,
  RuntimeProfileSettings,
  SettingsSnapshot,
} from "@openducktor/contracts";
import { useCallback, useMemo, useState } from "react";
import type { RuntimeExecutableValidationState } from "@openducktor/frontend-core/queries/use-runtime-executable-validation";
import { invalidEnabledRuntime } from "@/state/operations/runtime-executables/runtime-executable-validation";
import { buildNewCodexDangerousSelectionKey } from "./settings-codex-risk-policy";
import { validateGitProviderDrafts } from "./settings-modal-save-policy";
import type { RuntimeProfileConfirmEntry } from "./settings-runtime-profile-confirm-dialog";
import {
  type ActiveRuntimeProfileEnvironmentRow,
  ensureRuntimeProfiles,
  collectPendingSecrets,
  type RuntimeProfileSecretValues,
  type SecretDraft,
  type RuntimeProfileValidationResult,
  validateRuntimeProfilesDraft,
} from "./settings-runtime-profiles-model";

export type RuntimeProfilesControllerSlice = {
  readonly runnerId?: string | null;
  readonly draft: RuntimeProfileSettings[];
  readonly baseline: readonly RuntimeProfileSettings[] | undefined;
  readonly supportsRuntimeProfiles: boolean;
  readonly secretValues: RuntimeProfileSecretValues;
  readonly validation: RuntimeProfileValidationResult;
  readonly confirmEntries: readonly RuntimeProfileConfirmEntry[] | null;
  readonly confirm: () => void;
  readonly cancelConfirm: () => void;
  readonly updateProfiles: (
    updater: (current: RuntimeProfileSettings[]) => RuntimeProfileSettings[],
  ) => void;
  readonly setSecretValues: (
    profileId: RuntimeProfileId,
    values: readonly (SecretDraft | undefined)[],
  ) => void;
  readonly setActiveIncompleteEnvironmentRow: (
    row: ActiveRuntimeProfileEnvironmentRow | null,
  ) => void;
};
import type { SettingsWorkspaceSelectionPolicy } from "./settings-workspace-selection";
import { useSettingsModalRuntimeValidation } from "./use-settings-modal-runtime-validation";
import { useDangerAcknowledgement } from "./use-danger-acknowledgement";

export const useRuntimeProfileSecretsState = ({
  open,
  snapshotDraft,
  draftBaseline,
}: {
  open: boolean;
  snapshotDraft: SettingsSnapshot | null;
  draftBaseline: SettingsSnapshot | null;
}) => {
  const [secretValues, setValues] = useState<RuntimeProfileSecretValues>(() => new Map());
  const [activeIncompleteEnvironmentRow, setActiveIncompleteEnvironmentRow] =
    useState<ActiveRuntimeProfileEnvironmentRow | null>(null);
  const [previousOpenForSecrets, setPreviousOpenForSecrets] = useState(open);
  if (previousOpenForSecrets !== open) {
    setPreviousOpenForSecrets(open);
    if (!open) {
      setValues(new Map());
      setActiveIncompleteEnvironmentRow(null);
    }
  }

  const clearPendingSecrets = useCallback((): void => {
    setValues(new Map());
  }, []);

  const setSecretValues = useCallback<RuntimeProfilesControllerSlice["setSecretValues"]>(
    (profileId, values) => {
      setValues((current) => {
        const next = new Map(current);
        if (values.some((draft) => draft?.value)) next.set(profileId, values);
        else next.delete(profileId);
        return next;
      });
    },
    [],
  );

  const runtimeProfilesDraft = useMemo<RuntimeProfileSettings[]>(
    () => (snapshotDraft ? ensureRuntimeProfiles(snapshotDraft) : []),
    [snapshotDraft],
  );
  const baselineRuntimeProfiles = useMemo<RuntimeProfileSettings[] | undefined>(
    () => (draftBaseline ? ensureRuntimeProfiles(draftBaseline) : undefined),
    [draftBaseline],
  );
  const runtimeProfileValidation = useMemo(
    () => validateRuntimeProfilesDraft(runtimeProfilesDraft, baselineRuntimeProfiles, secretValues),
    [baselineRuntimeProfiles, secretValues, runtimeProfilesDraft],
  );
  const visibleRuntimeProfileValidation = useMemo(
    () =>
      activeIncompleteEnvironmentRow
        ? validateRuntimeProfilesDraft(
            runtimeProfilesDraft,
            baselineRuntimeProfiles,
            secretValues,
            { deferIncompleteRow: activeIncompleteEnvironmentRow },
          )
        : runtimeProfileValidation,
    [
      activeIncompleteEnvironmentRow,
      baselineRuntimeProfiles,
      secretValues,
      runtimeProfilesDraft,
      runtimeProfileValidation,
    ],
  );
  const pendingRuntimeProfileSecrets = useMemo(
    () => collectPendingSecrets(runtimeProfilesDraft, secretValues, runtimeProfileValidation),
    [runtimeProfilesDraft, secretValues, runtimeProfileValidation],
  );

  return {
    pendingRuntimeProfileSecrets,
    secretValues,
    setSecretValues,
    clearPendingSecrets,
    setActiveIncompleteEnvironmentRow,
    runtimeProfilesDraft,
    baselineRuntimeProfiles,
    runtimeProfileValidation,
    visibleRuntimeProfileValidation,
    hasPendingSecrets: Object.keys(pendingRuntimeProfileSecrets).length > 0,
  };
};

export const useGitProviderValidation = ({
  loadedSnapshot,
  snapshotDraft,
  selectedWorkspaceId,
}: {
  loadedSnapshot: SettingsSnapshot | null;
  snapshotDraft: SettingsSnapshot | null;
  selectedWorkspaceId: string | null;
}) => {
  const [reported, setReported] = useState<{
    snapshot: SettingsSnapshot | null;
    workspaceId: string | null;
    errorCount: number;
  }>({ snapshot: null, workspaceId: null, errorCount: 0 });
  const setGitProviderValidationErrorCount = useCallback(
    (errorCount: number): void => {
      setReported({ snapshot: loadedSnapshot, workspaceId: selectedWorkspaceId, errorCount });
    },
    [loadedSnapshot, selectedWorkspaceId],
  );
  const reportedErrorCount =
    reported.snapshot === loadedSnapshot && reported.workspaceId === selectedWorkspaceId
      ? reported.errorCount
      : 0;
  const validation = validateGitProviderDrafts(
    snapshotDraft,
    selectedWorkspaceId,
    reportedErrorCount,
  );
  return {
    gitProviderValidationErrorCount: validation.errorCount,
    gitProviderInvalidWorkspaceIds: validation.invalidWorkspaceIds,
    setGitProviderValidationErrorCount,
  };
};

export const useCodexDangerState = ({
  open,
  baseline,
  draft,
}: {
  open: boolean;
  baseline: AgentRuntimes["codex"] | null;
  draft: AgentRuntimes["codex"] | null;
}) => {
  const danger = useDangerAcknowledgement(
    open && draft ? buildNewCodexDangerousSelectionKey({ baseline, draft }) : "",
  );
  return {
    hasUnacknowledgedCodexDangerousSettings: danger.required && !danger.acknowledged,
    requiresCodexDangerAcknowledgement: danger.required,
    isCodexDangerAcknowledged: danger.acknowledged,
    setCodexDangerAcknowledged: danger.setAcknowledged,
  };
};

export const useWorkspacePolicy = (
  activeWorkspaceId: string | null,
  policy: SettingsWorkspaceSelectionPolicy | undefined,
): SettingsWorkspaceSelectionPolicy => {
  const kind = policy?.kind ?? "preferred";
  const workspaceId = policy === undefined ? activeWorkspaceId : policy.workspaceId;
  return useMemo(() => ({ kind, workspaceId }), [kind, workspaceId]);
};

export const useRuntimeState = ({
  runtimeDefinitions,
  snapshotDraft,
  runtimeExecutableValidation,
  selectedWorkspaceId,
}: {
  runtimeDefinitions: RuntimeDescriptor[];
  snapshotDraft: SettingsSnapshot | null;
  runtimeExecutableValidation: RuntimeExecutableValidationState;
  selectedWorkspaceId: string | null;
}) => {
  const { results, checkingRuntimeKinds } = runtimeExecutableValidation;
  const validation = useSettingsModalRuntimeValidation({
    runtimeDefinitions,
    snapshotDraft,
    // Without a result yet, no runtime counts as invalid.
    runtimeExecutableResults: results.length > 0 ? results : undefined,
    checkingRuntimeKinds,
  });
  const invalidRuntimeKind = snapshotDraft
    ? (invalidEnabledRuntime(snapshotDraft.agentRuntimes, results)?.kind ?? null)
    : null;
  const selectedRepoModelWarnings = selectedWorkspaceId
    ? (validation.warningsByWorkspaceId[selectedWorkspaceId] ?? [])
    : [];

  return {
    runtimeAvailabilityValidationState: validation,
    invalidRuntimeKind,
    selectedRepoModelWarnings,
  };
};
