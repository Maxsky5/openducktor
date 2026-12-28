import { sessionDraftWorkFolder, workFolderDirectory } from "../session-work-folder";
import type { WorkspaceCheckoutRef } from "../../workspaces/workspace-runner";
import {
  type AgentSessionModelSelection,
  type CustomAgentRole,
  type GitBranch,
  type GitTargetBranch,
  REMOTE_WORKFLOW_DESIGNER_CAPABILITY,
  type RepoConfig,
  type ReusablePrompt,
  type WorkspaceSession,
  type WorkspaceSessionLocation,
  type WorkspaceSessionWorktreeInput,
  type WorkspaceSessionWorktreesListResult,
} from "@openducktor/contracts";
import type { AgentModelSelection, AgentUserMessagePart } from "@openducktor/core";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useClientConnection } from "../../connection/client-connection-react";
import { useHostCapability } from "../../connection/use-host-capability";
import type { AgentChatComposerDraft } from "../../drafts/agent-chat-composer-draft";
import type {
  WorkspaceSessionDraft,
  WorkspaceSessionDraftOptions,
} from "../../drafts/new-workspace-session-draft-store";
import { sessionComparisonOptions } from "../../git/session-comparison-options";
import { errorMessage } from "../../lib/errors";
import { runtimeReadinessTargetForRuntime } from "../../lib/runtime-readiness";
import { useRuntimeReadiness } from "../../lib/use-runtime-readiness";
import { repoBranchesQueryOptions } from "../../queries/git";
import {
  repoConfigQueryOptions,
  settingsSnapshotQueryOptions,
  toRepoSettingsInput,
} from "../../queries/workspace";
import {
  customAgentRolesQueryOptions,
  workspaceSessionWorktreesQueryOptions,
} from "../../queries/workspace-sessions";
import { useSessionMcpCapability } from "../../session-mcp/session-mcp-capabilities";
import { useSessionPromptInput } from "../../sessions/composer/prompt-input/use-session-prompt-input";
import { useSessionMentionScope } from "../../sessions/composer/session-mentions";
import { useAgentSessionsContext } from "../../sessions/session-contexts";
import { repoDefaultModelSelectionFor } from "../../sessions/session-start-selection";
import { startupIsPending } from "../../sessions/startup/startup-navigation";
import {
  type StartupAttempt,
  useDraftStartupAttempt,
} from "../../sessions/startup/use-startup-attempts";
import {
  type SubmitWorkspaceSessionDraftArgs,
  submitWorkspaceSessionDraft,
  type WorkspaceSessionDraftLaunchOutcome,
} from "./launch-workspace-session-draft";
import { useWorkspaceSessionCreateModel } from "./use-workspace-session-create-model";
import {
  type DraftQueryReadState,
  validateWorkspaceSessionDraft,
  type WorkspaceSessionDraftChoices,
  type WorkspaceSessionDraftFieldErrors,
} from "./workspace-session-draft-validation";
import {
  existingBranchUnavailableReason,
  localWorktreeBranches,
  workspaceSessionValidationError,
  worktreeFolderName,
} from "./workspace-session-worktree-rules";
import {
  type DraftRoleChoice,
  NO_CUSTOM_AGENT_ROLE,
  projectRoleChoices,
  selectedWorkspaceSessionRoleName,
} from "./workspace-session-role-choices";

const EMPTY_PROMPTS: ReusablePrompt[] = [];

function useDraftQueryReadState<Data>(query: UseQueryResult<Data>): DraftQueryReadState<Data> {
  const { isPending, isError, error, data } = query;
  return useMemo(
    () => ({
      isPending,
      isError,
      errorMessage: error ? errorMessage(error) : null,
      data,
    }),
    [data, error, isError, isPending],
  );
}

export const resolveDraftReadOnlyReason = ({
  isStarting,
  hasActiveAttempt,
}: {
  isStarting: boolean;
  hasActiveAttempt: boolean;
}): string | null => {
  if (isStarting) return "Starting session…";
  if (hasActiveAttempt) {
    return "Review startup progress above or choose Edit choices to change your message.";
  }
  return null;
};

