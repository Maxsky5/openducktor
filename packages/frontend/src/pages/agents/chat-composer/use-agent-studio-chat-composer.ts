import {
  resolveRuntimeProfileId,
  type ReusablePrompt,
  type RuntimeDescriptor,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import {
  type AgentModelCatalog,
  type AgentModelSelection,
  STANDARD_SPEED,
} from "@openducktor/core";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ComposerModelControls } from "@/components/features/agents/agent-chat/agent-chat.types";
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
import type { AgentStudioContextUsage } from "@openducktor/frontend-core/sessions/composer/context-usage/context-usage-resolution";
import { useSelectedSessionContextUsage } from "@openducktor/frontend-core/sessions/composer/context-usage/use-selected-session-context-usage";
import { resolveModelSelectionOptions } from "@openducktor/frontend-core/sessions/model-selection/model-selection-options";
import {
  resolveChatComposerModelSelections,
  resolveChatComposerSelectedRuntimeKind,
} from "@openducktor/frontend-core/sessions/model-selection/model-selection-preferences";
import { useRunnerModelValidation } from "@openducktor/frontend-core/sessions/model-selection/runner-model-availability";
import { useDraftModelSelectionState } from "@openducktor/frontend-core/sessions/model-selection/use-draft-model-selection";
import { useModelSelectionActions } from "@openducktor/frontend-core/sessions/model-selection/use-model-selection-actions";
import { useSpeedControl } from "@openducktor/frontend-core/sessions/model-selection/use-speed-control";
import {
  type SessionPromptInput,
  useSessionPromptInput,
} from "@openducktor/frontend-core/sessions/composer/prompt-input/use-session-prompt-input";
import { availableDefaultSessionSelectionFor } from "@openducktor/frontend-core/sessions/session-start-selection";
import {
  inactiveRuntimeReadinessTarget,
  runtimeReadinessTargetForRuntime,
} from "@openducktor/frontend-core/lib/runtime-readiness";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { useStableAgentSessionIdentity } from "@openducktor/frontend-core/lib/use-stable-agent-session-identity";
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
import { buildAgentStudioModelPickerRuntimes } from "./agent-studio-composer-model-picker";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { RepoSettingsInput } from "@/types/state-slices";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import type { AgentStudioSelectedSessionState } from "../selected-session/selected-session-state";
import type { WorkflowRoleId as AgentRole } from "@openducktor/workflows";
import { newTaskChatKey } from "@openducktor/frontend-core/sessions/composer/agent-studio-chat-draft";
import {
  chooseNextSessionModel,
  useNextSessionModel,
} from "@openducktor/frontend-core/sessions/startup/use-chat-start";

type UseAgentStudioChatComposerArgs = {
  sideChats?: import("@openducktor/frontend-core/sessions/side-chats").SideChatScope | undefined;
  activeWorkspaceId?: string | null | undefined;
  workspaceCheckout: WorkspaceCheckoutRef | null;
  selectedSession: AgentStudioSelectedSessionState;
  taskId: string;
  role: AgentRole | null;
  reusablePrompts: ReusablePrompt[];
  repoSettings: RepoSettingsInput | null;
  updateAgentSessionModel: (
    session: AgentSessionIdentity,
    selection: AgentModelSelection | null,
  ) => Promise<void>;
  favoriteState: ModelPickerFavoriteState;
};

