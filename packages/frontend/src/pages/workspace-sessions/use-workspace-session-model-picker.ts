import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import type { RuntimeKind, RuntimeProfileId } from "@openducktor/contracts";
import type { AgentModelSelection } from "@openducktor/core";
import { useCallback, useMemo } from "react";
import {
  buildModelPickerSelectionPolicy,
  buildModelPickerValue,
  findSelectableCatalogForPickerValue,
  type ModelPickerRuntime,
  type ModelPickerValue,
} from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import { resolveModelSelectionOptions } from "@openducktor/frontend-core/sessions/model-selection/model-selection-options";
import { useModelSelectionActions } from "@openducktor/frontend-core/sessions/model-selection/use-model-selection-actions";
import { useSpeedControl } from "@openducktor/frontend-core/sessions/model-selection/use-speed-control";

import { useRuntimeAvailabilityContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import { useAgentModelFavorites } from "@openducktor/frontend-core/sessions/model-selection/use-agent-model-favorites";
import { useRefreshStaleRuntimeCatalog } from "@openducktor/frontend-core/queries/use-runtime-catalog-query";
import { useWorkspaceSessionCreateModel } from "@openducktor/frontend-core/workspace-sessions/create/use-workspace-session-create-model";
import {
  projectWorkspaceModelResources,
  type SessionModelTarget,
} from "./workspace-session-model-resources";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";

/** The props of the model picker, with the favorites of the host. */
function useModelPickerProps({
  runnerId,
  runtimes,
  selection,
  sessionRuntimeKind,
  sessionRuntimeProfileId,
  blockedReason = null,
  onValueChange,
  onOpenChange,
}: {
  runnerId: string | null;
  runtimes: ModelPickerRuntime[];
  selection: AgentModelSelection | null;
  /** The runtime of an existing session, which the picker cannot change. */
  sessionRuntimeKind: RuntimeKind | undefined;
  sessionRuntimeProfileId?: RuntimeProfileId | undefined;
  /** Why the model cannot change now, such as an offline runner. */
  blockedReason?: string | null;
  onValueChange: (value: ModelPickerValue) => void;
  onOpenChange: () => void;
}) {
  const host = useHostClient();
  const favoriteState = useAgentModelFavorites({
    runnerId,
    saveAgentModelFavorites: host.workspaceUpdateAgentModelFavorites,
  });
  return useMemo(
    () => ({
      runnerId,
      runtimes,
      value: buildModelPickerValue(selection, sessionRuntimeProfileId),
      selectionPolicy: blockedReason
        ? ({ kind: "read_only", reason: blockedReason } as const)
        : buildModelPickerSelectionPolicy(sessionRuntimeKind, sessionRuntimeProfileId),
      favoriteState,
      onValueChange,
      onOpenChange,
    }),
    [
      runnerId,
      runtimes,
      selection,
      sessionRuntimeKind,
      sessionRuntimeProfileId,
      blockedReason,
      favoriteState,
      onValueChange,
      onOpenChange,
    ],
  );
}

/** Attaches host-backed model picker props to an existing create-session model controller. */
export function useCreateModelPickerProps(
  model: ReturnType<typeof useWorkspaceSessionCreateModel>,
  blockedReason: string | null = null,
) {
  const modelPicker = useModelPickerProps({
    runtimes: model.runtimes,
    runnerId: model.runnerId,
    selection: model.selection,
    sessionRuntimeKind: undefined,
    blockedReason,
    onValueChange: model.selectModel,
    onOpenChange: model.onCatalogSelectorOpen,
  });
  return useMemo(() => ({ ...model, modelPicker }), [model, modelPicker]);
}

/** The model picker of a new chat, with the repository Default Model. */
export function useWorkspaceSessionCreateModelPicker(
  checkout: WorkspaceCheckoutRef,
  defaultSelection: AgentModelSelection | null,
  controlled?: {
    selection: AgentModelSelection | null;
    onSelectionChange: (selection: AgentModelSelection | null) => void;
  },
) {
  const model = useWorkspaceSessionCreateModel(checkout, defaultSelection, controlled);
  return useCreateModelPickerProps(model);
}

/** The model picker of a chat, with the model selection policies of its session. */
export function useWorkspaceSessionModelPicker(workspaceId: string, session: SessionModelTarget) {
  const { availableRuntimeDefinitions, allRuntimeDefinitions, loadRepoRuntimeCatalog } =
    useRuntimeAvailabilityContext(session.runtimeRef.runnerId);
  const profiles = useHostRuntimeProfiles(session.runtimeRef.runnerId);
  const liveSession = session.identity != null;
  const selection = session.selection;
  const projected = useMemo(
    () =>
      projectWorkspaceModelResources(
        allRuntimeDefinitions,
        availableRuntimeDefinitions,
        session,
        profiles,
      ),
    [allRuntimeDefinitions, availableRuntimeDefinitions, profiles, session],
  );
  const {
    catalog,
    runtimes,
    runtimeKind,
    sessionRuntimeKind,
    sessionRuntimeProfileId,
    supportsProfiles,
  } = projected;
  const actions = useModelSelectionActions({
    loadedSessionIdentity: session.identity,
    loadedSessionProfileId: sessionRuntimeProfileId,
    updateAgentSessionModel: session.update,
    applyDraftSelection: session.updateDraft,
    selectedModelSelection: selection,
    selectionCatalog: catalog,
    selectedRuntimeKind: runtimeKind,
  });
  const options = useMemo(
    () =>
      resolveModelSelectionOptions({
        liveSession,
        selectionCatalog: catalog,
        selectedModelSelection: selection,
      }),
    [liveSession, catalog, selection],
  );
  const { handleSelectModelPair, handleSelectSpeed } = actions;
  const identity = session.identity;
  const speed = useSpeedControl({
    key: identity?.externalSessionId ?? workspaceId,
    runtimeKind,
    catalog,
    selection,
    disabled: false,
    onSelect: handleSelectSpeed,
  });
  const onValueChange = useCallback(
    (value: ModelPickerValue) => {
      const catalog = findSelectableCatalogForPickerValue(runtimes, value);
      if (catalog) handleSelectModelPair(value, catalog);
    },
    [runtimes, handleSelectModelPair],
  );
  const refreshRuntimeCatalog = useRefreshStaleRuntimeCatalog(loadRepoRuntimeCatalog);
  const runtimeRef = session.runtimeRef;
  const onCatalogSelectorOpen = useCallback(
    () => refreshRuntimeCatalog(runtimeRef),
    [refreshRuntimeCatalog, runtimeRef],
  );
  const modelPicker = useModelPickerProps({
    runnerId: session.runtimeRef.runnerId,
    runtimes,
    selection,
    sessionRuntimeKind,
    sessionRuntimeProfileId,
    onValueChange,
    onOpenChange: onCatalogSelectorOpen,
  });
  return {
    selection,
    catalog,
    supportsProfiles,
    ...options,
    ...actions,
    modelPicker,
    speed,
    onCatalogSelectorOpen,
  };
}