export type DraftDiscardPolicy = "blocked" | "immediate" | "confirm";

export type DraftExistingWorktreeChoice = {
  value: string;
  label: string;
  branchName: string | null;
  description: string;
  disabled?: boolean;
};

export type DraftLocalBranchChoice = {
  branch: GitBranch;
  unavailableReason: string | null;
};

export type WorkspaceSessionDraftModelReadiness = {
  available: boolean;
  isLoading: boolean;
  error: string | null;
};

export type WorkspaceSessionDraftOptionsModel = {
  options: WorkspaceSessionDraftOptions;
  effectiveTargetBranch: GitTargetBranch | null;
  defaultTargetBranch: GitTargetBranch | null;
  branchPrefix: string | undefined;
  repoConfig: UseQueryResult<RepoConfig>;
  roles: UseQueryResult<CustomAgentRole[]>;
  branches: UseQueryResult<GitBranch[]>;
  worktrees: UseQueryResult<WorkspaceSessionWorktreesListResult>;
  fieldErrors: WorkspaceSessionDraftFieldErrors;
  selectedRoleName: string | null;
  targetBranchChoices: ReturnType<typeof sessionComparisonOptions> | undefined;
  roleChoices: DraftRoleChoice[] | undefined;
  existingWorktreeChoices: DraftExistingWorktreeChoice[];
  localBranchChoices: DraftLocalBranchChoice[] | undefined;
  onSelectLocation: (location: WorkspaceSessionLocation) => void;
  onSelectTargetBranch: (targetBranch: GitTargetBranch) => void;
  onChangeWorktree: (worktree: WorkspaceSessionWorktreeInput) => void;
  onSelectExistingWorktree: (workingDirectory: string) => void;
  onSelectRole: (roleId: string) => void;
  onChangeMcpServerOverrides: (
    mcpServerOverrides: import("@openducktor/contracts").SessionMcpServerOverrides | undefined,
  ) => void;
};

export type WorkspaceSessionDraftStartupState = {
  attempt: StartupAttempt | null;
  attemptId: string | null;
  hasAttempt: boolean;
  isAttemptPending: boolean;
  isStarting: boolean;
  showingTranscript: boolean;
  readOnlyReason: string | null;
  submittedComposer: AgentChatComposerDraft | null;
};

export type WorkspaceSessionDraftSubmitInput = {
  submittedComposer: AgentChatComposerDraft;
  /** The submitted text with the pending items, such as diff comments. */
  messageComposer?: AgentChatComposerDraft;
  onSavedRecord?: (record: WorkspaceSession, startupAttemptId: string) => void;
  onBoundRecord?: (record: WorkspaceSession, startupAttemptId: string) => void;
};

const projectExistingWorktreeChoices = (
  worktrees: UseQueryResult<WorkspaceSessionWorktreesListResult>,
  selectedDirectory: string | null,
): DraftExistingWorktreeChoice[] => {
  const entries = worktrees.data?.worktrees ?? [];
  const choices: DraftExistingWorktreeChoice[] = entries.map((entry) => ({
    value: entry.workingDirectory,
    label: worktreeFolderName(entry.workingDirectory),
    branchName: entry.branchName,
    description: entry.branchName ?? "Detached HEAD",
  }));
  if (
    selectedDirectory !== null &&
    worktrees.isSuccess &&
    !entries.some((entry) => entry.workingDirectory === selectedDirectory)
  ) {
    choices.push({
      value: selectedDirectory,
      label: worktreeFolderName(selectedDirectory),
      branchName: null,
      description: "No longer available",
      disabled: true,
    });
  }
  return choices;
};

