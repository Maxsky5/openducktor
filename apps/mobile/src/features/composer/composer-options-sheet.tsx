import { useWorkspaceCheckout } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import type { RuntimeProfileId } from "@openducktor/contracts";
import { useRuntimeAvailabilityContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import {
  formatRuntimeHandoffLabels,
  formatRuntimeProfileLabel,
  type RuntimeProfileDescriptorLike,
} from "@openducktor/frontend-core/lib/runtime-profile-labels";
import { useStableAgentSessionIdentity } from "@openducktor/frontend-core/lib/use-stable-agent-session-identity";
import { useRefreshStaleRuntimeCatalog } from "@openducktor/frontend-core/queries/use-runtime-catalog-query";
import { useRuntimeModelCatalogQuery } from "@openducktor/frontend-core/queries/use-runtime-model-catalogs";
import type { RuntimeCatalogRef } from "@openducktor/frontend-core/queries/runtime-catalog";
import {
  buildModelPickerRuntimeEntry,
  type ModelPickerRuntime,
  type ModelPickerValue,
  selectableModelPickerCatalog,
  toModelPickerCatalogResource,
} from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import { resolveModelSelectionOptions } from "@openducktor/frontend-core/sessions/model-selection/model-selection-options";
import { useModelSelectionActions } from "@openducktor/frontend-core/sessions/model-selection/use-model-selection-actions";
import { useSpeedControl } from "@openducktor/frontend-core/sessions/model-selection/use-speed-control";
import {
  useAgentOperationsContext,
  useHostRuntimeProfiles,
} from "@openducktor/frontend-core/sessions/session-contexts";
import type {
  AgentSessionIdentity,
  AgentSessionState,
} from "@openducktor/frontend-core/types/agent-orchestrator";
import { useLocalSearchParams } from "expo-router";
import { type ReactElement, useCallback, useMemo, useState } from "react";
import { useHandoffModelSelection } from "@openducktor/frontend-core/sessions/send/runtime-handoff";
import { type WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AgentStudioWorkspaceScope } from "@openducktor/frontend-core/app-state/providers/agent-studio-state-provider";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { readSessionRoute } from "@/features/session/session-route";
import { useSessionSelector } from "@/features/session/use-session-selector";
import { useCommandGate } from "@/host-session/active-session-context";
import { SheetScreen } from "@/navigation/sheet-screen";
import { EffortField, ModelField, SpeedField } from "@/features/model-picker/model-field";
import { effortPlaceholder, modelSummary } from "@/features/model-picker/model-field-model";
import { FormBody, FormField, MenuSelect } from "@/ui/form-rows";
import { useModelFavorites } from "@/features/model-picker/use-model-favorites";
import { EmptyState } from "@/ui/states";
import { ModalLoadingContent } from "@/ui/modal-loading-content";
import { Callout } from "@/ui/callout";

const TITLE = "Message options";
const NO_RUNTIMES: readonly ModelPickerRuntime[] = [];

/**
 * The agent, model, effort, and speed of an open session, as the desktop composer controls in a
 * sheet. Each choice applies at once, so the sheet closes with Done.
 */
export function ComposerOptionsSheet(): ReactElement {
  const route = readSessionRoute(useLocalSearchParams());
  const { workspaces } = useMobileWorkspaces();
  const workspace = route.ok
    ? workspaces.find((entry) => entry.workspaceId === route.route.workspaceId)
    : undefined;
  const checkout = useWorkspaceCheckout(workspace, route.ok ? route.route.identity.runnerId : null);
  if (!route.ok) {
    return (
      <SheetScreen title={TITLE} closeLabel="Done" draggable>
        <EmptyState icon="link-off" title="Incomplete session link" message={route.message} />
      </SheetScreen>
    );
  }
  if (!workspace) {
    return (
      <SheetScreen title={TITLE} closeLabel="Done" draggable>
        <EmptyState
          icon="link-off"
          title="Session not open"
          message="Open the session again, then open its message options."
        />
      </SheetScreen>
    );
  }
  return (
    <SheetScreen title={TITLE} closeLabel="Done" draggable>
      <AgentStudioWorkspaceScope workspaceId={workspace.workspaceId}>
        <SessionOptions
          workspaceId={workspace.workspaceId}
          checkout={checkout}
          identity={route.route.identity}
          readOnly={route.route.readOnly}
        />
      </AgentStudioWorkspaceScope>
    </SheetScreen>
  );
}

type OptionsFacts = {
  present: boolean;
  delegated: boolean;
  selectedModel: AgentSessionState["selectedModel"];
  runtimeProfileId: RuntimeProfileId | undefined;
};

const ABSENT: OptionsFacts = Object.freeze({
  present: false,
  delegated: false,
  selectedModel: null,
  runtimeProfileId: undefined,
});

const selectOptionsFacts = (session: AgentSessionState | null): OptionsFacts =>
  session
    ? {
        present: true,
        delegated: session.delegated === true,
        selectedModel: session.selectedModel,
        runtimeProfileId: session.runtimeProfileId,
      }
    : ABSENT;

const noDraftSelection = (): void => {};

function useSessionModelField({
  checkout,
  identity,
  runtimeProfileId,
  profiles,
  readOnly,
  runtime,
  selection,
  refreshCatalog,
  handleSelectModelPair,
}: {
  checkout: WorkspaceCheckoutRef | null;
  identity: AgentSessionIdentity;
  runtimeProfileId: RuntimeProfileId | undefined;
  profiles: readonly RuntimeProfileDescriptorLike[];
  readOnly: boolean;
  runtime: ModelPickerRuntime | null;
  selection: OptionsFacts["selectedModel"];
  refreshCatalog: () => void;
  handleSelectModelPair: ReturnType<typeof useModelSelectionActions>["handleSelectModelPair"];
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const runtimeKind = identity.runtimeKind;
  const sourceRuntimes = useMemo(() => (runtime ? [runtime] : NO_RUNTIMES), [runtime]);
  const selectCurrentRuntime = useCallback(
    (value: ModelPickerValue) => {
      const target = selectableModelPickerCatalog(runtime?.resource);
      if (target) handleSelectModelPair(value, target);
    },
    [handleSelectModelPair, runtime],
  );
  const modelSelection = useHandoffModelSelection({
    checkout,
    identity: readOnly ? null : identity,
    runtimeProfileId: runtimeProfileId ?? selection?.runtimeProfileId,
    open: pickerOpen,
    sourceRuntimes,
    onSelectCurrentRuntime: selectCurrentRuntime,
  });

  const handoffLabels = modelSelection.handoffSelection
    ? formatRuntimeHandoffLabels({
        fromKind: runtimeKind,
        fromProfileId: modelSelection.sourceProfileId,
        toKind: modelSelection.handoffSelection.model.runtimeKind,
        toProfileId: modelSelection.handoffSelection.model.runtimeProfileId,
        profiles,
      })
    : null;
  const runtimeLabel = handoffLabels
    ? handoffLabels.compactSourceLabel
    : formatRuntimeProfileLabel({
        runtimeKind,
        runtimeProfileId: runtimeProfileId ?? selection?.runtimeProfileId,
        profiles,
      }).label;
  const targetLabel = handoffLabels?.compactDestinationLabel ?? null;
  return {
    runtimes: modelSelection.runtimes,
    fallbackRuntimeKind: runtimeKind,
    handoffPending: modelSelection.handoffPending,
    selection: modelSelection.handoffSelection?.model ?? selection,
    hint:
      modelSelection.handoffPending && targetLabel
        ? `${runtimeLabel} to ${targetLabel}. Sending can share earlier messages and some chat activity.`
        : `Runtime: ${runtimeLabel}`,
    onOpen: () => {
      setPickerOpen(true);
      refreshCatalog();
    },
    onChoose: modelSelection.selectValue,
  };
}

function SessionOptions({
  workspaceId,
  checkout,
  identity: routeIdentity,
  readOnly,
}: {
  workspaceId: string;
  checkout: WorkspaceCheckoutRef | null;
  identity: AgentSessionIdentity;
  readOnly: boolean;
}): ReactElement {
  const identity = useStableAgentSessionIdentity(routeIdentity);
  const gate = useCommandGate();
  const hostProfiles = useHostRuntimeProfiles(routeIdentity.runnerId);
  const { allRuntimeDefinitions, loadRepoRuntimeCatalog } = useRuntimeAvailabilityContext(
    routeIdentity.runnerId,
  );
  const { updateAgentSessionModel } = useAgentOperationsContext();
  const facts = useSessionSelector(identity, selectOptionsFacts);
  const { favorites } = useModelFavorites(routeIdentity.runnerId);
  const runtimeKind = routeIdentity.runtimeKind;
  const sessionProfileId = facts.runtimeProfileId ?? facts.selectedModel?.runtimeProfileId;
  const runtimeRef = useMemo<RuntimeCatalogRef>(() => {
    const ref: RuntimeCatalogRef = {
      runnerId: routeIdentity.runnerId,
      workspaceId,
      runtimeKind,
      workingDirectory: routeIdentity.workingDirectory,
    };
    if (sessionProfileId) {
      ref.runtimeProfileId = sessionProfileId;
    }
    return ref;
  }, [
    routeIdentity.runnerId,
    routeIdentity.workingDirectory,
    runtimeKind,
    sessionProfileId,
    workspaceId,
  ]);
  const catalogQuery = useRuntimeModelCatalogQuery({
    runtimeRef,
    loadRuntimeCatalog: loadRepoRuntimeCatalog,
  });
  const catalog = catalogQuery.catalog;
  // The catalog stays cached while the session is open, so the picker reads it again when it
  // opens and the cache is stale, as on desktop.
  const refreshStaleCatalog = useRefreshStaleRuntimeCatalog(loadRepoRuntimeCatalog);
  const refreshCatalog = useCallback(
    () => refreshStaleCatalog(runtimeRef),
    [refreshStaleCatalog, runtimeRef],
  );
  const actions = useModelSelectionActions({
    loadedSessionIdentity: identity,
    loadedSessionProfileId: sessionProfileId,
    updateAgentSessionModel,
    applyDraftSelection: noDraftSelection,
    selectedModelSelection: facts.selectedModel,
    selectionCatalog: catalog,
    selectedRuntimeKind: runtimeKind,
  });
  const selection = facts.selectedModel;
  const descriptor =
    allRuntimeDefinitions.find((definition) => definition.kind === runtimeKind) ?? null;
  const options = resolveModelSelectionOptions({
    liveSession: true,
    selectionCatalog: catalog,
    selectedModelSelection: selection,
  });
  const disabled = !gate.open;
  const speed = useSpeedControl({
    key: routeIdentity.externalSessionId,
    runtimeKind,
    catalog,
    selection,
    disabled,
    onSelect: actions.handleSelectSpeed,
  });
  const { retry } = catalogQuery;
  const runtime = useMemo((): ModelPickerRuntime | null => {
    if (!descriptor) return null;
    return buildModelPickerRuntimeEntry({
      descriptor,
      runtimeProfileId: sessionProfileId,
      profiles: hostProfiles,
      isEnabledForFavorites: true,
      resource: toModelPickerCatalogResource({
        catalog,
        isLoading: catalogQuery.isLoading,
        error: catalogQuery.error,
        isAvailable: true,
        unavailableReason: "The model catalog of this session is not available.",
        retry,
      }),
    });
  }, [
    catalog,
    catalogQuery.error,
    catalogQuery.isLoading,
    descriptor,
    hostProfiles,
    retry,
    sessionProfileId,
  ]);
  const { handoffPending, ...modelField } = useSessionModelField({
    checkout,
    identity: routeIdentity,
    runtimeProfileId: sessionProfileId,
    profiles: hostProfiles,
    readOnly,
    runtime,
    selection,
    refreshCatalog,
    handleSelectModelPair: actions.handleSelectModelPair,
  });
  const supportsProfiles =
    !facts.delegated && descriptor?.capabilities.optionalSurfaces.supportsProfiles;

  const modelName = modelSummary(runtime ? [runtime] : NO_RUNTIMES, selection, runtimeKind).title;
  const profiles = options.agentProfileOptions;
  // A live session that cannot change its profile disables every profile with the same reason.
  const profileHint = profiles.every((option) => option.disabled === true)
    ? (profiles[0]?.description ?? null)
    : null;

  return (
    <ModalLoadingContent loading={!facts.present} label="Loading model options…">
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content}>
        {disabled ? (
          <View style={styles.notice}>
            <Callout
              tone="warning"
              title="Not connected"
              message="Reconnect to the host to change the message options."
            />
          </View>
        ) : null}
        <FormBody>
          {!handoffPending && supportsProfiles && profiles.length > 0 ? (
            <FormField label="Agent" hint={profileHint}>
              <MenuSelect
                title="Agent"
                icon="bot"
                choices={profiles}
                selected={selection?.profileId}
                placeholder="Agent"
                disabled={disabled}
                onSelect={actions.handleSelectAgentProfile}
              />
            </FormField>
          ) : null}
          <ModelField
            runnerId={routeIdentity.runnerId}
            {...modelField}
            favorites={favorites}
            placeholder={catalogQuery.isLoading ? "Loading models…" : "Model"}
            disabled={disabled}
            pickerDisabled={disabled}
          />
          {handoffPending ? null : (
            <>
              <EffortField
                effort={{
                  options: options.variantOptions,
                  value: selection?.variant,
                  placeholder: effortPlaceholder({
                    loading: catalogQuery.isLoading,
                    hasModel: selection !== null,
                  }),
                  caption: modelName ?? "Effort",
                  disabled,
                  onSelect: actions.handleSelectVariant,
                }}
              />
              <SpeedField
                key={speed?.key}
                control={speed}
                caption={modelName ?? "Speed"}
                disabled={disabled}
              />
            </>
          )}
        </FormBody>
      </ScrollView>
    </ModalLoadingContent>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { paddingBottom: theme.space.xxxl },
  notice: { paddingHorizontal: theme.layout.screenPadding, paddingTop: theme.space.lg },
}));
