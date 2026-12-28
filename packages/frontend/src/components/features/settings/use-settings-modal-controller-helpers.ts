import type {
  AgentRuntimes,
  RuntimeDescriptor,
  RuntimeKind,
  RuntimeProfileId,
  RuntimeProfileSettings,
  SettingsSnapshot,
} from "@openducktor/contracts";
import { useCallback, useMemo, useState } from "react";
import type {
  RuntimeExecutableValidationResult,
  RuntimeExecutableValidationState,
} from "@openducktor/frontend-core/queries/use-runtime-executable-validation";
import { invalidEnabledRuntime } from "@/state/operations/runtime-executables/runtime-executable-validation";
import { buildNewCodexDangerousSelectionKey } from "./settings-codex-risk-policy";
import { validateGitProviderDrafts } from "./settings-modal-save-policy";
import type { RuntimeProfileConfirmEntry } from "./settings-runtime-profile-confirm-dialog";
import {
  type ActiveRuntimeProfileEnvironmentRow,
  ensureRuntimeProfiles,
  hasPendingSecretEdits,
  type PendingRuntimeProfileSecrets,
  type RuntimeProfileValidationResult,
  validateRuntimeProfilesDraft,
} from "./settings-runtime-profiles-model";

export type RuntimeProfilesControllerSlice = {
  readonly runnerId?: string | null;
  readonly draft: RuntimeProfileSettings[];
  readonly baseline: readonly RuntimeProfileSettings[] | undefined;
  readonly supportsRuntimeProfiles: boolean;
  readonly pendingSecrets: PendingRuntimeProfileSecrets;
  readonly validation: RuntimeProfileValidationResult;
  readonly confirmEntries: readonly RuntimeProfileConfirmEntry[] | null;
  readonly confirm: () => void;
  readonly cancelConfirm: () => void;
  readonly updateProfiles: (
    updater: (current: RuntimeProfileSettings[]) => RuntimeProfileSettings[],
  ) => void;
  readonly setSecretValue: (
    profileId: RuntimeProfileId,
    variableName: string,
    value: string,
  ) => void;
  readonly clearSecretDraft: (profileId: RuntimeProfileId, variableName: string) => void;
  readonly setActiveIncompleteEnvironmentRow: (
    row: ActiveRuntimeProfileEnvironmentRow | null,
  ) => void;
};
import type { SettingsWorkspaceSelectionPolicy } from "./settings-workspace-selection";
import { useSettingsModalRuntimeValidation } from "./use-settings-modal-runtime-validation";

const removeSecretDraftEntry = (
  current: PendingRuntimeProfileSecrets,
  profileId: RuntimeProfileId,
  variableName: string,
): PendingRuntimeProfileSecrets => {
  const existing = current[profileId];
  if (!existing || !Object.hasOwn(existing, variableName)) return current;
  const nextProfileSecrets = { ...existing };
  delete nextProfileSecrets[variableName];
  const next = { ...current };
  if (Object.keys(nextProfileSecrets).length === 0) {
    delete next[profileId];
  } else {
    next[profileId] = nextProfileSecrets;
  }
  return next;
};