function useDraftOptionsModel({
  draftId,
  options,
  repoConfig,
  roles,
  branches,
  worktrees,
  effectiveTargetBranch,
  fieldErrors,
  setPreSaveError,
  includeBuiltinRoles,
}: {
  draftId: string;
  options: WorkspaceSessionDraftOptions;
  repoConfig: UseQueryResult<RepoConfig>;
  roles: UseQueryResult<CustomAgentRole[]>;
  branches: UseQueryResult<GitBranch[]>;
  worktrees: UseQueryResult<WorkspaceSessionWorktreesListResult>;
  effectiveTargetBranch: GitTargetBranch | null;
  fieldErrors: WorkspaceSessionDraftFieldErrors;
  setPreSaveError: (error: Error | null) => void;
  includeBuiltinRoles: boolean;
}): WorkspaceSessionDraftOptionsModel {
  const { drafts } = useClientConnection();
  const draftStore = drafts.newWorkspaceSessions;

  const handleSelectLocation = useCallback(
    (location: WorkspaceSessionLocation) => {
      setPreSaveError(null);
      draftStore.updateOptions(draftId, { location });
    },
    [draftId, draftStore, setPreSaveError],
  );
  const handleSelectTargetBranch = useCallback(
    (targetBranch: GitTargetBranch) => {
      setPreSaveError(null);
      draftStore.updateOptions(draftId, { targetBranch });
    },
    [draftId, draftStore, setPreSaveError],
  );
  const handleChangeWorktree = useCallback(
    (worktree: WorkspaceSessionWorktreeInput) => {
      setPreSaveError(null);
      draftStore.updateOptions(draftId, { worktree });
    },
    [draftId, draftStore, setPreSaveError],
  );
  const handleSelectExistingWorktree = useCallback(
    (existingWorktreeDirectory: string) => {
      setPreSaveError(null);
      draftStore.updateOptions(draftId, { existingWorktreeDirectory });
    },
    [draftId, draftStore, setPreSaveError],
  );
  const handleSelectRole = useCallback(
    (value: string) => {
      setPreSaveError(null);
      draftStore.updateOptions(draftId, {
        customAgentRoleId: value === NO_CUSTOM_AGENT_ROLE ? null : value,
      });
    },
    [draftId, draftStore, setPreSaveError],
  );
  const handleChangeMcpServerOverrides = useCallback(
    (
      mcpServerOverrides: import("@openducktor/contracts").SessionMcpServerOverrides | undefined,
    ) => {
      setPreSaveError(null);
      draftStore.updateOptions(draftId, { mcpServerOverrides });
    },
    [draftId, draftStore, setPreSaveError],
  );

  const defaultTargetBranch = repoConfig.data?.defaultTargetBranch ?? null;
  const targetBranchChoices = useMemo(
    () =>
      branches.data
        ? sessionComparisonOptions(branches.data, effectiveTargetBranch, {
            allowUpstream: options.location === "local_repo_root",
            defaultTarget: defaultTargetBranch,
          })
        : undefined,
    [branches.data, defaultTargetBranch, effectiveTargetBranch, options.location],
  );
  const roleChoices = useMemo(
    () => projectRoleChoices(roles, options.customAgentRoleId, { includeBuiltinRoles }),
    [includeBuiltinRoles, options.customAgentRoleId, roles],
  );
  const selectedRoleName = useMemo(
    () =>
      selectedWorkspaceSessionRoleName(roles.data, options.customAgentRoleId, {
        includeBuiltinRoles,
      }),
    [includeBuiltinRoles, options.customAgentRoleId, roles.data],
  );
  const existingWorktreeChoices = useMemo(
    () => projectExistingWorktreeChoices(worktrees, options.existingWorktreeDirectory),
    [options.existingWorktreeDirectory, worktrees],
  );
  const localBranchChoices = useMemo<DraftLocalBranchChoice[] | undefined>(
    () =>
      branches.data
        ? localWorktreeBranches(branches.data).map((branch) => ({
            branch,
            unavailableReason: existingBranchUnavailableReason(branch),
          }))
        : undefined,
    [branches.data],
  );

  return useMemo(
    () => ({
      options,
      effectiveTargetBranch,
      defaultTargetBranch,
      branchPrefix: repoConfig.data?.branchPrefix,
      repoConfig,
      roles,
      branches,
      worktrees,
      fieldErrors,
      selectedRoleName,
      targetBranchChoices,
      roleChoices,
      existingWorktreeChoices,
      localBranchChoices,
      onSelectLocation: handleSelectLocation,
      onSelectTargetBranch: handleSelectTargetBranch,
      onChangeWorktree: handleChangeWorktree,
      onSelectExistingWorktree: handleSelectExistingWorktree,
      onSelectRole: handleSelectRole,
      onChangeMcpServerOverrides: handleChangeMcpServerOverrides,
    }),
    [
      branches,
      defaultTargetBranch,
      effectiveTargetBranch,
      existingWorktreeChoices,
      fieldErrors,
      handleChangeMcpServerOverrides,
      handleChangeWorktree,
      handleSelectExistingWorktree,
      handleSelectLocation,
      handleSelectRole,
      handleSelectTargetBranch,
      localBranchChoices,
      options,
      repoConfig,
      roleChoices,
      roles,
      selectedRoleName,
      targetBranchChoices,
      worktrees,
    ],
  );
}

