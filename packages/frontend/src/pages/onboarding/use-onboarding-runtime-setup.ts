import { requireSelectedRunner } from "@openducktor/frontend-core/queries/runners";
import {
  type AgentRuntimes,
  RUNTIME_DESCRIPTORS_BY_KIND,
  knownRuntimeKindValues,
  type RuntimeKind,
} from "@openducktor/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  reportSettingsSaveFollowUps,
  requireSavedSettings,
} from "@/components/features/settings/settings-save/runtime-settings-application";
import { prepareSettingsSnapshotForSave } from "@/components/features/settings/settings-save/settings-snapshot";
import { toast } from "sonner";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useWorkspaceState } from "@/state/app-state-provider";
import { replaceRuntimeExecutablePaths } from "@/state/operations/runtime-executables/runtime-executable-draft";
import { invalidEnabledRuntime } from "@/state/operations/runtime-executables/runtime-executable-validation";
import {
  runtimeDefinitionsQueryOptions,
  runtimeDiscoveryQueryOptions,
  writeRuntimeExecutableValidationCache,
} from "@openducktor/frontend-core/queries/runtime";
import { useRuntimeExecutableValidation } from "@openducktor/frontend-core/queries/use-runtime-executable-validation";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import type { RuntimeStageActivity } from "./onboarding-stages";

const runtimeStageActivity = ({
  isLoading,
  isValidating,
  isRediscovering,
}: {
  isLoading: boolean;
  isValidating: boolean;
  isRediscovering: boolean;
}): RuntimeStageActivity => {
  if (isRediscovering) return "rediscovering";
  if (isLoading) return "loading";
  if (isValidating) return "validating";
  return "idle";
};