export const useRuntimeProfileSecretsState = ({
  open,
  snapshotDraft,
  draftBaseline,
}: {
  open: boolean;
  snapshotDraft: SettingsSnapshot | null;
  draftBaseline: SettingsSnapshot | null;
}) => {
  const [pendingRuntimeProfileSecrets, setPendingRuntimeProfileSecrets] =
    useState<PendingRuntimeProfileSecrets>({});
  const [activeIncompleteEnvironmentRow, setActiveIncompleteEnvironmentRow] =
    useState<ActiveRuntimeProfileEnvironmentRow | null>(null);
  const [previousOpenForSecrets, setPreviousOpenForSecrets] = useState(open);
  if (previousOpenForSecrets !== open) {
    setPreviousOpenForSecrets(open);
    if (!open) {
      if (hasPendingSecretEdits(pendingRuntimeProfileSecrets)) {
        setPendingRuntimeProfileSecrets({});
      }
      if (activeIncompleteEnvironmentRow !== null) {
        setActiveIncompleteEnvironmentRow(null);
      }
    }
  }

  const clearPendingSecrets = useCallback((): void => {
    setPendingRuntimeProfileSecrets({});
  }, []);

  const setRuntimeProfileSecretValue = useCallback(
    (profileId: RuntimeProfileId, variableName: string, value: string): void => {
      setPendingRuntimeProfileSecrets((current) => ({
        ...current,
        [profileId]: {
          ...current[profileId],
          [variableName]: value,
        },
      }));
    },
    [],
  );

  const clearRuntimeProfileSecretDraft = useCallback(
    (profileId: RuntimeProfileId, variableName: string): void => {
      setPendingRuntimeProfileSecrets((current) =>
        removeSecretDraftEntry(current, profileId, variableName),
      );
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
    () =>
      validateRuntimeProfilesDraft(
        runtimeProfilesDraft,
        baselineRuntimeProfiles,
        pendingRuntimeProfileSecrets,
      ),
    [baselineRuntimeProfiles, pendingRuntimeProfileSecrets, runtimeProfilesDraft],
  );
  const visibleRuntimeProfileValidation = useMemo(
    () =>
      activeIncompleteEnvironmentRow
        ? validateRuntimeProfilesDraft(
            runtimeProfilesDraft,
            baselineRuntimeProfiles,
            pendingRuntimeProfileSecrets,
            { deferIncompleteRow: activeIncompleteEnvironmentRow },
          )
        : runtimeProfileValidation,
    [
      activeIncompleteEnvironmentRow,
      baselineRuntimeProfiles,
      pendingRuntimeProfileSecrets,
      runtimeProfilesDraft,
      runtimeProfileValidation,
    ],
  );
  const hasPendingSecrets = useMemo(
    () => hasPendingSecretEdits(pendingRuntimeProfileSecrets),
    [pendingRuntimeProfileSecrets],
  );

  return {
    pendingRuntimeProfileSecrets,
    clearPendingSecrets,
    setRuntimeProfileSecretValue,
    clearRuntimeProfileSecretDraft,
    setActiveIncompleteEnvironmentRow,
    runtimeProfilesDraft,
    baselineRuntimeProfiles,
    runtimeProfileValidation,
    visibleRuntimeProfileValidation,
    hasPendingSecrets,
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

type CodexDangerState = {
  hasUnacknowledgedCodexDangerousSettings: boolean;
  requiresCodexDangerAcknowledgement: boolean;
  isCodexDangerAcknowledged: boolean;
  setCodexDangerAcknowledged: (acknowledged: boolean) => void;
};

export const useCodexDangerState = ({
  open,
  baseline,
  draft,
}: {
  open: boolean;
  baseline: AgentRuntimes["codex"] | null;
  draft: AgentRuntimes["codex"] | null;
}): CodexDangerState => {
  const key = useMemo(
    () => (open && draft ? buildNewCodexDangerousSelectionKey({ baseline, draft }) : ""),
    [baseline, draft, open],
  );
  const [acknowledgedKey, setAcknowledgedKey] = useState("");
  if (acknowledgedKey && acknowledgedKey !== key) {
    setAcknowledgedKey("");
  }

  const requiresCodexDangerAcknowledgement = key !== "";
  const isCodexDangerAcknowledged = requiresCodexDangerAcknowledgement && acknowledgedKey === key;
  const setCodexDangerAcknowledged = useCallback(
    (acknowledged: boolean): void => setAcknowledgedKey(acknowledged ? key : ""),
    [key],
  );

  return {
    hasUnacknowledgedCodexDangerousSettings:
      requiresCodexDangerAcknowledgement && !isCodexDangerAcknowledged,
    requiresCodexDangerAcknowledgement,
    isCodexDangerAcknowledged,
    setCodexDangerAcknowledged,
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

type RuntimeValidationHookInput = {
  runtimeDefinitions: RuntimeDescriptor[];
  snapshotDraft: SettingsSnapshot | null;
  runtimeExecutableResults?: RuntimeExecutableValidationResult[];
  checkingRuntimeKinds?: readonly RuntimeKind[];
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
  const input: RuntimeValidationHookInput = {
    runtimeDefinitions,
    snapshotDraft,
    checkingRuntimeKinds: runtimeExecutableValidation.checkingRuntimeKinds,
  };
  if (runtimeExecutableValidation.results.length > 0) {
    input.runtimeExecutableResults = runtimeExecutableValidation.results;
  }

  const validation = useSettingsModalRuntimeValidation(input);
  const invalidRuntimeKind = snapshotDraft
    ? (invalidEnabledRuntime(snapshotDraft.agentRuntimes, runtimeExecutableValidation.results)
        ?.kind ?? null)
    : null;
  const selectedRepoModelWarnings = selectedWorkspaceId
    ? (validation.warningsByWorkspaceId[selectedWorkspaceId] ?? [])
    : [];

  return {
    runtimeAvailabilityValidationState: validation,
    hasRuntimeAvailabilityErrors: validation.totalErrorCount > 0,
    invalidRuntimeKind,
    selectedRepoModelWarnings,
  };
};