type DraftModelReadinessResolver = (input: {
  model: ReturnType<typeof useWorkspaceSessionCreateModel>;
  defaultModelSelection: AgentModelSelection | null;
  repoConfig: UseQueryResult<RepoConfig>;
}) => WorkspaceSessionDraftModelReadiness;

function useDraftStartupState(
  draftId: string | null,
  isLaunching: boolean,
): WorkspaceSessionDraftStartupState {
  const startupAttempt = useDraftStartupAttempt(draftId);
  const hasAttempt = startupAttempt !== null;
  const isAttemptPending = startupAttempt !== null && startupIsPending(startupAttempt);
  const isStarting = isAttemptPending || isLaunching;
  const showingTranscript = isStarting || hasAttempt;
  return useMemo(
    () => ({
      attempt: startupAttempt,
      attemptId: startupAttempt?.id ?? null,
      hasAttempt,
      isAttemptPending,
      isStarting,
      showingTranscript,
      readOnlyReason: resolveDraftReadOnlyReason({ isStarting, hasActiveAttempt: hasAttempt }),
      submittedComposer: startupAttempt?.submittedComposer ?? null,
    }),
    [hasAttempt, isAttemptPending, isStarting, showingTranscript, startupAttempt],
  );
}

/** A pre-save error, which a move to another workspace hides. */
function useWorkspacePreSaveError(workspaceId: string) {
  const [state, setState] = useState<{ workspaceId: string; error: Error } | null>(null);
  const preSaveError = state?.workspaceId === workspaceId ? state.error : null;
  const setPreSaveError = useCallback(
    (error: Error | null) => {
      setState(error ? { workspaceId, error } : null);
    },
    [workspaceId],
  );
  return { preSaveError, setPreSaveError };
}

/**
 * The launch of a new session draft: its model, runtime readiness, prompt catalogs, check, startup
 * status, and first send. The New Workspace Session draft and the Workflow designer chat use it.
 */