export const useOnboardingRuntimeSetup = ({
  runnerId,
  onContinue,
}: {
  runnerId: string;
  onContinue: () => void;
}) => {
  const queryClient = useQueryClient();
  const { saveSettingsSnapshot } = useWorkspaceState();
  const [runtimeDraftOverride, setRuntimeDraftOverride] = useState<AgentRuntimes | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [stageError, setStageError] = useState<string | null>(null);
  const [runtimeDiscoveryError, setRuntimeDiscoveryError] = useState<string | null>(null);
  const [confirmNoRuntime, setConfirmNoRuntime] = useState(false);
  const saveInFlight = useRef(false);
  const stageErrorRef = useRef<HTMLParagraphElement>(null);
  const focusStageError = useRef(false);
  const explicitRuntimeChoices = useRef(new Set<RuntimeKind>());
  const editedRuntimePaths = useRef(new Set<RuntimeKind>());
  const settingsQuery = useQuery({
    ...settingsSnapshotQueryOptions(runnerId),
    enabled: true,
  });
  const definitionsQuery = useQuery({
    ...runtimeDefinitionsQueryOptions(),
    enabled: true,
  });
  const savedAgentRuntimes = settingsQuery.data?.agentRuntimes;
  const runtimeDraft = runtimeDraftOverride ?? savedAgentRuntimes ?? null;
  const runtimeValidation = useRuntimeExecutableValidation(
    runtimeDraft,
    runtimeDraft !== null,
    undefined,
    runnerId,
  );
  const checkResults = runtimeValidation.results;
  const checkingRuntimeKinds = runtimeValidation.checkingRuntimeKinds;

  // The check results are a new array on each render, so update the draft only when it changes.
  useEffect(() => {
    if (!runtimeDraft) return;
    let next = runtimeDraft;
    for (const { kind, ok } of checkResults) {
      const shouldEnable =
        ok &&
        editedRuntimePaths.current.has(kind) &&
        !explicitRuntimeChoices.current.has(kind) &&
        !runtimeDraft[kind].enabled;
      if (!shouldEnable) continue;
      next = {
        ...next,
        [kind]: { ...next[kind], enabled: true },
      };
    }
    if (next !== runtimeDraft) setRuntimeDraftOverride(next);
  }, [checkResults, runtimeDraft]);

  useEffect(() => {
    if (!stageError || !focusStageError.current) return;
    focusStageError.current = false;
    stageErrorRef.current?.focus();
  }, [stageError]);

  const updateDraft = (next: AgentRuntimes): void => {
    if (runtimeDraft) {
      for (const kind of knownRuntimeKindValues) {
        if (next[kind].enabled !== runtimeDraft[kind].enabled) {
          explicitRuntimeChoices.current.add(kind);
        }
        if (next[kind].executablePath !== runtimeDraft[kind].executablePath) {
          editedRuntimePaths.current.add(kind);
        }
      }
    }
    setRuntimeDraftOverride(next);
  };

  const checkAgain = async (): Promise<void> => {
    setIsChecking(true);
    setStageError(null);
    setRuntimeDiscoveryError(null);
    try {
      await requireSelectedRunner(queryClient, undefined, undefined, runnerId);
      const checked = await queryClient.fetchQuery(runtimeDiscoveryQueryOptions(runnerId));
      writeRuntimeExecutableValidationCache(queryClient, runnerId, checked);
      if (runtimeDraft) {
        const rows = new Map(checked.runtimes.map((row) => [row.kind, row]));
        let nextDraft = replaceRuntimeExecutablePaths(runtimeDraft, checked.runtimes);
        for (const kind of knownRuntimeKindValues) {
          if (
            explicitRuntimeChoices.current.has(kind) ||
            !RUNTIME_DESCRIPTORS_BY_KIND[kind].enableOnDiscovery
          )
            continue;
          nextDraft = {
            ...nextDraft,
            [kind]: { ...nextDraft[kind], enabled: rows.get(kind)?.ok === true },
          };
        }
        setRuntimeDraftOverride(nextDraft);
      }
    } catch (cause) {
      setRuntimeDiscoveryError(errorMessage(cause));
    } finally {
      setIsChecking(false);
    }
  };

  const runtimeLoading =
    settingsQuery.isPending || definitionsQuery.isPending || runtimeDraft === null;
  const validationPending = runtimeDraft !== null && checkingRuntimeKinds.length > 0;
  const runtimeRequestError = settingsQuery.error ?? definitionsQuery.error;
  const validEnabledRuntimeCount = runtimeDraft
    ? checkResults.filter((result) => result.ok && runtimeDraft[result.kind].enabled).length
    : 0;
  const showNoRuntimeWarning =
    checkResults.length === knownRuntimeKindValues.length &&
    !validationPending &&
    validEnabledRuntimeCount === 0;
  const activity = runtimeStageActivity({
    isLoading: runtimeLoading,
    isValidating: validationPending,
    isRediscovering: isChecking,
  });
  const continueDisabled =
    runtimeLoading || validationPending || isChecking || !!runtimeRequestError;

  const saveRuntimes = async (allowNoRuntime = false): Promise<void> => {
    if (
      saveInFlight.current ||
      isChecking ||
      !runtimeDraft ||
      !settingsQuery.data ||
      checkingRuntimeKinds.length > 0
    ) {
      return;
    }
    const invalid = invalidEnabledRuntime(runtimeDraft, checkResults);
    if (invalid) {
      focusStageError.current = false;
      setStageError(invalid.error ?? `${invalid.kind} needs a valid executable path.`);
      document.getElementById(`runtime-executable-${invalid.kind}`)?.focus();
      return;
    }
    if (validEnabledRuntimeCount === 0 && !allowNoRuntime) {
      setConfirmNoRuntime(true);
      return;
    }

    saveInFlight.current = true;
    setIsSaving(true);
    setStageError(null);
    try {
      const saved = requireSavedSettings(
        await saveSettingsSnapshot(
          prepareSettingsSnapshotForSave(
            { ...settingsQuery.data, agentRuntimes: runtimeDraft },
            settingsQuery.data,
          ),
          undefined,
          runnerId,
        ),
      );
      reportSettingsSaveFollowUps(saved, (title, description) =>
        toast.warning(title, { description }),
      );
      setConfirmNoRuntime(false);
      onContinue();
    } catch (cause) {
      setConfirmNoRuntime(false);
      focusStageError.current = true;
      setStageError(errorMessage(cause));
    } finally {
      saveInFlight.current = false;
      setIsSaving(false);
    }
  };

  const retryRuntimeRequests = (): void => {
    void settingsQuery.refetch();
    void definitionsQuery.refetch();
  };

  return {
    settingsSnapshot: settingsQuery.data,
    runtimeDraft,
    definitions: definitionsQuery.data ?? [],
    checkResults,
    checkingRuntimeKinds,
    requestError: runtimeRequestError ? errorMessage(runtimeRequestError) : null,
    discoveryError: runtimeDiscoveryError,
    stageError,
    stageErrorRef,
    activity,
    showNoRuntimeWarning,
    continueDisabled,
    confirmNoRuntime,
    isSaving,
    updateDraft,
    checkAgain,
    retryRuntimeRequests,
    saveRuntimes,
    setConfirmNoRuntime,
  };
};
