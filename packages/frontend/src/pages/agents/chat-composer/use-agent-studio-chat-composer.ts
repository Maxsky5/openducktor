import {
  resolveRuntimeProfileId,
  type ReusablePrompt,
  type RuntimeDescriptor,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import {
  type AgentFileSearchResult,
  type AgentModelCatalog,
  type AgentModelSelection,
  type AgentRuntimeCatalog,
  type AgentSkillCatalog,
  type AgentSlashCommandCatalog,
  type AgentSubagentCatalog,
  type RuntimeWorkingDirectoryRef,
  STANDARD_SPEED,
} from "@openducktor/core";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentChatComposerModel } from "@/components/features/agents/agent-chat/agent-chat.types";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import {
  blockedSpeedReason,
  SPEED_RESET_TO_STANDARD_DESCRIPTION,
  SPEED_RESET_TO_STANDARD_NOTICE,
} from "@openducktor/frontend-core/sessions/model-selection/model-picker-presentation";
import {
  buildModelPickerSelectionPolicy,
  buildModelPickerValue,
  findSelectableCatalogForPickerValue,
  type ModelPickerFavoriteState,
  type ModelPickerRuntime,
  type ModelPickerValue,
} from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import type { ComboboxOption } from "@/components/ui/combobox";
import type { AgentStudioContextUsage } from "@openducktor/frontend-core/sessions/composer/context-usage/context-usage-resolution";
import { useSelectedSessionContextUsage } from "@openducktor/frontend-core/sessions/composer/context-usage/use-selected-session-context-usage";
import { resolveModelSelectionOptions } from "@openducktor/frontend-core/sessions/model-selection/model-selection-options";
import {
  resolveChatComposerModelSelections,
  resolveChatComposerSelectedRuntimeKind,
} from "@openducktor/frontend-core/sessions/model-selection/model-selection-preferences";
import { useDraftModelSelectionState } from "@openducktor/frontend-core/sessions/model-selection/use-draft-model-selection";
import { useModelSelectionActions } from "@openducktor/frontend-core/sessions/model-selection/use-model-selection-actions";
import { useSpeedControl } from "@openducktor/frontend-core/sessions/model-selection/use-speed-control";
import type { SpeedControlModel } from "@openducktor/frontend-core/sessions/model-selection/use-speed-control";
import {
  type ChatComposerPromptInputRuntimeSource,
  resolveChatComposerPromptInputRuntime,
} from "@openducktor/frontend-core/sessions/composer/prompt-input/chat-composer-prompt-input-runtime";
import { createChatComposerFileSearch } from "@openducktor/frontend-core/sessions/composer/prompt-input/create-chat-composer-file-search";
import { resolveRuntimePromptInputSupport } from "@openducktor/frontend-core/sessions/composer/prompt-input/runtime-prompt-input-support";
import { useChatComposerCatalogRefresh } from "@openducktor/frontend-core/sessions/composer/prompt-input/use-chat-composer-catalog-refresh";
import { useChatComposerSkills } from "@openducktor/frontend-core/sessions/composer/prompt-input/use-chat-composer-skills";
import { useChatComposerSlashCommands } from "@openducktor/frontend-core/sessions/composer/prompt-input/use-chat-composer-slash-commands";
import { useChatComposerSubagents } from "@openducktor/frontend-core/sessions/composer/prompt-input/use-chat-composer-subagents";
import { availableDefaultSessionSelectionFor } from "@openducktor/frontend-core/sessions/session-start-selection";
import { findRuntimeDefinition } from "@openducktor/frontend-core/lib/agent-runtime";
import {
  inactiveRuntimeReadinessTarget,
  runtimeReadinessTargetForRuntime,
} from "@openducktor/frontend-core/lib/runtime-readiness";
import { toAgentSessionIdentity } from "@openducktor/frontend-core/lib/agent-session-identity";
import {
  type RuntimeReadiness,
  useRuntimeReadiness,
} from "@openducktor/frontend-core/lib/use-runtime-readiness";
import { useRuntimeAvailabilityContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import {
  deriveActiveRuntimeProfileTargets,
  findRuntimeCatalogResource,
  type RuntimeCatalogProfileTarget,
  type RuntimeModelCatalogQueryResource,
  useRuntimeModelCatalogs,
} from "@openducktor/frontend-core/queries/use-runtime-model-catalogs";
import {
  buildAgentStudioModelPickerRuntimes,
  buildPromptInputRuntimeSource,
} from "./agent-studio-composer-model-picker";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { RepoSettingsInput } from "@/types/state-slices";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import type { AgentStudioSelectedSessionState } from "../selected-session/selected-session-state";
import type { WorkflowRoleId as AgentRole } from "@openducktor/workflows";
import { useSessionGoalsAvailable } from "@openducktor/frontend-core/sessions/goals/use-runtime-goal-availability";

type UseAgentStudioChatComposerArgs = {
  sideChats?: import("@openducktor/frontend-core/sessions/side-chats").SideChatScope | undefined;
  workspaceCheckout: WorkspaceCheckoutRef | null;
  selectedSession: AgentStudioSelectedSessionState;
  role: AgentRole | null;
  reusablePrompts: ReusablePrompt[];
  repoSettings: RepoSettingsInput | null;
  updateAgentSessionModel: (
    session: AgentSessionIdentity,
    selection: AgentModelSelection | null,
  ) => Promise<void>;
  favoriteState: ModelPickerFavoriteState;
  loadCatalog?: (runtimeRef: RuntimeWorkingDirectoryRef) => Promise<AgentRuntimeCatalog>;
  loadFileSearch?: (
    runtimeRef: RuntimeWorkingDirectoryRef,
    query: string,
  ) => Promise<AgentFileSearchResult[]>;
};

type AgentStudioChatComposerState = {
  runtimeReadiness: RuntimeReadiness;
  speed: SpeedControlModel | null;
  speedBlockedReason: string | null;
  selectionForNewSession: AgentModelSelection | null;
  selectedModelSelection: AgentModelSelection | null;
  selectedModelDescriptor: AgentModelCatalog["models"][number] | null;
  isSelectionCatalogLoading: boolean;
  supportsProfiles?: boolean;
  supportsAttachments: boolean;
  supportsSlashCommands: boolean;
  supportsFileSearch: boolean;
  supportsSkillReferences: boolean;
  supportsSubagentReferences: boolean;
  slashCommandCatalog: AgentSlashCommandCatalog;
  slashCommands: AgentSlashCommandCatalog["commands"];
  slashCommandsError: string | null;
  isSlashCommandsLoading: boolean;
  isMcpPromptsLoading: boolean;
  retrySlashCommands: (() => void) | null;
  skillCatalog: AgentSkillCatalog;
  skills: AgentSkillCatalog["skills"];
  skillsError: string | null;
  isSkillsLoading: boolean;
  retrySkills: (() => void) | null;
  subagentCatalog: AgentSubagentCatalog;
  subagents: AgentSubagentCatalog["subagents"];
  subagentsError: string | null;
  isSubagentsLoading: boolean;
  retrySubagents: (() => void) | null;
  onCatalogMenuOpen: () => void;
  searchFiles: (query: string) => Promise<AgentFileSearchResult[]>;
  agentProfileOptions: ComboboxOption[];
  modelPicker: AgentChatComposerModel["modelPicker"];
  variantOptions: ComboboxOption[];
  selectedSessionContextUsage: AgentStudioContextUsage;
  handleSelectAgentProfile: (profileId: string) => void;
  handleSelectVariant: (variant: string) => void;
};

const resolveAgentStudioUnsupportedDefaultSpeedKey = ({
  hasSessionTarget,
  explicitDraftSelection,
  composerCatalog,
  defaultSelection,
  selectedModelSelection,
  workspaceId,
  role,
}: {
  hasSessionTarget: boolean;
  explicitDraftSelection: AgentModelSelection | null;
  composerCatalog: AgentModelCatalog | null;
  defaultSelection: AgentModelSelection | null;
  selectedModelSelection: AgentModelSelection | null;
  workspaceId: string | null;
  role: AgentRole | null;
}): string | null => {
  if (
    hasSessionTarget ||
    explicitDraftSelection !== null ||
    composerCatalog === null ||
    !defaultSelection?.speed ||
    defaultSelection.speed === STANDARD_SPEED ||
    selectedModelSelection === null ||
    selectedModelSelection.speed ||
    selectedModelSelection.runtimeKind !== defaultSelection.runtimeKind ||
    selectedModelSelection.providerId !== defaultSelection.providerId ||
    selectedModelSelection.modelId !== defaultSelection.modelId
  ) {
    return null;
  }
  return `${workspaceId ?? ""}|${role ?? ""}|${defaultSelection.runtimeKind ?? ""}|${defaultSelection.providerId}|${defaultSelection.modelId}|${defaultSelection.speed}`;
};

const resolveComposerCatalogView = (
  hasSessionTarget: boolean,
  selectedRuntimeKind: RuntimeKind | null,
  selectedComposerProfileId: RuntimeProfileId | null,
  repoModelPickerResources: readonly RuntimeModelCatalogQueryResource[],
  isSessionModelCatalogLoading: boolean,
) => {
  if (hasSessionTarget) {
    return { composerCatalog: null, isLoadingComposerCatalog: isSessionModelCatalogLoading };
  }
  const resource = selectedRuntimeKind
    ? findRuntimeCatalogResource(
        repoModelPickerResources,
        selectedRuntimeKind,
        selectedComposerProfileId ?? undefined,
      )
    : undefined;
  return {
    composerCatalog: resource?.catalog ?? null,
    isLoadingComposerCatalog: resource?.isLoading ?? false,
  };
};

function useComposerMachine(
  checkout: UseAgentStudioChatComposerArgs["workspaceCheckout"],
  session: UseAgentStudioChatComposerArgs["selectedSession"],
) {
  const workspaceId = checkout?.workspaceId ?? null;
  const runnerId = session.identity?.runnerId ?? checkout?.runnerId;
  return {
    workspaceId,
    runnerId,
    contextKey: workspaceId ? JSON.stringify([runnerId, workspaceId]) : null,
    runtimes: useRuntimeAvailabilityContext(runnerId),
    profiles: useHostRuntimeProfiles(runnerId),
  };
}

export function useAgentStudioChatComposer({
  sideChats,
  workspaceCheckout,
  selectedSession,
  role,
  reusablePrompts,
  repoSettings,
  updateAgentSessionModel,
  favoriteState,
  loadCatalog,
  loadFileSearch,
}: UseAgentStudioChatComposerArgs): AgentStudioChatComposerState {
  const { feedback } = useClientConnection();
  const { runnerId, workspaceId, contextKey, profiles, runtimes } = useComposerMachine(
    workspaceCheckout,
    selectedSession,
  );
  const {
    availableRuntimeDefinitions,
    allRuntimeDefinitions,
    loadRepoRuntimeCatalog,
    loadRepoRuntimeFileSearch,
  } = runtimes;
  const queryClient = useQueryClient();
  const [isModelPickerOpen, setIsModelPickerOpen] = useState(false);
  const loadRuntimeCatalog = pickLoader(loadCatalog, loadRepoRuntimeCatalog);
  const loadFileSearchForRepo = pickLoader(loadFileSearch, loadRepoRuntimeFileSearch);
  const loadedSession = selectedSession.loadedSession;
  const selectedSessionIdentity = selectedSession.identity;
  const selectedSessionModel = selectedSession.selectedModel;
  const sessionModelCatalog = selectedSession.runtimeData.modelCatalog;
  const isSessionModelCatalogLoading = selectedSession.runtimeData.isLoadingModelCatalog;
  const loadedSessionIdentity = loadedSession ? toAgentSessionIdentity(loadedSession) : null;
  const hasSessionTarget = selectedSessionIdentity !== null;
  const defaultSelection = useMemo(
    () =>
      role
        ? availableDefaultSessionSelectionFor({
            repoSettings,
            role,
            runtimeDefinitions: availableRuntimeDefinitions,
          })
        : null,
    [availableRuntimeDefinitions, repoSettings, role],
  );
  const { draftSelection, explicitDraftSelection, applyDraftSelection } =
    useDraftModelSelectionState({
      contextKey,
      defaultSelection,
      isDefaultSelectionReady: repoSettings !== null,
      selectionKey: JSON.stringify(role),
    });
  const selectedRuntimeKind = useMemo(
    () =>
      role
        ? resolveChatComposerSelectedRuntimeKind({
            selectedSessionModel,
            draftSelection,
            defaultSelection,
            runtimeDefinitions: availableRuntimeDefinitions,
          })
        : null,
    [role, availableRuntimeDefinitions, draftSelection, defaultSelection, selectedSessionModel],
  );
  const selectedTargetRuntimeKind = selectedSessionIdentity?.runtimeKind ?? selectedRuntimeKind;
  const selectedSessionProfileId = selectedSession.runtimeProfileId;
  const selectedComposerProfileId = selectedRuntimeKind
    ? resolveRuntimeProfileId(
        selectedRuntimeKind,
        explicitDraftSelection?.runtimeProfileId ?? defaultSelection?.runtimeProfileId,
      )
    : null;
  const selectedTargetProfileId = hasSessionTarget
    ? selectedSessionProfileId
    : selectedComposerProfileId;
  const goalsAvailable = useSessionGoalsAvailable(
    selectedSessionIdentity
      ? {
          runnerId: selectedSessionIdentity.runnerId,
          runtimeKind: selectedSessionIdentity.runtimeKind,
          runtimeProfileId: selectedSessionProfileId,
        }
      : null,
  );
  const draftRuntimeReadiness = useRuntimeReadiness({
    runnerId,
    hasWorkspace: workspaceCheckout !== null,
    runtimeTarget: role
      ? runtimeReadinessTargetForRuntime(selectedTargetRuntimeKind, selectedTargetProfileId)
      : inactiveRuntimeReadinessTarget,
  });
  const runtimeReadiness = hasSessionTarget
    ? selectedSession.runtimeReadiness
    : draftRuntimeReadiness;
  const runtimeReadinessState = runtimeReadiness.state;
  const isRuntimeReady = runtimeReadinessState === "ready";
  const selectedTargetRuntimeDefinitions = hasSessionTarget
    ? allRuntimeDefinitions
    : availableRuntimeDefinitions;
  const promptInputRuntimeSource = useMemo<ChatComposerPromptInputRuntimeSource>(
    () =>
      buildPromptInputRuntimeSource(
        selectedSessionIdentity,
        selectedSessionProfileId,
        selectedTargetRuntimeKind,
        selectedComposerProfileId,
      ),
    [
      selectedComposerProfileId,
      selectedSessionIdentity,
      selectedSessionProfileId,
      selectedTargetRuntimeKind,
    ],
  );
  const promptInputRuntime = useMemo(
    () =>
      resolveChatComposerPromptInputRuntime({
        checkout: workspaceCheckout,
        runtimeReadinessState,
        source: promptInputRuntimeSource,
      }),
    [promptInputRuntimeSource, runtimeReadinessState, workspaceCheckout],
  );
  const promptInputRuntimeKind =
    promptInputRuntime.state === "available"
      ? promptInputRuntime.runtimeRef.runtimeKind
      : promptInputRuntime.runtimeKind;
  const {
    supportsAttachments,
    runtimeSupportsSlashCommands,
    supportsFileSearch,
    supportsSkillReferences,
    supportsSubagentReferences,
  } = useMemo(
    () =>
      resolveRuntimePromptInputSupport({
        runtimeDefinitions: selectedTargetRuntimeDefinitions,
        runtimeKind: promptInputRuntimeKind,
      }),
    [promptInputRuntimeKind, selectedTargetRuntimeDefinitions],
  );
  const supportsProfiles = useMemo(
    () => canSelectProfile(selectedTargetRuntimeKind, selectedTargetRuntimeDefinitions),
    [selectedTargetRuntimeDefinitions, selectedTargetRuntimeKind],
  );

  const modelPickerRuntimeDefinitions = useMemo(
    () =>
      listModelPickerRuntimes(
        hasSessionTarget,
        availableRuntimeDefinitions,
        allRuntimeDefinitions,
        selectedSessionIdentity?.runtimeKind,
      ),
    [allRuntimeDefinitions, availableRuntimeDefinitions, hasSessionTarget, selectedSessionIdentity],
  );
  const modelPickerProfiles = useMemo<RuntimeCatalogProfileTarget[]>(
    () =>
      deriveActiveRuntimeProfileTargets(
        profiles,
        modelPickerRuntimeDefinitions.map((runtime) => runtime.kind),
      ),
    [modelPickerRuntimeDefinitions, profiles],
  );
  const enabledModelPickerProfileIds = useMemo(() => {
    if (hasSessionTarget) return [];
    if (isModelPickerOpen) return modelPickerProfiles.map((profile) => profile.runtimeProfileId);
    return selectedComposerProfileId ? [selectedComposerProfileId] : [];
  }, [hasSessionTarget, isModelPickerOpen, modelPickerProfiles, selectedComposerProfileId]);
  const { resources: repoModelPickerResources } = useRuntimeModelCatalogs({
    checkout: workspaceCheckout,
    runtimeProfiles: role ? modelPickerProfiles : [],
    enabledProfileIds: enabledModelPickerProfileIds,
    loadRuntimeCatalog,
  });
  const modelPickerRuntimes = useMemo<ModelPickerRuntime[]>(
    () =>
      buildAgentStudioModelPickerRuntimes({
        availableRuntimeDefinitions,
        hasSessionTarget,
        modelPickerRuntimeDefinitions,
        modelPickerProfiles,
        profiles,
        repoModelPickerResources,
        selectedSessionIdentity,
        selectedSessionProfileId,
        sessionModelCatalog,
        isSessionModelCatalogLoading,
        catalogError: selectedSession.runtimeData.catalogError,
        workspaceId,
        queryClient,
        loadRuntimeCatalog,
      }),
    [
      availableRuntimeDefinitions,
      hasSessionTarget,
      isSessionModelCatalogLoading,
      loadRuntimeCatalog,
      modelPickerProfiles,
      modelPickerRuntimeDefinitions,
      profiles,
      queryClient,
      repoModelPickerResources,
      selectedSession.runtimeData.catalogError,
      selectedSessionIdentity,
      selectedSessionProfileId,
      sessionModelCatalog,
      workspaceId,
    ],
  );
  const { composerCatalog, isLoadingComposerCatalog } = resolveComposerCatalogView(
    hasSessionTarget,
    selectedRuntimeKind,
    selectedComposerProfileId,
    repoModelPickerResources,
    isSessionModelCatalogLoading,
  );
  const {
    supportsSlashCommands,
    slashCommandCatalog,
    slashCommands,
    slashCommandsError,
    isSlashCommandsLoading,
    isMcpPromptsLoading,
    retrySlashCommands,
  } = useChatComposerSlashCommands({
    sideChats,
    promptInputRuntime,
    runtimeSupportsSlashCommands,
    reusablePrompts,
    loadRuntimeCatalog,
    goalsAvailable,
  });
  const { skillCatalog, skills, skillsError, isSkillsLoading, retrySkills } = useChatComposerSkills(
    {
      promptInputRuntime,
      supportsSkillReferences,
      loadRuntimeCatalog,
    },
  );
  const { subagentCatalog, subagents, subagentsError, isSubagentsLoading, retrySubagents } =
    useChatComposerSubagents({
      promptInputRuntime,
      supportsSubagentReferences,
      loadRuntimeCatalog,
    });
  const modelSelections = useMemo(
    () =>
      resolveChatComposerModelSelections({
        source: selectedSessionIdentity
          ? {
              kind: "session",
              modelCatalog: sessionModelCatalog,
              selectedSessionModel,
            }
          : {
              kind: "new_session",
              composerCatalog,
              draftSelection: explicitDraftSelection,
            },
        defaultSelection,
      }),
    [
      composerCatalog,
      explicitDraftSelection,
      defaultSelection,
      selectedSessionIdentity,
      selectedSessionModel,
      sessionModelCatalog,
    ],
  );
  const { selectionCatalog, selectedModelSelection, selectionForNewSession } = modelSelections;

  const notifiedUnsupportedDefaultKey = useRef<string | null>(null);
  const unsupportedDefaultSpeedKey = resolveAgentStudioUnsupportedDefaultSpeedKey({
    hasSessionTarget,
    explicitDraftSelection,
    composerCatalog,
    defaultSelection,
    selectedModelSelection,
    workspaceId: contextKey,
    role,
  });
  useEffect(() => {
    if (
      !unsupportedDefaultSpeedKey ||
      notifiedUnsupportedDefaultKey.current === unsupportedDefaultSpeedKey
    ) {
      return;
    }
    notifiedUnsupportedDefaultKey.current = unsupportedDefaultSpeedKey;
    feedback.show("info", SPEED_RESET_TO_STANDARD_NOTICE, {
      description: SPEED_RESET_TO_STANDARD_DESCRIPTION,
    });
  }, [feedback, unsupportedDefaultSpeedKey]);

  const searchFiles = useMemo(
    () =>
      createChatComposerFileSearch({
        promptInputRuntime,
        supportsFileSearch,
        queryClient,
        loadFileSearchForRepo,
      }),
    [loadFileSearchForRepo, promptInputRuntime, queryClient, supportsFileSearch],
  );
  const refreshCatalogIfStale = useChatComposerCatalogRefresh({
    promptInputRuntime,
    loadRuntimeCatalog,
  });
  const isSelectionCatalogLoading = hasSessionTarget
    ? isSessionModelCatalogLoading
    : isLoadingComposerCatalog;

  const {
    handleSelectAgentProfile,
    handleSelectModelPair: applyModelPair,
    handleSelectVariant,
    handleSelectSpeed,
  } = useModelSelectionActions({
    loadedSessionIdentity,
    loadedSessionProfileId: selectedSessionProfileId,
    updateAgentSessionModel,
    applyDraftSelection,
    selectedModelSelection,
    selectionCatalog,
    selectedRuntimeKind: selectedTargetRuntimeKind,
  });

  const { selectedModelEntry, agentProfileOptions, variantOptions } = useMemo(
    () =>
      resolveModelSelectionOptions({
        liveSession: hasSessionTarget,
        selectionCatalog,
        selectedModelSelection,
      }),
    [hasSessionTarget, selectedModelSelection, selectionCatalog],
  );

  const selectedSessionContextUsage = useSelectedSessionContextUsage({
    contextUsage: loadedSession?.contextUsage,
    catalog: sessionModelCatalog,
    selectedModelEntry,
  });

  const handleSelectModelPair = useCallback(
    (value: ModelPickerValue): void => {
      const catalog = findSelectableCatalogForPickerValue(modelPickerRuntimes, value);
      if (!catalog) {
        return;
      }
      applyModelPair(value, catalog);
    },
    [applyModelPair, modelPickerRuntimes],
  );
  const modelPickerSelectionPolicy = buildModelPickerSelectionPolicy(
    selectedSessionIdentity?.runtimeKind,
    selectedSessionProfileId,
  );
  const modelPickerValue = buildModelPickerValue(selectedModelSelection, selectedSessionProfileId);
  const modelPicker: AgentChatComposerModel["modelPicker"] = {
    runnerId: runnerId ?? null,
    runtimes: modelPickerRuntimes,
    value: modelPickerValue,
    selectionPolicy: modelPickerSelectionPolicy,
    favoriteState,
    onValueChange: handleSelectModelPair,
    // The catalog query stays enabled while the composer is mounted, so refresh
    // the cached catalog when the picker opens and the entry is stale.
    onOpenChange: (open: boolean) => {
      setIsModelPickerOpen(open);
      if (open) {
        refreshCatalogIfStale();
      }
    },
  };

  const speed = useAgentStudioSpeed({
    identity: selectedSessionIdentity,
    isLoaded: loadedSession !== null,
    draftKey: `${contextKey}|${role}`,
    isRuntimeReady,
    runtimeKind: selectedTargetRuntimeKind,
    catalog: selectionCatalog,
    selection: selectedModelSelection,
    onSelect: handleSelectSpeed,
  });
  const speedBlockedReason = blockedSpeedReason(speed);

  return {
    runtimeReadiness,
    speed,
    speedBlockedReason,
    selectionForNewSession,
    selectedModelSelection,
    selectedModelDescriptor: selectedModelEntry,
    isSelectionCatalogLoading,
    supportsProfiles,
    supportsAttachments,
    supportsSlashCommands,
    supportsFileSearch,
    supportsSkillReferences,
    supportsSubagentReferences,
    slashCommandCatalog,
    slashCommands,
    slashCommandsError,
    isSlashCommandsLoading,
    isMcpPromptsLoading,
    retrySlashCommands,
    skillCatalog,
    skills,
    skillsError,
    isSkillsLoading,
    retrySkills,
    subagentCatalog,
    subagents,
    subagentsError,
    isSubagentsLoading,
    retrySubagents,
    onCatalogMenuOpen: refreshCatalogIfStale,
    searchFiles,
    agentProfileOptions,
    modelPicker,
    variantOptions,
    selectedSessionContextUsage,
    handleSelectAgentProfile,
    handleSelectVariant,
  };
}

const useAgentStudioSpeed = ({
  identity,
  isLoaded,
  draftKey,
  isRuntimeReady,
  ...input
}: Omit<Parameters<typeof useSpeedControl>[0], "key" | "disabled"> & {
  identity: AgentSessionIdentity | null;
  isLoaded: boolean;
  draftKey: string;
  isRuntimeReady: boolean;
}) =>
  useSpeedControl({
    ...input,
    key: identity
      ? `${identity.runtimeKind}|${identity.workingDirectory}|${identity.externalSessionId}`
      : draftKey,
    disabled: !isRuntimeReady || (identity !== null && !isLoaded),
  });

const canSelectProfile = (
  runtimeKind: RuntimeDescriptor["kind"] | null | undefined,
  runtimeDefinitions: RuntimeDescriptor[],
): boolean => {
  if (!runtimeKind) {
    return true;
  }
  const definition = findRuntimeDefinition(runtimeDefinitions, runtimeKind);
  return definition?.capabilities.optionalSurfaces.supportsProfiles ?? false;
};

const listModelPickerRuntimes = (
  hasSessionTarget: boolean,
  availableRuntimeDefinitions: RuntimeDescriptor[],
  allRuntimeDefinitions: RuntimeDescriptor[],
  sessionRuntimeKind: AgentSessionIdentity["runtimeKind"] | undefined,
): RuntimeDescriptor[] => {
  if (!hasSessionTarget) {
    return availableRuntimeDefinitions;
  }
  const availableKinds = new Set(availableRuntimeDefinitions.map((runtime) => runtime.kind));
  return allRuntimeDefinitions.filter(
    (runtime) => runtime.kind === sessionRuntimeKind || availableKinds.has(runtime.kind),
  );
};

const pickLoader = <Loader>(load: Loader | undefined, defaultLoad: Loader): Loader =>
  load ?? defaultLoad;