export function useNewSessionDraftLaunch({
  checkout,
  workspaceId,
  runnerBlockedReason,
  draftId,
  launchDraftId,
  composer,
  choices,
  selectedModel,
  onSelectModel,
  isHostConnected = true,
  resolveModelReadiness,
  isDraftAlive,
  decorateParts,
  reserveSessionId = false,
}: {
  /** The checkout of the workspace on the runner that runs the new session, a stable object. */
  checkout: WorkspaceCheckoutRef | null;
  workspaceId: string;
  runnerBlockedReason?: string | null | undefined;
  /** The ID of the draft, or null before the first send of a draft that makes its ID then. */
  draftId: string | null;
  /** The draft ID of a launch. A draft without an ID makes it here. */
  launchDraftId: () => string;
  composer: AgentChatComposerDraft;
  choices: WorkspaceSessionDraftChoices;
  /** The model that the user chose. Null uses the default model of the workspace. */
  selectedModel: AgentSessionModelSelection | null;
  onSelectModel: (selection: AgentSessionModelSelection | null) => void;
  isHostConnected?: boolean;
  resolveModelReadiness?: DraftModelReadinessResolver | undefined;
  /** Whether the draft still exists. A draft that the user can discard during its launch gives it. */
  isDraftAlive?: () => boolean;
  /** Changes the first message parts before the launch. */
  decorateParts?: (parts: AgentUserMessagePart[]) => AgentUserMessagePart[];
  /** The session takes the ID of the draft, so the panels of the draft stay with it. */
  reserveSessionId?: boolean | undefined;
}) {
  const connection = useClientConnection();
  const sessions = useAgentSessionsContext();
  const includeBuiltinRoles = useHostCapability(REMOTE_WORKFLOW_DESIGNER_CAPABILITY);
  const { options } = choices;
  const runnerId = checkout?.runnerId ?? null;
  // A new session has no session yet, so every session of the workspace can be mentioned.
  const workingDirectory = checkout
    ? (workFolderDirectory(sessionDraftWorkFolder(options, checkout.repoPath)) ?? checkout.repoPath)
    : "";
  const sessionMentionScope = useSessionMentionScope(workspaceId, null, workingDirectory, runnerId);

  const [isLaunching, setIsLaunching] = useState(false);
  const { preSaveError, setPreSaveError } = useWorkspacePreSaveError(workspaceId);

  const settings = useQuery(settingsSnapshotQueryOptions());
  const reusablePrompts = settings.data?.reusablePrompts ?? EMPTY_PROMPTS;
  const repoConfig = useQuery(repoConfigQueryOptions(workspaceId, runnerId));
  const defaultModelSelection = useMemo(
    () =>
      checkout && repoConfig.data
        ? repoDefaultModelSelectionFor(toRepoSettingsInput(repoConfig.data))
        : null,
    [repoConfig.data, checkout],
  );

  const handleModelSelectionChange = useCallback(
    (selection: AgentModelSelection | null) => {
      setPreSaveError(null);
      onSelectModel(
        selection?.runtimeKind ? { ...selection, runtimeKind: selection.runtimeKind } : null,
      );
    },
    [onSelectModel, setPreSaveError],
  );
  const modelControl = useMemo(
    () => ({ selection: selectedModel, onSelectionChange: handleModelSelectionChange }),
    [handleModelSelectionChange, selectedModel],
  );
  const model = useWorkspaceSessionCreateModel(checkout, defaultModelSelection, modelControl);
  const modelReadiness: WorkspaceSessionDraftModelReadiness = resolveModelReadiness
    ? resolveModelReadiness({ model, defaultModelSelection, repoConfig })
    : { available: Boolean(model.selectedModelEntry), isLoading: model.isLoading, error: null };

  const runtimeReadiness = useRuntimeReadiness({
    runnerId,
    hasWorkspace: !!checkout,
    runtimeTarget: model.runtimeKind
      ? runtimeReadinessTargetForRuntime(model.runtimeKind, model.runtimeProfileId)
      : { kind: "resolving" },
  });

  const supportsSessionMcp = useSessionMcpCapability();

  const promptInput = useSessionPromptInput({
    checkout,
    runtimeKind: model.runtimeKind,
    runtimeProfileId: model.runtimeProfileId,
    workingDirectory,
    identity: null,
    runtimeReadinessState: runtimeReadiness.state,
    reusablePrompts,
  });

  const hostValidationError =
    options.location === "local_worktree" ? workspaceSessionValidationError(preSaveError) : null;
  const runtimeSelectionError =
    model.disabledReason ??
    modelReadiness.error ??
    (runtimeReadiness.state === "blocked"
      ? (runtimeReadiness.message ?? "The selected runtime is unavailable.")
      : null);
  const isConnected = isHostConnected && runtimeReadiness.state !== "blocked";
  const connectionBlockedReason = !checkout
    ? (runnerBlockedReason ?? "Select an online runner.")
    : isHostConnected
      ? runtimeReadiness.message
      : "Wait for the host connection before starting a session.";

  const repoConfigState = useDraftQueryReadState(repoConfig);
  const { goals } = promptInput;
  const validation = useMemo(
    () =>
      validateWorkspaceSessionDraft({
        ...choices,
        options,
        workspaceId,
        runnerId,
        isConnected,
        connectionBlockedReason,
        composer,
        repoConfig: repoConfigState,
        includeBuiltinRoles,
        effectiveSelection: model.selection,
        selectedModelAvailable: modelReadiness.available,
        isModelCatalogLoading: modelReadiness.isLoading,
        runtimeSelectionError,
        hostValidationError,
        goals,
        supportsSessionMcp,
      }),
    [
      choices,
      runnerId,
      composer,
      connectionBlockedReason,
      goals,
      hostValidationError,
      includeBuiltinRoles,
      isConnected,
      model.selection,
      modelReadiness.available,
      modelReadiness.isLoading,
      options,
      repoConfigState,
      runtimeSelectionError,
      supportsSessionMcp,
      workspaceId,
    ],
  );

  const startup = useDraftStartupState(draftId, isLaunching);

  // The send reads the latest check, as a click can come before the render of a new check.
  const latest = useRef({ validation, isStarting: startup.isStarting });
  useLayoutEffect(() => {
    latest.current = { validation, isStarting: startup.isStarting };
  }, [validation, startup.isStarting]);
  const { selectedModelEntry } = model;
  const { supportsAttachments } = promptInput.support;
  const submit = useCallback(
    async ({
      submittedComposer,
      messageComposer,
      onSavedRecord,
      onBoundRecord,
    }: WorkspaceSessionDraftSubmitInput): Promise<WorkspaceSessionDraftLaunchOutcome | null> => {
      const current = latest.current;
      if (!checkout || current.isStarting || !current.validation.canSubmit) return null;
      setPreSaveError(null);
      setIsLaunching(true);
      try {
        const submitArgs: SubmitWorkspaceSessionDraftArgs = {
          connection,
          sessions,
          checkout,
          draftId: launchDraftId(),
          submittedComposer,
          messageComposer,
          reserveSessionId,
          reusablePrompts,
          modelDescriptor: selectedModelEntry,
          supportsAttachments,
          goals,
          sessionMentionScope,
          buildLaunchRequest: current.validation.buildLaunchRequest,
          onPreSaveError: setPreSaveError,
        };
        if (isDraftAlive) submitArgs.isDraftAlive = isDraftAlive;
        if (decorateParts) submitArgs.decorateParts = decorateParts;
        if (onSavedRecord) submitArgs.onSavedRecord = onSavedRecord;
        if (onBoundRecord) submitArgs.onBoundRecord = onBoundRecord;
        return await submitWorkspaceSessionDraft(submitArgs);
      } finally {
        setIsLaunching(false);
      }
    },
    [
      checkout,
      connection,
      decorateParts,
      goals,
      isDraftAlive,
      launchDraftId,
      reserveSessionId,
      reusablePrompts,
      selectedModelEntry,
      sessionMentionScope,
      sessions,
      setPreSaveError,
      supportsAttachments,
    ],
  );

  return {
    repoConfig,
    defaultModelSelection,
    model,
    promptInput,
    validation,
    startup,
    submit,
    sessionMentionScope,
    preSaveError,
    setPreSaveError,
    hostValidationError,
  };
}

