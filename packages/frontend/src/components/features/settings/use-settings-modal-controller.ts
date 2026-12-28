import { REMOTE_MODEL_SELECTION_CAPABILITY } from "@openducktor/contracts";
import { useHostCapability } from "@openducktor/frontend-core/connection/use-host-capability";
import { useIsMutating } from "@tanstack/react-query";
import { checkoutMutationKey } from "@openducktor/frontend-core/workspaces/checkout-setup";
import {
  checkoutForRunner,
  jsonValuesEqual,
  type GitBranch,
  type GitProviderConfig,
  type GitProviderRepository,
  type SettingsRepoConfig,
  type RuntimeDescriptor,
  type RuntimeKind,
  type RuntimeProfileId,
  type SettingsSnapshot,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { useRunnerSelection, type RunnerChoice } from "@openducktor/frontend-core/queries/runners";
import { useWorkflowSettings } from "@openducktor/frontend-core/queries/workflow-settings";
import { validateOpenCodePermissions } from "./opencode-permission-validation";
import type { AgentModelCatalog } from "@openducktor/core";
import { useWorkspaceCheckout } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import { type WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useCallback, useMemo, useState } from "react";
import { useStableCallback } from "@/lib/use-stable-callback";
import type { RuntimeImpactReviewState } from "@/components/features/runtimes/runtime-impact-review";
import type { ModelPickerFavoriteState } from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import { getAvailableRuntimeDefinitions } from "@openducktor/frontend-core/lib/agent-runtime";
import {
  useRequiredContext,
  useRuntimeAvailabilityContext,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import { WorkspaceStateContext } from "@/state/app-state-contexts";
import type { RuntimeExecutableValidationState } from "@openducktor/frontend-core/queries/use-runtime-executable-validation";
import { useAgentModelFavorites } from "@openducktor/frontend-core/sessions/model-selection/use-agent-model-favorites";
import {
  validateCustomAgentRoleDrafts,
  type CustomAgentRoleValidationState,
} from "@/state/read-models/custom-agent-role-settings";
import type { RuntimeModelCatalogQueryResource } from "@openducktor/frontend-core/queries/use-runtime-model-catalogs";
import type { SettingsSectionId } from "./settings-modal-constants";
import type { PromptValidationState } from "./settings-modal-controller.types";
import type { PromptValidationErrors } from "./settings-prompt-layers";
import type { SettingsWorkspaceSelectionPolicy } from "./settings-workspace-selection";
import { useSettingsModalBranchesState } from "./use-settings-modal-branches-state";
import type { ProfileModelSelection } from "./settings-runtime-models";
import { useSettingsModalCatalogState } from "./use-settings-modal-catalog-state";
import { useSettingsModalClaudePolicy } from "./use-settings-modal-claude-policy";
import {
  type RuntimeProfilesControllerSlice,
  useCodexDangerState,
  useGitProviderValidation,
  useRuntimeProfileSecretsState,
  useRuntimeState,
  useWorkspacePolicy,
} from "./use-settings-modal-controller-helpers";
import { useSettingsModalDirtyDraftActions } from "./use-settings-modal-dirty-draft-actions";
import { useSettingsModalDirtyState } from "./use-settings-modal-dirty-state";
import {
  createRepoConfigActions,
  type SettingsModalDraftActions,
  useSettingsModalDraftActions,
} from "./use-settings-modal-draft-actions";
import {
  type SelectedRepositorySharing,
  useRepositorySharing,
} from "./repository-sharing/use-repository-sharing";
import { countCopyPathErrors } from "./settings-repository-copy-paths";
import { useSettingsModalPromptValidation } from "./use-settings-modal-prompt-validation";
import { useSettingsModalRepositoryActions } from "./use-settings-modal-repository-actions";
import type { ReusablePromptValidationState } from "./use-settings-modal-reusable-prompt-validation";
import { useSettingsModalReusablePromptValidation } from "./use-settings-modal-reusable-prompt-validation";
import type { RuntimeAvailabilityValidationState } from "./use-settings-modal-runtime-validation";
import { useSettingsModalSaveOrchestration } from "./use-settings-modal-save-orchestration";
import { useSettingsModalSnapshotState } from "./use-settings-modal-snapshot-state";
import { useSettingsRuntimeExecutableSetup } from "./use-settings-runtime-executable-setup";

export type SettingsModalController = SettingsModalDraftActions & {
  machine: RunnerChoice;
  machineDirty: boolean;
  chooseMachine: (id: string) => void;
  customAgentRoleValidationState: CustomAgentRoleValidationState;
  isLoadingSettings: boolean;
  isLoadingRuntimeDefinitions: boolean;
  isLoadingRuntimeExecutables: boolean;
  isCheckingRuntimeExecutables: boolean;
  isLoadingCatalog: boolean;
  isSaving: boolean;
  runtimeReview: RuntimeImpactReviewState | null;
  confirmRuntimeReview: () => void;
  cancelRuntimeReview: () => void;
  runtimeProfiles: RuntimeProfilesControllerSlice;
  settingsError: string | null;
  runtimeDefinitionsError: string | null;
  runtimeExecutablesError: string | null;
  runtimeDiscoveryError: string | null;
  runtimeExecutableValidation: RuntimeExecutableValidationState;
  saveError: string | null;
  savedSettings: SettingsSnapshot | null;
  snapshotDraft: SettingsSnapshot | null;
  runtimeDefinitions: RuntimeDescriptor[];
  availableRuntimeDefinitions: RuntimeDescriptor[];
  getCatalogForRuntime: (
    runtimeKind: RuntimeKind,
    runtimeProfileId?: RuntimeProfileId,
  ) => AgentModelCatalog | null;
  getCatalogErrorForRuntime: (
    runtimeKind: RuntimeKind,
    runtimeProfileId?: RuntimeProfileId,
  ) => string | null;
  isCatalogLoadingForRuntime: (
    runtimeKind: RuntimeKind,
    runtimeProfileId?: RuntimeProfileId,
  ) => boolean;
  catalogResources: RuntimeModelCatalogQueryResource[];
  modelSelection: ProfileModelSelection | undefined;
  favoriteState: ModelPickerFavoriteState;
  workspaces: WorkspaceRecord[];
  workspaceIds: string[];
  selectedWorkspaceId: string | null;
  /** The selected repository as its sections show it: a setting in the repository has its repository value. */
  selectedRepoConfig: SettingsRepoConfig | null;
  /** The shared files of the selected repository. Null on a host without them. */
  repositorySharing: SelectedRepositorySharing | null;
  /** The provider that the draft of the selected repository started from. */
  savedSelectedRepoGitProvider: GitProviderConfig | null;
  requiredWorkspaceSelectionUnresolved: boolean;
  requiredWorkspaceId: string | null;
  selectedWorkspace: WorkspaceRecord | null;
  /** The checkout of the selected workspace, or null when it has none on this computer. */
  selectedCheckout: WorkspaceCheckoutRef | null;
  selectedRepoDefaultWorktreeBasePath: string | null;
  selectedRepoEffectiveWorktreeBasePath: string | null;
  selectedRepoBranches: GitBranch[];
  isLoadingSelectedRepoBranches: boolean;
  selectedRepoBranchesError: string | null;
  promptValidationState: PromptValidationState;
  openCodePermissionErrorCount: number;
  /** The invalid paths of Files copied to worktrees in every repository. */
  worktreeCopyPathErrorCount: number;
  hasPromptValidationErrors: boolean;
  selectedRepoPromptValidationErrors: PromptValidationErrors;
  selectedRepoPromptValidationErrorCount: number;
  settingsSectionErrorCountById: Record<SettingsSectionId, number>;
  reusablePromptValidationState: ReusablePromptValidationState;
  hasReusablePromptValidationErrors: boolean;
  runtimeAvailabilityValidationState: RuntimeAvailabilityValidationState;
  hasRuntimeAvailabilityErrors: boolean;
  hasUnacknowledgedCodexDangerousSettings: boolean;
  claudeSettingsSaveError: string | null;
  requiresClaudeDangerAcknowledgement: boolean;
  isClaudeDangerAcknowledged: boolean;
  setClaudeDangerAcknowledged: (value: boolean) => void;
  requiresCodexDangerAcknowledgement: boolean;
  isCodexDangerAcknowledged: boolean;
  selectedRepoModelWarnings: string[];
  setSelectedWorkspaceId: (next: string) => void;
  retrySelectedRepoBranchesLoad: () => void;
  retrySettings: () => void;
  retryRuntimeDefinitions: () => Promise<RuntimeDescriptor[]>;
  checkRuntimeExecutablesAgain: () => Promise<void>;
  detectSelectedRepoGithubRepository: () => Promise<GitProviderRepository | null>;
  setGitProviderValidationErrorCount: (errorCount: number) => void;
  setCodexDangerAcknowledged: (acknowledged: boolean) => void;
  /** The saved Autopilot rules could not load, so the shown rules can be old. */
  savedAutopilotError: string | null;
  submit: () => Promise<boolean>;
  discardDraft: () => void;
  retainDraft: () => void;
};

type UseSettingsModalControllerArgs = {
  open: boolean;
  section: SettingsSectionId;
  workspaceSelectionPolicy?: SettingsWorkspaceSelectionPolicy | undefined;
  onRuntimeAvailabilityError: (runtimeKind: RuntimeKind) => void;
};

const buildControllerValidation = (
  openCodePermissions: ReturnType<typeof validateOpenCodePermissions>,
  gitProvider: {
    errorCount: number;
    invalidWorkspaceIds: string[];
    selectedWorkspaceId: string | null;
  },
  customAgentRolesErrorCount: number,
  worktreeCopyPathErrorCount: number,
  promptValidation: ReturnType<typeof useSettingsModalPromptValidation>,
  reusablePromptsErrorCount: number,
  runtimeRequest: { isPending: boolean; error: string | null },
  runtimeState: ReturnType<typeof useRuntimeState>,
  runtimeProfileValidation: ReturnType<
    typeof useRuntimeProfileSecretsState
  >["runtimeProfileValidation"],
  codexDangerState: ReturnType<typeof useCodexDangerState>,
  claudePolicyState: ReturnType<typeof useSettingsModalClaudePolicy>,
) => ({
  openCodePermissions,
  gitProvider: {
    hasErrors: gitProvider.errorCount > 0,
    errorCount: gitProvider.errorCount,
    invalidWorkspaceIds: gitProvider.invalidWorkspaceIds,
    selectedWorkspaceId: gitProvider.selectedWorkspaceId,
  },
  customAgentRoles: {
    hasErrors: customAgentRolesErrorCount > 0,
    errorCount: customAgentRolesErrorCount,
  },
  worktreeCopyPaths: { errorCount: worktreeCopyPathErrorCount },
  prompt: {
    hasErrors: promptValidation.hasPromptValidationErrors,
    errorCount: promptValidation.promptValidationState.totalErrorCount,
  },
  reusablePrompts: {
    hasErrors: reusablePromptsErrorCount > 0,
    errorCount: reusablePromptsErrorCount,
  },
  runtimeRequest,
  runtimeAvailability: {
    hasErrors: runtimeState.hasRuntimeAvailabilityErrors,
    errorCount: runtimeState.runtimeAvailabilityValidationState.totalErrorCount,
    invalidKind: runtimeState.invalidRuntimeKind,
  },
  runtimeProfiles: {
    hasErrors: runtimeProfileValidation.totalErrorCount > 0,
    errorCount: runtimeProfileValidation.totalErrorCount,
    firstError: runtimeProfileValidation.errors[0] ?? null,
    firstInvalidKind: runtimeProfileValidation.firstInvalidKind,
  },
  hasUnacknowledgedCodexDangerousSettings: codexDangerState.hasUnacknowledgedCodexDangerousSettings,
  claude: {
    error: claudePolicyState.claudeValidationError,
    unacknowledged:
      claudePolicyState.requiresClaudeDangerAcknowledgement &&
      !claudePolicyState.isClaudeDangerAcknowledged,
  },
});

const resolveSelectedWorkspaceContext = (
  runnerId: string | null,
  selectedWorkspaceId: string | null,
  workspaces: WorkspaceRecord[],
  selectedRepoConfig: SettingsSnapshot["workspaces"][string] | null,
  draftBaseline: SettingsSnapshot | null,
) => {
  const selectedWorkspace = selectedWorkspaceId
    ? (workspaces.find((workspace) => workspace.workspaceId === selectedWorkspaceId) ?? null)
    : null;
  const selectedRepoDefaultWorktreeBasePath =
    checkoutForRunner(selectedWorkspace, runnerId)?.defaultWorktreeBasePath ?? null;
  return {
    selectedWorkspace,
    selectedRepoDefaultWorktreeBasePath,
    selectedRepoEffectiveWorktreeBasePath:
      checkoutForRunner(selectedRepoConfig, runnerId)?.worktreeBasePath?.trim() ||
      selectedRepoDefaultWorktreeBasePath,
    savedSelectedRepoGitProvider: selectedWorkspaceId
      ? (draftBaseline?.workspaces[selectedWorkspaceId]?.git.provider ?? null)
      : null,
  };
};

// Only profiles with exclusions need the shared defaults check.
function settingsReads(
  section: SettingsSectionId | null,
  draft: SettingsSnapshot | null,
  checkout: WorkspaceCheckoutRef | null,
  supportsModelSelection: boolean,
) {
  const readFiles = section === "repositories";
  const inspectModelDefaults =
    section === "runtimes" &&
    supportsModelSelection &&
    checkout &&
    draft?.runtimeProfiles?.some((profile) => profile.disabledModels?.length)
      ? Object.values(draft.workspaces).filter((config) =>
          config.checkouts.some((entry) => entry.runnerId === checkout.runnerId && entry.checkout),
        )
      : [];
  return {
    loadCatalog: readFiles || (section === "runtimes" && supportsModelSelection),
    readFiles,
    inspectModelDefaults,
    modelSelection(
      resources: ProfileModelSelection["resources"],
      shared: ProfileModelSelection["snapshot"],
      workspaces: WorkspaceRecord[],
    ): ProfileModelSelection | undefined {
      if (!supportsModelSelection) return undefined;
      return {
        resources,
        hasCheckout: !!checkout,
        snapshot: checkout ? shared : { workspaces: draft?.workspaces ?? {} },
        workspaces,
      };
    },
  };
}

function useSettingsMachine(open: boolean) {
  const { drafts } = useClientConnection();
  const [picked, setPicked] = useState<string | null>(null);
  const checkoutBusy = useIsMutating({ mutationKey: checkoutMutationKey }) > 0;
  const machine = useRunnerSelection(undefined, null, picked ?? drafts.settings.retained?.runnerId);
  const { runnerId } = machine;
  if (open && !picked && runnerId) setPicked(runnerId);
  if (!open && picked) setPicked(null);
  const targetRunnerId =
    machine.ready && machine.list?.runners.length !== 1 ? (runnerId ?? undefined) : undefined;
  return { machine, runnerId, targetRunnerId, checkoutBusy, setPicked };
}

function useSelectedCheckout(workspace: WorkspaceRecord | null, machine: RunnerChoice) {
  const checkout = useWorkspaceCheckout(workspace, machine.runnerId);
  return machine.ready ? checkout : null;
}

function hasCheckoutEdits(draft: SettingsSnapshot | null, before: SettingsSnapshot | null) {
  if (!draft) return false;
  return Object.entries(draft.workspaces).some(
    ([id, repo]) => !jsonValuesEqual(repo.checkouts, before?.workspaces[id]?.checkouts),
  );
}

function useSettingsRuntimePolicies(
  open: boolean,
  loadedSnapshot: SettingsSnapshot | null,
  snapshotDraft: SettingsSnapshot | null,
) {
  const codexDangerState = useCodexDangerState({
    open,
    baseline: loadedSnapshot?.agentRuntimes.codex ?? null,
    draft: snapshotDraft?.agentRuntimes.codex ?? null,
  });
  const claudePolicyState = useSettingsModalClaudePolicy({
    open,
    baseline: loadedSnapshot?.agentRuntimes.claude ?? null,
    draft: snapshotDraft?.agentRuntimes.claude ?? null,
  });
  return { codexDangerState, claudePolicyState };
}

function useMachineTools(
  open: boolean,
  machine: RunnerChoice,
  runtimeDefinitions: RuntimeDescriptor[],
  snapshotDraft: SettingsSnapshot | null,
) {
  const { runnerId } = machine;
  const availableRuntimeDefinitions = useMemo(
    () =>
      snapshotDraft
        ? getAvailableRuntimeDefinitions({
            runtimeDefinitions,
            agentRuntimes: snapshotDraft.agentRuntimes,
            runtimeProfiles: snapshotDraft.runtimeProfiles,
          })
        : [],
    [runtimeDefinitions, snapshotDraft],
  );
  const runtimeExecutableSetup = useSettingsRuntimeExecutableSetup({
    open: open && machine.ready,
    runnerId,
    runtimes: snapshotDraft?.agentRuntimes ?? null,
    profiles: snapshotDraft?.runtimeProfiles,
  });
  const catalogRuntimeKinds = useMemo(
    () => availableRuntimeDefinitions.map((runtime) => runtime.kind),
    [availableRuntimeDefinitions],
  );

  return { availableRuntimeDefinitions, runtimeExecutableSetup, catalogRuntimeKinds };
}

export const useSettingsModalController = ({
  open,
  section,
  workspaceSelectionPolicy,
  onRuntimeAvailabilityError,
}: UseSettingsModalControllerArgs): SettingsModalController => {
  const workflowMetadata = useWorkflowSettings();
  const workspaceState = useRequiredContext(WorkspaceStateContext, "useSettingsModalController");
  const {
    activeWorkspace,
    workspaces,
    detectGithubRepository,
    saveAgentModelFavorites,
    previewSettingsSnapshotRuntime,
    saveSettingsSnapshot,
  } = workspaceState;
  const { machine, runnerId, targetRunnerId, checkoutBusy, setPicked } = useSettingsMachine(open);
  const favoriteState = useAgentModelFavorites({ runnerId, saveAgentModelFavorites });
  const workspacePolicy = useWorkspacePolicy(
    activeWorkspace?.workspaceId ?? null,
    workspaceSelectionPolicy,
  );
  const {
    allRuntimeDefinitions: runtimeDefinitions,
    isLoadingRuntimeDefinitions,
    runtimeDefinitionsError,
    refreshRuntimeDefinitions,
  } = useRuntimeAvailabilityContext(runnerId);

  const snapshotState = useSettingsModalSnapshotState({
    open,
    runnerId,
    targetRunnerId,
    workspaceSelectionPolicy: workspacePolicy,
  });
  const {
    loadedSnapshot,
    draftBaseline,
    unavailableTargetError,
    discardDraft,
    snapshotDraft,
    setSnapshotDraft,
    selectedWorkspaceId,
    setSelectedWorkspaceId,
    workspaceIds,
    selectedRepoConfig,
    isLoadingSettings,
    settingsError,
    retrySettings,
    acknowledgeSave,
    retainDraft,
    requiredWorkspaceSelectionUnresolved,
    requiredWorkspaceId,
  } = snapshotState;

  const {
    gitProviderValidationErrorCount,
    gitProviderInvalidWorkspaceIds,
    setGitProviderValidationErrorCount,
  } = useGitProviderValidation({ loadedSnapshot, snapshotDraft, selectedWorkspaceId });

  const {
    selectedWorkspace,
    selectedRepoDefaultWorktreeBasePath,
    selectedRepoEffectiveWorktreeBasePath,
    savedSelectedRepoGitProvider,
  } = useMemo(
    () =>
      resolveSelectedWorkspaceContext(
        runnerId,
        selectedWorkspaceId,
        workspaces,
        selectedRepoConfig,
        draftBaseline,
      ),
    [draftBaseline, selectedRepoConfig, selectedWorkspaceId, workspaces, runnerId],
  );
  const selectedCheckout = useSelectedCheckout(selectedWorkspace, machine);

  const branchesState = useSettingsModalBranchesState({ open, selectedCheckout });

  const {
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
  } = useRuntimeProfileSecretsState({ open, snapshotDraft, draftBaseline });

  const { availableRuntimeDefinitions, runtimeExecutableSetup, catalogRuntimeKinds } =
    useMachineTools(open, machine, runtimeDefinitions, snapshotDraft);
  const runtimeExecutableValidation = runtimeExecutableSetup.validation;
  const isLoadingRuntimeExecutables = runtimeExecutableSetup.isLoading;
  const runtimeExecutablesError = runtimeExecutableSetup.error;
  const runtimeRequestError = runtimeDefinitionsError ?? runtimeExecutablesError;
  const supportsModelSelection = useHostCapability(REMOTE_MODEL_SELECTION_CAPABILITY);
  const reads = settingsReads(
    open ? section : null,
    snapshotDraft,
    selectedCheckout,
    supportsModelSelection && draftBaseline?.runtimeProfiles !== undefined,
  );
  const catalogState = useSettingsModalCatalogState({
    enabled: reads.loadCatalog,
    selectedCheckout,
    runtimeKinds: catalogRuntimeKinds,
  });

  const promptValidation = useSettingsModalPromptValidation({
    snapshotDraft,
    selectedWorkspaceId,
  });
  const reusablePromptValidationState = useSettingsModalReusablePromptValidation({ snapshotDraft });
  const customAgentRoleValidationState = useMemo(
    () => validateCustomAgentRoleDrafts(snapshotDraft?.customAgentRoles ?? []),
    [snapshotDraft?.customAgentRoles],
  );
  const hasReusablePromptValidationErrors = reusablePromptValidationState.totalErrorCount > 0;
  const runtimeState = useRuntimeState({
    runtimeDefinitions,
    snapshotDraft,
    runtimeExecutableValidation,
    selectedWorkspaceId,
  });
  const { codexDangerState, claudePolicyState } = useSettingsRuntimePolicies(
    open,
    loadedSnapshot,
    snapshotDraft,
  );
  const draftActions = useSettingsModalDraftActions({
    selectedWorkspaceId,
    setSnapshotDraft,
  });
  const sharing = useRepositorySharing({
    open,
    readFiles: reads.readFiles,
    inspectModelDefaults: reads.inspectModelDefaults,
    workspace: selectedCheckout,
    local: selectedRepoConfig,
    updateLocal: draftActions.updateSelectedRepoConfig,
  });
  const worktreeCopyPathErrorCount = countCopyPathErrors(snapshotDraft, sharing.view);
  const { dirtySections } = useSettingsModalDirtyState({
    open,
    baseline: draftBaseline,
    draft: snapshotDraft,
    hasPendingSecrets,
  });

  const settingsSectionErrorCountByIdWithValidation = useMemo(
    () => ({
      ...promptValidation.settingsSectionErrorCountById,
      repositories:
        promptValidation.settingsSectionErrorCountById.repositories +
        gitProviderValidationErrorCount +
        worktreeCopyPathErrorCount,
      runtimes:
        runtimeState.runtimeAvailabilityValidationState.runtimeExecutableErrors.length +
        visibleRuntimeProfileValidation.totalErrorCount,
      "reusable-prompts": reusablePromptValidationState.totalErrorCount,
      "custom-agent-roles": customAgentRoleValidationState.totalErrorCount,
    }),
    [
      customAgentRoleValidationState.totalErrorCount,
      gitProviderValidationErrorCount,
      worktreeCopyPathErrorCount,
      promptValidation.settingsSectionErrorCountById,
      reusablePromptValidationState.totalErrorCount,
      visibleRuntimeProfileValidation.totalErrorCount,
      runtimeState.runtimeAvailabilityValidationState.runtimeExecutableErrors.length,
    ],
  );

  const openCodePermissionErrors = validateOpenCodePermissions(
    snapshotDraft?.agentRuntimes.opencode,
  );
  const saveValidation = buildControllerValidation(
    openCodePermissionErrors,
    {
      errorCount: gitProviderValidationErrorCount,
      invalidWorkspaceIds: gitProviderInvalidWorkspaceIds,
      selectedWorkspaceId,
    },
    customAgentRoleValidationState.totalErrorCount,
    worktreeCopyPathErrorCount,
    promptValidation,
    reusablePromptValidationState.totalErrorCount,
    {
      isPending: isLoadingRuntimeDefinitions || isLoadingRuntimeExecutables,
      error: runtimeRequestError,
    },
    runtimeState,
    runtimeProfileValidation,
    codexDangerState,
    claudePolicyState,
  );
  const machineDirty =
    !!dirtySections.agentRuntimes ||
    sharing.dirty ||
    hasCheckoutEdits(snapshotDraft, draftBaseline);
  const saveOrchestration = useSettingsModalSaveOrchestration({
    runnerId,
    open,
    loadedSnapshot: draftBaseline,
    unavailableTargetError: unavailableTargetError ?? (machineDirty ? machine.reason : null),
    snapshotDraft,
    workspaces,
    pendingSecrets: pendingRuntimeProfileSecrets,
    clearPendingSecrets,
    dirtySections,
    sharedFiles: sharing,
    validation: saveValidation,
    onRuntimeAvailabilityError,
    previewSettingsSnapshotRuntime: (snapshot) =>
      previewSettingsSnapshotRuntime(snapshot, targetRunnerId),
    saveSettingsSnapshot: (snapshot, confirmation) =>
      saveSettingsSnapshot(snapshot, confirmation, targetRunnerId),
    acknowledgeSave,
    retainDraft,
  });
  // The repository sharing rebuilds its update on each draft change. A stable update keeps the
  // repository edit actions stable, so the memoized fields of Settings skip unrelated edits.
  const updateRepoConfig = useStableCallback(sharing.update);
  const routedDraftActions = useMemo(
    () => ({ ...draftActions, ...createRepoConfigActions(updateRepoConfig) }),
    [draftActions, updateRepoConfig],
  );
  const dirtyDraftActions = useSettingsModalDirtyDraftActions({
    clearSaveError: saveOrchestration.clearSaveError,
    draftActions: routedDraftActions,
  });
  const { updateAgentRuntimes, updateSelectedRepoConfig } = dirtyDraftActions;
  const { checkAgain: checkRuntimeExecutables } = runtimeExecutableSetup;
  const checkRuntimeExecutablesAgain = useCallback(
    () => checkRuntimeExecutables(updateAgentRuntimes),
    [checkRuntimeExecutables, updateAgentRuntimes],
  );

  const { detectSelectedRepoGithubRepository } = useSettingsModalRepositoryActions({
    selectedWorkspace: selectedCheckout,
    detectGithubRepository,
    updateSelectedRepoConfig,
  });
  const canSubmitWorkflow = Boolean(workflowMetadata.data && !workflowMetadata.error);
  const supportsRuntimeProfiles = draftBaseline?.runtimeProfiles !== undefined;
  const { updateRuntimeProfiles } = dirtyDraftActions;
  const { profileConfirmEntries, confirmProfileConfirm, cancelProfileConfirm } = saveOrchestration;
  const runtimeProfilesSlice = useMemo<RuntimeProfilesControllerSlice>(
    () => ({
      runnerId,
      draft: runtimeProfilesDraft,
      baseline: baselineRuntimeProfiles,
      supportsRuntimeProfiles,
      pendingSecrets: pendingRuntimeProfileSecrets,
      validation: visibleRuntimeProfileValidation,
      confirmEntries: profileConfirmEntries,
      confirm: confirmProfileConfirm,
      cancelConfirm: cancelProfileConfirm,
      updateProfiles: updateRuntimeProfiles,
      setSecretValue: setRuntimeProfileSecretValue,
      clearSecretDraft: clearRuntimeProfileSecretDraft,
      setActiveIncompleteEnvironmentRow,
    }),
    [
      baselineRuntimeProfiles,
      cancelProfileConfirm,
      clearRuntimeProfileSecretDraft,
      confirmProfileConfirm,
      pendingRuntimeProfileSecrets,
      profileConfirmEntries,
      runnerId,
      runtimeProfilesDraft,
      setActiveIncompleteEnvironmentRow,
      setRuntimeProfileSecretValue,
      supportsRuntimeProfiles,
      updateRuntimeProfiles,
      visibleRuntimeProfileValidation,
    ],
  );

  return {
    machine,
    machineDirty,
    chooseMachine: (id) => {
      if (machineDirty || saveOrchestration.isSaving || checkoutBusy) return;
      setPicked(id);
      machine.select(id);
    },
    customAgentRoleValidationState,
    isLoadingSettings: isLoadingSettings || !workflowMetadata.data,
    isLoadingRuntimeDefinitions,
    isLoadingRuntimeExecutables,
    isCheckingRuntimeExecutables: runtimeExecutableSetup.isCheckingDiscovery,
    isLoadingCatalog: catalogState.isLoadingCatalog,
    isSaving: saveOrchestration.isSaving || checkoutBusy,
    settingsError: settingsError ?? workflowMetadata.error?.message ?? null,
    runtimeDefinitionsError,
    runtimeExecutablesError,
    runtimeDiscoveryError: runtimeExecutableSetup.discoveryError,
    runtimeExecutableValidation,
    saveError: saveOrchestration.saveError,
    savedSettings: loadedSnapshot,
    snapshotDraft,
    runtimeDefinitions,
    availableRuntimeDefinitions,
    getCatalogForRuntime: catalogState.getCatalogForRuntime,
    getCatalogErrorForRuntime: catalogState.getCatalogErrorForRuntime,
    isCatalogLoadingForRuntime: catalogState.isCatalogLoadingForRuntime,
    catalogResources: catalogState.resources,
    modelSelection: reads.modelSelection(catalogState.resources, sharing.modelDefaults, workspaces),
    favoriteState,
    workspaces,
    workspaceIds,
    selectedWorkspaceId,
    selectedRepoConfig: sharing.view,
    repositorySharing: sharing.selected,
    savedSelectedRepoGitProvider,
    requiredWorkspaceSelectionUnresolved,
    requiredWorkspaceId,
    selectedWorkspace,
    selectedCheckout,
    selectedRepoDefaultWorktreeBasePath,
    selectedRepoEffectiveWorktreeBasePath,
    selectedRepoBranches: branchesState.selectedRepoBranches,
    isLoadingSelectedRepoBranches: branchesState.isLoadingSelectedRepoBranches,
    selectedRepoBranchesError: branchesState.selectedRepoBranchesError,
    promptValidationState: promptValidation.promptValidationState,
    openCodePermissionErrorCount: openCodePermissionErrors.length,
    worktreeCopyPathErrorCount,
    hasPromptValidationErrors: promptValidation.hasPromptValidationErrors,
    selectedRepoPromptValidationErrors: promptValidation.selectedRepoPromptValidationErrors,
    selectedRepoPromptValidationErrorCount: promptValidation.selectedRepoPromptValidationErrorCount,
    settingsSectionErrorCountById: settingsSectionErrorCountByIdWithValidation,
    reusablePromptValidationState,
    hasReusablePromptValidationErrors,
    runtimeAvailabilityValidationState: runtimeState.runtimeAvailabilityValidationState,
    hasRuntimeAvailabilityErrors: runtimeState.hasRuntimeAvailabilityErrors,
    hasUnacknowledgedCodexDangerousSettings:
      codexDangerState.hasUnacknowledgedCodexDangerousSettings,
    claudeSettingsSaveError: claudePolicyState.claudeSettingsSaveError,
    requiresClaudeDangerAcknowledgement: claudePolicyState.requiresClaudeDangerAcknowledgement,
    isClaudeDangerAcknowledged: claudePolicyState.isClaudeDangerAcknowledged,
    setClaudeDangerAcknowledged: claudePolicyState.setClaudeDangerAcknowledged,
    requiresCodexDangerAcknowledgement: codexDangerState.requiresCodexDangerAcknowledgement,
    isCodexDangerAcknowledged: codexDangerState.isCodexDangerAcknowledged,
    selectedRepoModelWarnings: runtimeState.selectedRepoModelWarnings,
    setSelectedWorkspaceId,
    retrySelectedRepoBranchesLoad: branchesState.retrySelectedRepoBranchesLoad,
    retrySettings,
    retryRuntimeDefinitions: refreshRuntimeDefinitions,
    checkRuntimeExecutablesAgain,
    detectSelectedRepoGithubRepository,
    setGitProviderValidationErrorCount,
    ...dirtyDraftActions,
    setCodexDangerAcknowledged: codexDangerState.setCodexDangerAcknowledged,
    savedAutopilotError: settingsError,
    runtimeReview: saveOrchestration.runtimeReview,
    confirmRuntimeReview: saveOrchestration.confirmRuntimeReview,
    cancelRuntimeReview: saveOrchestration.cancelRuntimeReview,
    runtimeProfiles: runtimeProfilesSlice,
    submit: async () => {
      setActiveIncompleteEnvironmentRow(null);
      return canSubmitWorkflow ? saveOrchestration.submit() : false;
    },
    discardDraft: () => {
      clearPendingSecrets();
      discardDraft();
      sharing.discard();
    },
    retainDraft,
  };
};
