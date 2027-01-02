import { SettingsWorkspaceEnvironment } from "./settings-workspace-environment";
import { repoPromptLayersOf, type PromptSettingsLayers } from "@openducktor/workflows";
import {
  gitRepositoryKey,
  type GitProviderRepository,
  type RepositoryGitProviderContext,
  type SettingsSnapshot,
} from "@openducktor/contracts";
import {
  azureDevOpsRepositoryKey,
  isAzureDevOpsRepository,
  gitlabRepositoryKey,
  isGitlabRepository,
} from "@openducktor/core";
import { type ReactElement, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { repositoryGitProviderContextQueryOptionsOrSkip } from "@openducktor/frontend-core/queries/git-provider-context";
import type { SettingsContentFocusRequest } from "./settings-deep-link";
import { hasRepository } from "@openducktor/frontend-core/workspaces/workspace-functions";
import {
  REPOSITORY_PROMPTS_TITLE,
  repositorySectionsOf,
  SESSION_PROMPTS_TITLE,
  SETTINGS_SPLIT_CLASS_NAME,
  type RepositorySectionId,
} from "./settings-modal-constants";
import { RepositorySidebar } from "./settings-modal-sidebars";
import { RepositoryFileSource } from "./settings-machine";
import { PromptLayersSection } from "./settings-prompt-layers-section";
import { PROMPT_HOME_VIEW, type PromptView } from "./settings-prompt-owners";
import { RepositoryAgentsSection } from "./settings-repository-agents-section";
import { RepositoryConfigurationSection } from "./settings-repository-configuration-section";
import { RepositoryGitSection } from "./settings-repository-git-section";
import type { RepositoryRunner } from "./settings-repository-runner";
import { RepositoryScriptsSection } from "./settings-repository-scripts-section";
import { RepositorySharingScope } from "./repository-sharing/repository-sharing-scope";
import type { SettingsModalController } from "./use-settings-modal-controller";
import type { GitProviderState } from "./use-repository-git-section-model";

type SettingsRepositoryContentProps = {
  repositorySection: RepositorySectionId;
  repoPromptView: PromptView;
  /** The draft System prompts layers that Repository prompts build on. */
  globalPromptLayers: PromptSettingsLayers;
  isInteractionDisabled: boolean;
  controller: SettingsModalController;
  onRepositorySectionChange: (next: RepositorySectionId) => void;
  onRepoPromptViewChange: (next: PromptView) => void;
  contentFocusRequest?: SettingsContentFocusRequest | null | undefined;
  onContentFocusRequestHandled?: ((request: SettingsContentFocusRequest) => void) | undefined;
};

type RepositoryAvailabilityNotice = {
  message: string;
  role?: "alert";
};

const MISSING_REPOSITORY_MESSAGE_BY_SECTION = {
  configuration: "Select a repository to edit repository settings.",
  scripts: "Select a repository to edit repository scripts.",
  git: "Select a repository to edit Git provider settings.",
  agents: "Select a repository to edit agent defaults.",
  prompts: "Select a repository to configure repository-level prompts.",
} satisfies Record<RepositorySectionId, string>;

const resolveRepositoryAvailabilityNotice = ({
  repositorySection,
  requiredWorkspaceSelectionUnresolved,
  requiredWorkspaceId,
  workspaceCount,
  hasSelectedRepository,
  hasUnavailableDraft,
}: {
  repositorySection: RepositorySectionId;
  requiredWorkspaceSelectionUnresolved: boolean;
  requiredWorkspaceId: string | null;
  workspaceCount: number;
  hasSelectedRepository: boolean;
  hasUnavailableDraft: boolean;
}): RepositoryAvailabilityNotice | null => {
  if (hasUnavailableDraft) {
    return {
      message:
        "This workspace is no longer available. Your unsaved settings remain below. Copy any text you need, then use Cancel to discard the draft. Save cannot update this workspace.",
      role: "alert",
    };
  }

  if (workspaceCount === 0) {
    return { message: "Add a repository first, then configure repository settings." };
  }

  if (requiredWorkspaceSelectionUnresolved) {
    return {
      message: requiredWorkspaceId
        ? "The requested repository is not available in Settings. Choose a repository explicitly or close Settings."
        : "This task workflow panel has no repository to configure. Choose a repository explicitly or close Settings.",
      role: "alert",
    };
  }

  if (!hasSelectedRepository) {
    return { message: MISSING_REPOSITORY_MESSAGE_BY_SECTION[repositorySection] };
  }

  return null;
};

const getProviderState = (
  providerDirty: boolean,
  loadProviderContext: boolean,
  query: {
    data: RepositoryGitProviderContext | undefined;
    error: Error | null;
    isError: boolean;
    isPending: boolean;
  },
): GitProviderState => {
  if (providerDirty) {
    return { status: "draft" };
  }
  if (!loadProviderContext) {
    return { status: "idle" };
  }
  if (query.isPending) {
    return { status: "pending" };
  }
  if (query.isError) {
    return { status: "error", message: errorMessage(query.error) };
  }
  return query.data !== undefined ? { status: "loaded", context: query.data } : { status: "idle" };
};

const shouldLoadProvider = ({
  providerDirty,
  repositorySection,
  workspaceId,
}: {
  providerDirty: boolean;
  repositorySection: RepositorySectionId;
  workspaceId: string | null;
}): boolean => !providerDirty && repositorySection === "git" && workspaceId !== null;

const providerRepositoryKey = (repository: GitProviderRepository): string => {
  if (isAzureDevOpsRepository(repository)) return azureDevOpsRepositoryKey(repository);
  if (isGitlabRepository(repository)) return gitlabRepositoryKey(repository);
  return gitRepositoryKey(repository);
};

const hasProviderEdits = (
  draft: SettingsSnapshot | null,
  saved: SettingsSnapshot | null,
  workspaceId: string | null,
): boolean => {
  if (!workspaceId) {
    return false;
  }
  const draftProvider = draft?.workspaces[workspaceId]?.git.provider;
  const savedProvider = saved?.workspaces[workspaceId]?.git.provider;
  return (
    draftProvider?.id !== savedProvider?.id ||
    draftProvider?.enabled !== savedProvider?.enabled ||
    (draftProvider?.repository ? providerRepositoryKey(draftProvider.repository) : null) !==
      (savedProvider?.repository ? providerRepositoryKey(savedProvider.repository) : null) ||
    JSON.stringify(draftProvider?.settings?.remoteMappings ?? []) !==
      JSON.stringify(savedProvider?.settings?.remoteMappings ?? []) ||
    draftProvider?.settings?.httpConsentCollectionUrl !==
      savedProvider?.settings?.httpConsentCollectionUrl ||
    draftProvider?.settings?.areaPath !== savedProvider?.settings?.areaPath
  );
};

const RepositoryAvailabilityBanner = ({
  notice,
}: {
  notice: RepositoryAvailabilityNotice | null;
}): ReactElement | null => {
  if (!notice) {
    return null;
  }
  return (
    <div
      role={notice.role}
      className="rounded-md border border-warning-border bg-warning-surface p-3 text-sm text-warning-surface-foreground"
    >
      {notice.message}
    </div>
  );
};

/** The live workspaces, then the drafts of workspaces that are no longer available. */
const selectableWorkspacesOf = (
  workspaces: SettingsModalController["workspaces"],
  drafts: NonNullable<SettingsModalController["snapshotDraft"]>["workspaces"] | undefined,
) => {
  const liveWorkspaceIds = new Set(workspaces.map((workspace) => workspace.workspaceId));
  const unavailableDrafts = Object.values(drafts ?? {})
    .filter((workspace) => !liveWorkspaceIds.has(workspace.workspaceId))
    .map((workspace) => ({
      workspaceId: workspace.workspaceId,
      workspaceName: `${workspace.workspaceName} (unavailable draft)`,
      checkouts: workspace.checkouts,
      abbreviation: workspace.abbreviation ?? null,
      tileColor: workspace.tileColor ?? null,
    }));
  return [...workspaces, ...unavailableDrafts];
};

function useRepositoryProviderState(
  controller: SettingsModalController,
  repositorySection: RepositorySectionId,
) {
  const { snapshotDraft, savedSettings, selectedWorkspaceId, selectedCheckout } = controller;
  const providerDirty = hasProviderEdits(snapshotDraft, savedSettings, selectedWorkspaceId);
  const loadProviderContext = shouldLoadProvider({
    providerDirty,
    repositorySection,
    workspaceId: selectedCheckout?.workspaceId ?? null,
  });
  const providerContextQuery = useQuery({
    ...repositoryGitProviderContextQueryOptionsOrSkip(
      selectedCheckout
        ? { workspaceId: selectedCheckout.workspaceId, targetRunnerId: selectedCheckout.runnerId }
        : null,
    ),
    enabled: loadProviderContext,
  });
  return getProviderState(providerDirty, loadProviderContext, providerContextQuery);
}

/** The runner whose checkout the sections show, for the settings that the runner keeps. */
function repositoryRunnerOf({
  machine: { runner },
  selectedWorkspace: workspace,
  isSaving: disabled,
}: SettingsModalController): RepositoryRunner | null {
  const linked = workspace?.checkouts.some((row) => row.runnerId === runner?.runnerId);
  return runner && workspace && linked ? { runner, workspace, disabled } : null;
}

function RepositoryScripts({
  controller,
  disabled,
  contentFocusRequest,
  onContentFocusRequestHandled,
}: Pick<
  SettingsRepositoryContentProps,
  "controller" | "contentFocusRequest" | "onContentFocusRequestHandled"
> & { disabled: boolean }) {
  const { selectedRepoConfig, isLoadingSettings, isSaving, updateSelectedRepoConfig } = controller;
  if (!selectedRepoConfig) return null;
  return (
    <>
      <RepositoryScriptsSection
        selectedRepoConfig={selectedRepoConfig}
        repositoryRunner={repositoryRunnerOf(controller)}
        loadingState={{ isLoadingSettings, isSaving }}
        focusRequest={contentFocusRequest}
        onFocusRequestHandled={onContentFocusRequestHandled}
        onUpdateSelectedRepoConfig={updateSelectedRepoConfig}
      />
      <div className="grid min-w-0 border-t border-border p-4">
        <SettingsWorkspaceEnvironment
          key={selectedRepoConfig.workspaceId}
          target={{
            environment: selectedRepoConfig.environment,
            onUpdate: (updater) =>
              updateSelectedRepoConfig((repoConfig) => ({
                ...repoConfig,
                environment: updater(repoConfig.environment),
              })),
          }}
          disabled={disabled}
        />
      </div>
    </>
  );
}

/** The prompts of a repository, or the session prompts of No project. */
function RepositoryPrompts({
  controller,
  repoConfig,
  globalPromptLayers,
  view,
  disabled,
  onViewChange,
}: {
  controller: SettingsModalController;
  repoConfig: NonNullable<SettingsModalController["selectedRepoConfig"]>;
  globalPromptLayers: SettingsRepositoryContentProps["globalPromptLayers"];
  view: SettingsRepositoryContentProps["repoPromptView"];
  disabled: boolean;
  onViewChange: SettingsRepositoryContentProps["onRepoPromptViewChange"];
}): ReactElement {
  const { workspaceId } = repoConfig;
  const withRepository = hasRepository(repoConfig);
  return (
    // The key also resets the search and the filter of the other repository.
    <PromptLayersSection
      key={workspaceId}
      title={withRepository ? REPOSITORY_PROMPTS_TITLE : SESSION_PROMPTS_TITLE}
      description={`Changes apply in ${withRepository ? "this repository" : "this workspace"}, on top of the System prompts.`}
      scope={{
        kind: "repository",
        workspaceId,
        edited: repoPromptLayersOf(repoConfig),
        inherited: globalPromptLayers,
      }}
      validationErrors={controller.selectedRepoPromptValidationErrors}
      view={view}
      disabled={disabled}
      onViewChange={onViewChange}
      onUpdateLayers={controller.updateRepoPromptLayers}
    />
  );
}

/** The chosen section, or the first one when the selected workspace does not have it. */
const shownSectionOf = (
  chosen: RepositorySectionId,
  workspaceId: string | null,
): RepositorySectionId =>
  repositorySectionsOf(workspaceId).some(({ id }) => id === chosen) ? chosen : "configuration";

export function SettingsRepositoryContent({
  repositorySection: chosenSection,
  repoPromptView,
  globalPromptLayers,
  isInteractionDisabled,
  controller,
  onRepositorySectionChange,
  onRepoPromptViewChange,
  contentFocusRequest,
  onContentFocusRequestHandled,
}: SettingsRepositoryContentProps): ReactElement {
  const {
    isLoadingSettings,
    isSaving,
    runtimeDefinitionsError,
    availableRuntimeDefinitions,
    catalogResources,
    favoriteState,
    snapshotDraft,
    selectedWorkspace,
    selectedWorkspaceId,
    selectedRepoConfig,
    requiredWorkspaceSelectionUnresolved,
    requiredWorkspaceId,
    selectedAccess,
    selectedCheckout,
    selectedRepoBranches,
    isLoadingSelectedRepoBranches,
    selectedRepoBranchesError,
    promptValidationState,
    selectedRepoPromptValidationErrorCount,
    setSelectedWorkspaceId,
    retrySelectedRepoBranchesLoad,
    updateSelectedRepoConfig,
  } = controller;
  const repositorySection = shownSectionOf(chosenSection, selectedWorkspaceId);
  const selectableWorkspaces = useMemo(
    () => selectableWorkspacesOf(controller.workspaces, snapshotDraft?.workspaces),
    [controller.workspaces, snapshotDraft?.workspaces],
  );
  const repositoryAvailabilityNotice = resolveRepositoryAvailabilityNotice({
    repositorySection,
    requiredWorkspaceSelectionUnresolved,
    requiredWorkspaceId,
    workspaceCount: selectableWorkspaces.length,
    hasSelectedRepository: selectedRepoConfig !== null,
    hasUnavailableDraft: selectedRepoConfig !== null && selectedWorkspace === null,
  });
  const providerState = useRepositoryProviderState(controller, repositorySection);
  return (
    // The repository and section pickers stay in place while the section scrolls.
    <div className={SETTINGS_SPLIT_CLASS_NAME}>
      <RepositorySidebar
        fileSource={
          <RepositoryFileSource controller={controller} disabled={isInteractionDisabled} />
        }
        workspaces={selectableWorkspaces}
        selectedWorkspaceId={selectedWorkspaceId}
        selectedRepositorySection={repositorySection}
        disabled={isInteractionDisabled}
        selectedRepoPromptValidationErrorCount={selectedRepoPromptValidationErrorCount}
        repoPromptErrorCountByWorkspaceId={promptValidationState.repoErrorCountByWorkspaceId}
        onSelectWorkspaceId={(workspaceId) => {
          setSelectedWorkspaceId(workspaceId);
          // Repository prompts start again from the first screen of the other repository.
          onRepoPromptViewChange(PROMPT_HOME_VIEW);
        }}
        onSelectSection={onRepositorySectionChange}
      />

      <div
        key={repositorySection}
        className="settings-pane min-h-0 min-w-0 space-y-4 overflow-y-auto"
      >
        <RepositoryAvailabilityBanner notice={repositoryAvailabilityNotice} />
        <RepositorySharingScope
          sharing={selectedRepoConfig ? controller.repositorySharing : null}
          disabled={isInteractionDisabled}
          getCatalogForRuntime={controller.getCatalogForRuntime}
        >
          {selectedRepoConfig && repositorySection === "configuration" ? (
            <RepositoryConfigurationSection
              selectedRepoConfig={selectedRepoConfig}
              selectedWorkspace={selectedWorkspace}
              repositoryRunner={repositoryRunnerOf(controller)}
              selectedRepoBranches={selectedRepoBranches}
              selectedRepoBranchesError={selectedRepoBranchesError}
              loadingState={{
                isLoadingSettings,
                isSaving,
                isLoadingSelectedRepoBranches,
              }}
              onRetrySelectedRepoBranchesLoad={retrySelectedRepoBranchesLoad}
              onUpdateSelectedRepoConfig={updateSelectedRepoConfig}
            />
          ) : null}

          {selectedRepoConfig && repositorySection === "scripts" ? (
            <RepositoryScripts
              controller={controller}
              disabled={isInteractionDisabled}
              contentFocusRequest={contentFocusRequest}
              onContentFocusRequestHandled={onContentFocusRequestHandled}
            />
          ) : null}

          {selectedRepoConfig && repositorySection === "git" ? (
            <RepositoryGitSection
              selectedCheckout={selectedCheckout}
              selectedRepoConfig={selectedRepoConfig}
              savedGitProvider={controller.savedSelectedRepoGitProvider}
              providerState={providerState}
              disabled={isInteractionDisabled}
              onDetectGithubRepository={controller.detectSelectedRepoGithubRepository}
              onSaveSettings={controller.submit}
              onGitProviderValidationChange={controller.setGitProviderValidationErrorCount}
              onUpdateSelectedRepoConfig={updateSelectedRepoConfig}
            />
          ) : null}

          {selectedRepoConfig && repositorySection === "agents" ? (
            <RepositoryAgentsSection
              sources={{
                runnerId: selectedAccess?.runnerId ?? null,
                catalogResources,
                favoriteState,
              }}
              repository={selectedRepoConfig}
              runtimeDefinitions={availableRuntimeDefinitions}
              disabled={isLoadingSettings || isSaving}
              runtimeDefinitionsError={runtimeDefinitionsError}
              onUpdateModel={controller.updateSelectedRepoModel}
            />
          ) : null}

          {selectedRepoConfig && repositorySection === "prompts" ? (
            <RepositoryPrompts
              controller={controller}
              repoConfig={selectedRepoConfig}
              globalPromptLayers={globalPromptLayers}
              view={repoPromptView}
              disabled={isInteractionDisabled}
              onViewChange={onRepoPromptViewChange}
            />
          ) : null}
        </RepositorySharingScope>
      </div>
    </div>
  );
}