function useDraftActions({
  workspaceId,
  draft,
  isStarting,
  submit,
  setPreSaveError,
}: {
  workspaceId: string;
  draft: WorkspaceSessionDraft;
  isStarting: boolean;
  submit: ReturnType<typeof useNewSessionDraftLaunch>["submit"];
  setPreSaveError: (error: Error | null) => void;
}) {
  const connection = useClientConnection();
  const draftStore = connection.drafts.newWorkspaceSessions;
  const draftId = draft.id;

  const switchWorkspace = useCallback(
    (nextWorkspaceId: string) => {
      if (nextWorkspaceId === workspaceId || isStarting) {
        return { switched: false, removedReferenceCount: 0 };
      }
      setPreSaveError(null);
      const { removedReferenceCount } = draftStore.switchWorkspace(draftId, nextWorkspaceId);
      if (removedReferenceCount > 0) {
        const suffix = removedReferenceCount === 1 ? "" : "s";
        connection.feedback.show("info", `${removedReferenceCount} reference${suffix} removed`, {
          description: "They belong to the previous workspace.",
        });
      }
      return { switched: true, removedReferenceCount };
    },
    [connection.feedback, draftId, draftStore, isStarting, setPreSaveError, workspaceId],
  );

  const discardPolicy: DraftDiscardPolicy = isStarting
    ? "blocked"
    : draft.lifecycle === "untouched"
      ? "immediate"
      : "confirm";

  return useMemo(
    () => ({
      submit,
      switchWorkspace,
      discardPolicy,
    }),
    [discardPolicy, submit, switchWorkspace],
  );
}