type AgentStudioChatComposerState = {
  runtimeReadiness: RuntimeReadiness;
  speedBlockedReason: string | null;
  selectionForNewSession: AgentModelSelection | null;
  isSelectionCatalogLoading: boolean;
  promptInput: SessionPromptInput;
  modelControls: ComposerModelControls;
  selectedSessionContextUsage: AgentStudioContextUsage;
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

/** The session or the draft whose speed choice the control shows. */
const speedTargetKey = (
  identity: AgentSessionIdentity | null,
  workspaceId: string | null,
  role: AgentRole | null,
): string => (identity ? agentSessionIdentityKey(identity) : `${workspaceId}|${role}`);

const resolveComposerCatalogView = (
  hasSessionTarget: boolean,
  selectedRuntimeKind: RuntimeKind | null,
  selectedComposerProfileId: RuntimeProfileId | null,
  repoModelPickerResources: readonly RuntimeModelCatalogQueryResource[],
  isSessionModelCatalogLoading: boolean,
) => {
  if (hasSessionTarget) {
    return { composerCatalog: null, isSelectionCatalogLoading: isSessionModelCatalogLoading };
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
    isSelectionCatalogLoading: resource?.isLoading ?? false,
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

/** The model of a chat without a session. */
function useNewChatModel({
  chatKey,
  ...draft
}: Parameters<typeof useDraftModelSelectionState>[0] & { chatKey: string }) {
  const connection = useClientConnection();
  const { draftSelection, explicitDraftSelection, explicitDraftRunnerId, applyDraftSelection } =
    useDraftModelSelectionState(draft);
  // The connection keeps the choice during a start, so it stays when the user leaves the page.
  const startModel = useNextSessionModel(chatKey);
  return {
    draftSelection: startModel ?? draftSelection,
    explicitDraftSelection: startModel ?? explicitDraftSelection,
    explicitDraftRunnerId: startModel ? null : explicitDraftRunnerId,
    applyDraftSelection: useCallback(
      (selection: AgentModelSelection | null): void => {
        const startsSession = connection.chatStarts.get(chatKey) !== null;
        if (selection && startsSession && !chooseNextSessionModel(connection, chatKey, selection))
          return;
        applyDraftSelection(selection);
      },
      [applyDraftSelection, chatKey, connection],
    ),
  };
}

/** The prompt input of the selected session, or of the repository before a session starts. */
function useTaskPromptInput({
  workspaceCheckout,
  selectedSession: { identity, worktreeUnavailable },
  runtimeKind,
  runtimeProfileId,
  runtimeReadinessState,
  reusablePrompts,
  sideChats,
}: Pick<
  UseAgentStudioChatComposerArgs,
  "workspaceCheckout" | "selectedSession" | "reusablePrompts" | "sideChats"
> & {
  runtimeKind: RuntimeKind | null;
  runtimeProfileId: RuntimeProfileId | null | undefined;
  runtimeReadinessState: RuntimeReadiness["state"];
}): SessionPromptInput {
  return useSessionPromptInput({
    checkout: workspaceCheckout,
    enabled: !worktreeUnavailable,
    runtimeKind: identity || workspaceCheckout ? runtimeKind : null,
    // The default profile of a runtime has the name of the runtime, and its catalog reads omit it.
    runtimeProfileId: runtimeProfileId === runtimeKind ? undefined : runtimeProfileId,
    workingDirectory: identity?.workingDirectory ?? workspaceCheckout?.repoPath ?? "",
    identity,
    runtimeReadinessState,
    reusablePrompts,
    // The first message of a task session starts it without a goal.
    offersGoal: identity !== null,
    sideChats,
  });
}

function resolveSelectedComposerProfileId(
  selectedRuntimeKind: RuntimeKind | null,
  explicitDraftSelection: AgentModelSelection | null,
  defaultSelection: AgentModelSelection | null,
): RuntimeProfileId | null {
  if (!selectedRuntimeKind) return null;
  let requested: RuntimeProfileId | undefined;
  if (explicitDraftSelection?.runtimeKind === selectedRuntimeKind) {
    requested = explicitDraftSelection.runtimeProfileId;
  } else if (defaultSelection?.runtimeKind === selectedRuntimeKind) {
    requested = defaultSelection.runtimeProfileId;
  }
  return resolveRuntimeProfileId(selectedRuntimeKind, requested);
}

function shouldValidateDraftOnRunner(
  hasSessionTarget: boolean,
  explicitDraftSelection: AgentModelSelection | null,
  explicitDraftRunnerId: string | null,
  runnerId: string | undefined,
): boolean {
  return (
    !hasSessionTarget &&
    explicitDraftSelection !== null &&
    explicitDraftRunnerId !== null &&
    runnerId !== undefined &&
    explicitDraftRunnerId !== runnerId
  );
}

export function useAgentStudioChatComposer({
  sideChats,
  activeWorkspaceId,
  workspaceCheckout,
  selectedSession,
  taskId,
  role,
  reusablePrompts,
  repoSettings,
  updateAgentSessionModel,
  favoriteState,
}: UseAgentStudioChatComposerArgs): AgentStudioChatComposerState {
  const { feedback } = useClientConnection();
  const { runnerId, workspaceId, contextKey, profiles, runtimes } = useComposerMachine(
    workspaceCheckout,
    selectedSession,
  );
  const {
    availableRuntimeDefinitions,
    allRuntimeDefinitions,
    loadRepoRuntimeCatalog: loadRuntimeCatalog,
  } = runtimes;
  const queryClient = useQueryClient();
  const [isModelPickerOpen, setIsModelPickerOpen] = useState(false);
  const loadedSession = selectedSession.loadedSession;
  const selectedSessionIdentity = selectedSession.identity;
  const selectedSessionModel = selectedSession.selectedModel;
  const sessionModelCatalog = selectedSession.runtimeData.modelCatalog;
  const isSessionModelCatalogLoading = selectedSession.runtimeData.isLoadingModelCatalog;
  const loadedSessionIdentity = useStableAgentSessionIdentity(loadedSession);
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
  const { draftSelection, explicitDraftSelection, explicitDraftRunnerId, applyDraftSelection } =
    useNewChatModel({
      contextKey: activeWorkspaceId ?? workspaceId,
      runnerId,
      defaultSelection,
      isDefaultSelectionReady: repoSettings !== null,
      selectionKey: JSON.stringify(role),
      chatKey: newTaskChatKey(workspaceId, taskId, role),
    });
  const selectedRuntimeKind = role
    ? resolveChatComposerSelectedRuntimeKind({
        selectedSessionModel,
        draftSelection,
        defaultSelection,
        runtimeDefinitions: availableRuntimeDefinitions,
      })
    : null;
  const sessionRuntimeKind = selectedSessionIdentity?.runtimeKind;
  const selectedTargetRuntimeKind = sessionRuntimeKind ?? selectedRuntimeKind;
  const selectedSessionProfileId = selectedSession.runtimeProfileId;
  const selectedComposerProfileId = resolveSelectedComposerProfileId(
    selectedRuntimeKind,
    explicitDraftSelection,
    defaultSelection,
  );
  const selectedTargetProfileId = hasSessionTarget
    ? selectedSessionProfileId
    : selectedComposerProfileId;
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
  const promptInput = useTaskPromptInput({
    workspaceCheckout,
    selectedSession,
    runtimeKind: selectedTargetRuntimeKind,
    runtimeProfileId: selectedTargetProfileId,
    runtimeReadinessState,
    reusablePrompts,
    sideChats,
  });
  const { refreshCatalogIfStale } = promptInput;
  const modelPickerRuntimeDefinitions = useMemo(
    () =>
      listModelPickerRuntimes(
        hasSessionTarget,
        availableRuntimeDefinitions,
        allRuntimeDefinitions,
        sessionRuntimeKind,
      ),
    [allRuntimeDefinitions, availableRuntimeDefinitions, hasSessionTarget, sessionRuntimeKind],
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
  const { composerCatalog, isSelectionCatalogLoading } = resolveComposerCatalogView(
    hasSessionTarget,
    selectedRuntimeKind,
    selectedComposerProfileId,
    repoModelPickerResources,
    isSessionModelCatalogLoading,
  );
  const needsDraftRunnerValidation = shouldValidateDraftOnRunner(
    hasSessionTarget,
    explicitDraftSelection,
    explicitDraftRunnerId,
    runnerId,
  );
  const clearDraftSelection = useCallback(() => {
    applyDraftSelection(null);
  }, [applyDraftSelection]);
  const draftRunnerValidation = useRunnerModelValidation({
    active: needsDraftRunnerValidation,
    selection: explicitDraftSelection,
    isOnline: workspaceCheckout !== null,
    runtime: runtimes,
    runtimeProfiles: modelPickerProfiles,
    catalogResources: repoModelPickerResources,
    onAvailable: applyDraftSelection,
    onUnavailable: clearDraftSelection,
  });
  const effectiveExplicitDraftSelection = draftRunnerValidation.effectiveSelection;
  const effectiveSelectionCatalogLoading =
    isSelectionCatalogLoading || draftRunnerValidation.isValidating;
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
              draftSelection: effectiveExplicitDraftSelection,
            },
        defaultSelection,
      }),
    [
      composerCatalog,
      effectiveExplicitDraftSelection,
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
    explicitDraftSelection: effectiveExplicitDraftSelection,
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
  // The catalog query stays enabled while the composer is mounted, so refresh the cached catalog
  // when the picker opens and the entry is stale.
  const handleModelPickerOpenChange = useCallback(
    (open: boolean) => {
      setIsModelPickerOpen(open);
      if (open) refreshCatalogIfStale();
    },
    [refreshCatalogIfStale],
  );
  // The chat model memoizes the composer on this object.
  const modelPicker = useMemo<ComposerModelControls["modelPicker"]>(
    () => ({
      runnerId: runnerId ?? null,
      runtimes: modelPickerRuntimes,
      value: buildModelPickerValue(selectedModelSelection, selectedSessionProfileId),
      selectionPolicy: buildModelPickerSelectionPolicy(
        sessionRuntimeKind,
        selectedSessionProfileId,
      ),
      favoriteState,
      onValueChange: handleSelectModelPair,
      onOpenChange: handleModelPickerOpenChange,
    }),
    [
      favoriteState,
      handleModelPickerOpenChange,
      handleSelectModelPair,
      modelPickerRuntimes,
      runnerId,
      selectedModelSelection,
      selectedSessionProfileId,
      sessionRuntimeKind,
    ],
  );

  const speed = useSpeedControl({
    key: speedTargetKey(selectedSessionIdentity, contextKey, role),
    runtimeKind: selectedTargetRuntimeKind,
    catalog: selectionCatalog,
    selection: selectedModelSelection,
    disabled:
      !isRuntimeReady ||
      draftRunnerValidation.isValidating ||
      (hasSessionTarget && loadedSession === null),
    onSelect: handleSelectSpeed,
  });
  const speedBlockedReason = blockedSpeedReason(speed);
  const modelControls = useMemo<ComposerModelControls>(
    () => ({
      selectedModelSelection,
      selectedModelDescriptor: selectedModelEntry,
      speed,
      agentOptions: agentProfileOptions,
      variantOptions,
      modelPicker,
      onSelectAgent: handleSelectAgentProfile,
      onSelectVariant: handleSelectVariant,
    }),
    [
      agentProfileOptions,
      handleSelectAgentProfile,
      handleSelectVariant,
      modelPicker,
      selectedModelEntry,
      selectedModelSelection,
      speed,
      variantOptions,
    ],
  );

  return {
    runtimeReadiness,
    speedBlockedReason,
    selectionForNewSession,
    isSelectionCatalogLoading: effectiveSelectionCatalogLoading,
    promptInput,
    modelControls,
    selectedSessionContextUsage,
  };
}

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
