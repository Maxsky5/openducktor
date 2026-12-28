import { type WorkflowLaunchActionId as SessionLaunchActionId } from "@openducktor/workflows";
import {
  resolveRuntimeProfileId,
  runtimeDescriptorForProfile,
  type RuntimeProfileEntry,
  type RuntimeDescriptor,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import {
  type AgentModelCatalog,
  type AgentModelSelection,
  type AgentSessionStartMode,
  coerceVisibleSelectionToCatalog,
  isSameSelection,
} from "@openducktor/core";
import { type Dispatch, type SetStateAction, useCallback, useMemo, useState } from "react";
import {
  filterRuntimeDefinitionsForStartMode,
  resolveRuntimeKindSelection,
} from "../../lib/agent-runtime";
import { profileAllowsFork } from "../session-forks";
import { useHostRuntimeProfiles } from "../session-contexts";
import { matchesAgentSessionIdentity } from "../../lib/agent-session-identity";
import type { AgentSessionIdentity } from "../../types/agent-orchestrator";
import type { SessionStartModalIntent } from "./session-start-modal-types";
import { resolveLaunchStartMode } from "./session-start-mode";
import type { SessionStartExistingSessionOption } from "./session-start-types";

const EMPTY_EXISTING_SESSION_OPTIONS: SessionStartExistingSessionOption[] = [];

type SourceSelection = {
  runtimeKind: RuntimeKind;
  runtimeProfileId: RuntimeProfileId;
  selectedModel: AgentModelSelection | null;
};

type SourceSelectionDraft = {
  runtimeKind: RuntimeKind | null;
  runtimeProfileId: RuntimeProfileId | null;
  selection: AgentModelSelection | null;
};

const resolveSourceSelection = (
  options: SessionStartExistingSessionOption[],
  sourceSessionValue: string,
): SourceSelection | null => {
  if (!sourceSessionValue) {
    return null;
  }

  const selectedOption = options.find((option) => option.value === sourceSessionValue);
  if (!selectedOption) {
    return null;
  }
  const runtimeKind = selectedOption.sourceSession.runtimeKind;
  return {
    runtimeKind,
    runtimeProfileId: resolveRuntimeProfileId(
      runtimeKind,
      selectedOption.runtimeProfileId ?? selectedOption.selectedModel?.runtimeProfileId,
    ),
    selectedModel: selectedOption.selectedModel ?? null,
  };
};

const firstSourceSessionValue = (options: SessionStartExistingSessionOption[]): string =>
  options[0]?.value ?? "";

const resolveSelectedSourceSessionValue = (
  options: SessionStartExistingSessionOption[],
  sourceSessionValue: string | null | undefined,
): string => {
  const normalizedSourceSessionValue = sourceSessionValue?.trim() ?? "";
  if (!normalizedSourceSessionValue) {
    return firstSourceSessionValue(options);
  }

  const matchingOption = options.find((option) => option.value === normalizedSourceSessionValue);

  return matchingOption?.value ?? firstSourceSessionValue(options);
};

const resolveInitialSourceSessionValue = (
  options: SessionStartExistingSessionOption[],
  sourceSession: AgentSessionIdentity | null | undefined,
): string => {
  if (!sourceSession) {
    return firstSourceSessionValue(options);
  }

  const matchingOption = options.find((option) =>
    matchesAgentSessionIdentity(option.sourceSession, sourceSession),
  );

  return matchingOption?.value ?? firstSourceSessionValue(options);
};

const resolveInitialStartState = ({
  existingSessionOptions,
  initialSourceSession,
  initialStartMode,
  launchActionId,
  taskWorkflow,
}: {
  existingSessionOptions: SessionStartExistingSessionOption[];
  initialSourceSession: AgentSessionIdentity | null | undefined;
  initialStartMode: AgentSessionStartMode | undefined;
  launchActionId: SessionLaunchActionId;
  taskWorkflow: import("@openducktor/workflows").TaskWorkflow;
}) => {
  const allowedStartModes = taskWorkflow.launchDefinition(launchActionId).startModes;
  const hasExistingSession = existingSessionOptions.length > 0;
  let selectedStartMode: AgentSessionStartMode;

  if (initialStartMode && allowedStartModes.includes(initialStartMode)) {
    selectedStartMode = initialStartMode;
    if (
      (selectedStartMode === "reuse" || selectedStartMode === "fork") &&
      !hasExistingSession &&
      allowedStartModes.includes("fresh")
    ) {
      selectedStartMode = "fresh";
    }
  } else {
    selectedStartMode = resolveLaunchStartMode({
      launchActionId,
      taskWorkflow,
      existingSessionOptions,
    });
  }

  return {
    selectedStartMode,
    selectedSourceSessionValue: resolveInitialSourceSessionValue(
      existingSessionOptions,
      initialSourceSession,
    ),
  } satisfies {
    selectedSourceSessionValue: string;
    selectedStartMode: AgentSessionStartMode;
  };
};

const buildSourceSelectionDraft = ({
  catalog,
  profiles,
  options,
  runtimeDefinitions,
  startMode,
  sourceSessionValue,
}: {
  catalog: AgentModelCatalog | null;
  profiles: readonly RuntimeProfileEntry[];
  options: SessionStartExistingSessionOption[];
  runtimeDefinitions: RuntimeDescriptor[];
  startMode: "reuse" | "fork";
  sourceSessionValue: string;
}): SourceSelectionDraft => {
  const sourceSelection = resolveSourceSelection(options, sourceSessionValue);
  const profile = profiles.find(
    (entry) => entry.id === sourceSelection?.runtimeProfileId && !entry.removed,
  );
  const runtimeKind = resolveRuntimeKindSelection({
    runtimeDefinitions: filterRuntimeDefinitionsForStartMode(
      runtimeDefinitions.map((definition) =>
        runtimeDescriptorForProfile(definition, profile?.status),
      ),
      startMode,
    ),
    requestedRuntimeKind: sourceSelection?.runtimeKind ?? null,
  });
  const runtimeProfileId =
    runtimeKind && sourceSelection?.runtimeKind === runtimeKind
      ? sourceSelection.runtimeProfileId
      : runtimeKind
        ? resolveRuntimeProfileId(runtimeKind)
        : null;

  if (!sourceSelection?.selectedModel || !runtimeKind) {
    return {
      runtimeKind,
      runtimeProfileId,
      selection: null,
    };
  }

  const explicitProfileId =
    sourceSelection.selectedModel.runtimeProfileId ??
    (runtimeProfileId && runtimeProfileId !== runtimeKind ? runtimeProfileId : undefined);
  const sourceModel: AgentModelSelection = {
    ...sourceSelection.selectedModel,
    runtimeKind,
  };
  if (explicitProfileId) {
    sourceModel.runtimeProfileId = explicitProfileId;
  }
  if (startMode === "reuse") {
    return {
      runtimeKind,
      runtimeProfileId,
      selection: sourceModel,
    };
  }
  const matchingCatalog = catalog?.runtime?.kind === runtimeKind ? catalog : null;
  return {
    runtimeKind,
    runtimeProfileId,
    selection: matchingCatalog
      ? coerceVisibleSelectionToCatalog(matchingCatalog, sourceModel)
      : sourceModel,
  };
};

type UseSessionStartModalReuseStateArgs = {
  catalog: AgentModelCatalog | null;
  intent: SessionStartModalIntent | null;
  runtimeDefinitions: RuntimeDescriptor[];
  setRequestedRuntimeKind: (runtimeKind: RuntimeKind | null) => void;
  setRequestedRuntimeProfileId?: (runtimeProfileId: RuntimeProfileId | null) => void;
  setSelection: Dispatch<SetStateAction<AgentModelSelection | null>>;
};

type UseSessionStartModalReuseStateResult = {
  availableStartModes: AgentSessionStartMode[];
  existingSessionOptions: SessionStartExistingSessionOption[];
  initializeStartState: (intent: SessionStartModalIntent) => {
    selectedSourceSessionValue: string;
    selectedStartMode: AgentSessionStartMode;
  };
  resetStartState: () => void;
  reuseSelection: AgentModelSelection | null;
  selectedSourceRuntimeProfileId: RuntimeProfileId | null;
  selectedSourceSessionValue: string;
  selectedStartMode: AgentSessionStartMode;
  handleSelectSourceSessionValue: (sourceSessionValue: string) => void;
  handleSelectStartMode: (startMode: AgentSessionStartMode) => void;
};

export function useSessionStartModalReuseState({
  catalog,
  intent,
  runtimeDefinitions,
  setRequestedRuntimeKind,
  setRequestedRuntimeProfileId,
  setSelection,
}: UseSessionStartModalReuseStateArgs): UseSessionStartModalReuseStateResult {
  const [selectedStartMode, setSelectedStartMode] = useState<AgentSessionStartMode>("fresh");
  const [selectedSourceSessionValue, setSelectedSourceSessionValue] = useState("");

  const profiles = useHostRuntimeProfiles(
    intent?.initialSourceSession?.runnerId ??
      intent?.existingSessionOptions?.[0]?.sourceSession.runnerId,
  );
  const canFork = useCallback(
    (option: SessionStartExistingSessionOption) =>
      !option.active &&
      profileAllowsFork(
        option.sourceSession,
        option.runtimeProfileId ?? option.selectedModel?.runtimeProfileId,
        profiles,
      ),
    [profiles],
  );
  const allOptions = intent?.existingSessionOptions ?? EMPTY_EXISTING_SESSION_OPTIONS;
  const forkOptions = useMemo(() => allOptions.filter(canFork), [allOptions, canFork]);
  const availableStartModes = useMemo<AgentSessionStartMode[]>(
    () =>
      intent
        ? intent.taskWorkflow
            .launchDefinition(intent.launchActionId)
            .startModes.filter(
              (mode) => mode !== "fork" || !allOptions.length || forkOptions.length > 0,
            )
        : ["fresh"],
    [allOptions.length, forkOptions.length, intent],
  );

  const existingSessionOptions = selectedStartMode === "fork" ? forkOptions : allOptions;
  const selectedStartModeHasSource = selectedStartMode === "reuse" || selectedStartMode === "fork";
  const effectiveSelectedStartMode =
    selectedStartModeHasSource &&
    existingSessionOptions.length === 0 &&
    availableStartModes.includes("fresh")
      ? "fresh"
      : selectedStartMode;

  const resetStartState = useCallback((): void => {
    setSelectedStartMode("fresh");
    setSelectedSourceSessionValue("");
  }, []);

  const applySourceSessionSelection = useCallback(
    (
      startMode: "reuse" | "fork",
      sourceSessionValue: string,
      options = existingSessionOptions,
    ): void => {
      const nextDraft = buildSourceSelectionDraft({
        catalog,
        profiles,
        options,
        runtimeDefinitions,
        startMode,
        sourceSessionValue,
      });
      setRequestedRuntimeKind(nextDraft.runtimeKind);
      setRequestedRuntimeProfileId?.(nextDraft.runtimeProfileId);
      setSelection((current) =>
        isSameSelection(current, nextDraft.selection) ? current : nextDraft.selection,
      );
    },
    [
      catalog,
      profiles,
      existingSessionOptions,
      runtimeDefinitions,
      setRequestedRuntimeKind,
      setRequestedRuntimeProfileId,
      setSelection,
    ],
  );

  const initializeStartState = useCallback(
    (
      nextIntent: SessionStartModalIntent,
    ): {
      selectedSourceSessionValue: string;
      selectedStartMode: AgentSessionStartMode;
    } => {
      const nextState = resolveInitialStartState({
        launchActionId: nextIntent.launchActionId,
        taskWorkflow: nextIntent.taskWorkflow,
        existingSessionOptions: nextIntent.existingSessionOptions ?? [],
        initialStartMode: nextIntent.initialStartMode,
        initialSourceSession: nextIntent.initialSourceSession,
      });
      const options = nextIntent.existingSessionOptions ?? [];
      const initialOptions =
        nextState.selectedStartMode === "fork" ? options.filter(canFork) : options;
      if (nextState.selectedStartMode === "fork" && initialOptions.length !== options.length) {
        nextState.selectedSourceSessionValue = resolveInitialSourceSessionValue(
          initialOptions,
          nextIntent.initialSourceSession,
        );
        if (
          !initialOptions.length &&
          nextIntent.taskWorkflow
            .launchDefinition(nextIntent.launchActionId)
            .startModes.includes("reuse")
        ) {
          nextState.selectedStartMode = "reuse";
          nextState.selectedSourceSessionValue = resolveInitialSourceSessionValue(
            options,
            nextIntent.initialSourceSession,
          );
        }
      }
      setSelectedStartMode(nextState.selectedStartMode);
      setSelectedSourceSessionValue(nextState.selectedSourceSessionValue);
      if (nextState.selectedStartMode === "reuse" || nextState.selectedStartMode === "fork") {
        applySourceSessionSelection(
          nextState.selectedStartMode,
          nextState.selectedSourceSessionValue,
          nextState.selectedStartMode === "fork" ? initialOptions : options,
        );
      }
      return nextState;
    },
    [applySourceSessionSelection, canFork],
  );

  const effectiveSelectedSourceSessionValue =
    effectiveSelectedStartMode === "reuse" || effectiveSelectedStartMode === "fork"
      ? resolveSelectedSourceSessionValue(existingSessionOptions, selectedSourceSessionValue)
      : selectedSourceSessionValue;

  const reuseSelectionDraft = useMemo(
    () =>
      effectiveSelectedStartMode === "reuse" && effectiveSelectedSourceSessionValue
        ? buildSourceSelectionDraft({
            catalog,
            profiles,
            options: existingSessionOptions,
            runtimeDefinitions,
            startMode: "reuse",
            sourceSessionValue: effectiveSelectedSourceSessionValue,
          })
        : {
            runtimeKind: null,
            selection: null,
          },
    [
      catalog,
      profiles,
      effectiveSelectedSourceSessionValue,
      effectiveSelectedStartMode,
      existingSessionOptions,
      runtimeDefinitions,
    ],
  );

  const handleSelectStartMode = useCallback(
    (startMode: AgentSessionStartMode): void => {
      const options = startMode === "fork" ? forkOptions : allOptions;
      if ((startMode === "reuse" || startMode === "fork") && options.length === 0) {
        return;
      }

      setSelectedStartMode(startMode);
      if (startMode !== "reuse" && startMode !== "fork") {
        return;
      }

      const nextSourceSessionValue = resolveSelectedSourceSessionValue(
        options,
        selectedSourceSessionValue,
      );
      if (!nextSourceSessionValue) {
        return;
      }

      setSelectedSourceSessionValue(nextSourceSessionValue);
      applySourceSessionSelection(startMode, nextSourceSessionValue, options);
    },
    [applySourceSessionSelection, allOptions, forkOptions, selectedSourceSessionValue],
  );

  const handleSelectSourceSessionValue = useCallback(
    (sourceSessionValue: string): void => {
      const nextSourceSessionValue = resolveSelectedSourceSessionValue(
        existingSessionOptions,
        sourceSessionValue,
      );
      setSelectedSourceSessionValue(nextSourceSessionValue);
      if (effectiveSelectedStartMode !== "reuse" && effectiveSelectedStartMode !== "fork") {
        return;
      }
      if (!nextSourceSessionValue) {
        return;
      }
      applySourceSessionSelection(effectiveSelectedStartMode, nextSourceSessionValue);
    },
    [applySourceSessionSelection, effectiveSelectedStartMode, existingSessionOptions],
  );

  const selectedSourceRuntimeProfileId = useMemo<RuntimeProfileId | null>(() => {
    if (
      (effectiveSelectedStartMode !== "reuse" && effectiveSelectedStartMode !== "fork") ||
      !effectiveSelectedSourceSessionValue
    ) {
      return null;
    }
    return (
      resolveSourceSelection(existingSessionOptions, effectiveSelectedSourceSessionValue)
        ?.runtimeProfileId ?? null
    );
  }, [effectiveSelectedSourceSessionValue, effectiveSelectedStartMode, existingSessionOptions]);

  return {
    availableStartModes,
    existingSessionOptions,
    initializeStartState,
    resetStartState,
    reuseSelection: reuseSelectionDraft.selection,
    selectedSourceRuntimeProfileId,
    selectedSourceSessionValue: effectiveSelectedSourceSessionValue,
    selectedStartMode: effectiveSelectedStartMode,
    handleSelectSourceSessionValue,
    handleSelectStartMode,
  };
}