/**
 * Deep shared controller for a new workspace session draft across desktop and mobile.
 * Adds the option queries, option projections, and workspace switching of the draft store to the
 * draft launch.
 */
export function useWorkspaceSessionDraftCore({
  checkout,
  runnerBlockedReason,
  draft,
  composer,
  isHostConnected = true,
  resolveModelReadiness,
  reserveSessionId,
}: {
  /** The checkout of the workspace on the runner that runs the new session. */
  checkout: WorkspaceCheckoutRef | null;
  runnerBlockedReason?: string | null | undefined;
  draft: WorkspaceSessionDraft;
  composer?: AgentChatComposerDraft;
  isHostConnected?: boolean;
  resolveModelReadiness?: DraftModelReadinessResolver;
  /** The draft has session panels, which the session keeps under the same ID. */
  reserveSessionId?: boolean;
}) {
  const connection = useClientConnection();
  const draftStore = connection.drafts.newWorkspaceSessions;
  const includeBuiltinRoles = useHostCapability(REMOTE_WORKFLOW_DESIGNER_CAPABILITY);
  const draftId = draft.id;
  const { options } = draft;
  const { workspaceId } = draft;

  const roles = useQuery(customAgentRolesQueryOptions());
  const branches = useQuery(repoBranchesQueryOptions(checkout));
  const worktrees = useQuery({
    ...workspaceSessionWorktreesQueryOptions(checkout),
    enabled: !!checkout && options.location === "existing_worktree",
  });
  const rolesState = useDraftQueryReadState(roles);
  const branchesState = useDraftQueryReadState(branches);
  const worktreesState = useDraftQueryReadState(worktrees);
  const choices = useMemo(
    () => ({ options, roles: rolesState, branches: branchesState, worktrees: worktreesState }),
    [branchesState, options, rolesState, worktreesState],
  );

  const handleSelectModel = useCallback(
    (selectedModel: AgentSessionModelSelection | null) => {
      draftStore.updateOptions(draftId, { selectedModel });
    },
    [draftId, draftStore],
  );
  const launchDraftId = useCallback(() => draftId, [draftId]);
  const isDraftAlive = useCallback(
    () => draftStore.getDraft(draftId) !== null,
    [draftId, draftStore],
  );
  const launch = useNewSessionDraftLaunch({
    checkout,
    workspaceId,
    runnerBlockedReason,
    draftId,
    launchDraftId,
    composer: composer ?? draft.composer,
    choices,
    selectedModel: options.selectedModel,
    onSelectModel: handleSelectModel,
    isHostConnected,
    resolveModelReadiness,
    isDraftAlive,
    reserveSessionId,
  });
  const { validation, startup, setPreSaveError } = launch;

  const composerPersistence = useMemo(
    () => draftStore.composerPersistence(draftId),
    [draftId, draftStore],
  );

  const optionsModel = useDraftOptionsModel({
    draftId,
    options: draft.options,
    repoConfig: launch.repoConfig,
    roles,
    branches,
    worktrees,
    effectiveTargetBranch: validation.effectiveTargetBranch,
    fieldErrors: validation.fieldErrors,
    setPreSaveError,
    includeBuiltinRoles,
  });

  const actions = useDraftActions({
    workspaceId,
    draft,
    isStarting: startup.isStarting,
    submit: launch.submit,
    setPreSaveError,
  });

  return {
    defaultModelSelection: launch.defaultModelSelection,
    model: launch.model,
    composerPersistence,
    promptInput: launch.promptInput,
    validation,
    optionsModel,
    startup,
    actions,
    sessionMentionScope: launch.sessionMentionScope,
    preSaveError: launch.preSaveError,
    setPreSaveError,
    hostValidationError: launch.hostValidationError,
  };
}
