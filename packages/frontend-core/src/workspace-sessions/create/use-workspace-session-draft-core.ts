import { sessionDraftWorkFolder, workFolderDirectory } from "../session-work-folder";
import { hasRepository } from "../../workspaces/workspace-functions";
import { readableWorkspace, type WorkspaceRunnerRef } from "../../workspaces/workspace-runner";
import {
  type AgentSessionModelSelection,
  type CustomAgentRole,
  type GitBranch,
  type GitTargetBranch,
  type RepoConfig,
  type ReusablePrompt,
  type SessionMcpServerOverrides,
  type WorkspaceSession,
  type WorkspaceSessionLocation,
  type WorkspaceSessionWorktreeInput,
  type WorkspaceSessionWorktreesListResult,
} from "@openducktor/contracts";
import type { AgentModelSelection, AgentUserMessagePart } from "@openducktor/core";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ClientConnection } from "../../connection/client-connection";
import { useClientConnection } from "../../connection/client-connection-react";
import type { AgentSessionIdentity } from "../../types/agent-orchestrator";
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
  workspaceQueryKeys,
} from "../../queries/workspace";
import {
  customAgentRolesQueryOptions,
  workspaceSessionWorktreesQueryOptions,
} from "../../queries/workspace-sessions";
import { useSessionMcpCapability } from "../../session-mcp/session-mcp-capabilities";
import { useSessionPromptInput } from "../../sessions/composer/prompt-input/use-session-prompt-input";
import { useSessionMentionScope } from "../../sessions/composer/session-mentions";
import {
  useAgentOperationsContext,
  useAgentSessionsContext,
} from "../../sessions/session-contexts";
import { workspaceSessionIdentity } from "../../sessions/agent-orchestrator/session-read-model/workspace-session-records";
import {
  chooseNextSessionModel,
  giveNextModelToSession,
  useChatStart,
  useNextSessionModel,
} from "../../sessions/startup/use-chat-start";
import { repoDefaultModelSelectionFor } from "../../sessions/session-start-selection";
import { savedWorkspaceRecordOf } from "../../sessions/startup/startup-navigation";
import {
  type StartupAttempt,
  useDraftStartupField,
  useDraftStartupPending,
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
const NO_BRANCHES: GitBranch[] = [];

function useDraftQueryReadState<Data>(query: UseQueryResult<Data>): DraftQueryReadState<Data> {
  const { isPending, isError, error, data } = query;
  return useMemo(
    () => ({
      isPending,
      errorMessage: isError ? errorMessage(error) : null,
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
  onChangeMcpServerOverrides: (mcpServerOverrides: SessionMcpServerOverrides | undefined) => void;
};

type DraftOptionHandlers = Pick<
  WorkspaceSessionDraftOptionsModel,
  Extract<keyof WorkspaceSessionDraftOptionsModel, `on${string}`>
>;

export type WorkspaceSessionDraftStartupState = {
  attemptId: string | null;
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
  /** The start lasts until the returned promise resolves, so a view can open the session later. */
  onBoundRecord?: (record: WorkspaceSession, startupAttemptId: string) => Promise<void>;
};

const projectExistingWorktreeChoices = (
  worktrees: WorkspaceSessionWorktreesListResult | undefined,
  isListCurrent: boolean,
  selectedDirectory: string | null,
  isOffline: boolean,
): DraftExistingWorktreeChoice[] => {
  const entries = worktrees?.worktrees ?? [];
  const choices: DraftExistingWorktreeChoice[] = entries.map((entry) => ({
    value: entry.workingDirectory,
    label: worktreeFolderName(entry.workingDirectory),
    branchName: entry.branchName,
    description: entry.branchName ?? "Detached HEAD",
  }));
  if (
    selectedDirectory !== null &&
    (isListCurrent || isOffline) &&
    !entries.some((entry) => entry.workingDirectory === selectedDirectory)
  ) {
    choices.push({
      value: selectedDirectory,
      label: worktreeFolderName(selectedDirectory),
      branchName: null,
      description: isOffline ? "" : "No longer available",
      disabled: true,
    });
  }
  return choices;
};

function useDraftOptionsModel({
  draftId,
  isOffline,
  options,
  repoConfig,
  roles,
  branches,
  worktrees,
  effectiveTargetBranch,
  fieldErrors,
  setPreSaveError,
}: {
  draftId: string;
  /** No read runs, so the choices are the last known ones, or only the selected one. */
  isOffline: boolean;
  options: WorkspaceSessionDraftOptions;
  repoConfig: UseQueryResult<RepoConfig>;
  roles: UseQueryResult<CustomAgentRole[]>;
  branches: UseQueryResult<GitBranch[]>;
  worktrees: UseQueryResult<WorkspaceSessionWorktreesListResult>;
  effectiveTargetBranch: GitTargetBranch | null;
  fieldErrors: WorkspaceSessionDraftFieldErrors;
  setPreSaveError: (error: Error | null) => void;
}): WorkspaceSessionDraftOptionsModel {
  const { drafts } = useClientConnection();
  const draftStore = drafts.newWorkspaceSessions;

  const handlers = useMemo<DraftOptionHandlers>(() => {
    const update = (patch: Partial<WorkspaceSessionDraftOptions>): void => {
      setPreSaveError(null);
      draftStore.updateOptions(draftId, patch);
    };
    return {
      onSelectLocation: (location) => update({ location }),
      onSelectTargetBranch: (targetBranch) => update({ targetBranch }),
      onChangeWorktree: (worktree) => update({ worktree }),
      onSelectExistingWorktree: (existingWorktreeDirectory) =>
        update({ existingWorktreeDirectory }),
      onSelectRole: (roleId) =>
        update({ customAgentRoleId: roleId === NO_CUSTOM_AGENT_ROLE ? null : roleId }),
      onChangeMcpServerOverrides: (mcpServerOverrides) => update({ mcpServerOverrides }),
    };
  }, [draftId, draftStore, setPreSaveError]);

  const defaultTargetBranch = repoConfig.data?.defaultTargetBranch ?? null;
  const knownBranches = branches.data ?? (isOffline ? NO_BRANCHES : undefined);
  const targetBranchChoices = useMemo(
    () =>
      knownBranches
        ? sessionComparisonOptions(knownBranches, effectiveTargetBranch, {
            allowUpstream: options.location === "local_repo_root",
            defaultTarget: defaultTargetBranch,
          })
        : undefined,
    [knownBranches, defaultTargetBranch, effectiveTargetBranch, options.location],
  );
  const roleChoices = useMemo(
    () => projectRoleChoices(roles.data, options.customAgentRoleId),
    [options.customAgentRoleId, roles.data],
  );
  const selectedRoleName = useMemo(
    () => selectedWorkspaceSessionRoleName(roles.data, options.customAgentRoleId),
    [options.customAgentRoleId, roles.data],
  );
  const existingWorktreeChoices = useMemo(
    () =>
      projectExistingWorktreeChoices(
        worktrees.data,
        worktrees.isSuccess,
        options.existingWorktreeDirectory,
        isOffline,
      ),
    [isOffline, options.existingWorktreeDirectory, worktrees.data, worktrees.isSuccess],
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

  return {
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
    ...handlers,
  };
}

type DraftModelReadinessResolver = (input: {
  model: ReturnType<typeof useWorkspaceSessionCreateModel>;
  defaultModelSelection: AgentModelSelection | null;
  repoConfig: UseQueryResult<RepoConfig>;
}) => WorkspaceSessionDraftModelReadiness;

const attemptIdOf = (attempt: StartupAttempt | null): string | null => attempt?.id ?? null;
const submittedComposerOf = (attempt: StartupAttempt | null): AgentChatComposerDraft | null =>
  attempt?.submittedComposer ?? null;

function useDraftStartupState(draftId: string | null): WorkspaceSessionDraftStartupState {
  // The chat start has the first message while its files upload, before the start has an attempt.
  const launching = useChatStart(draftId)?.firstMessage ?? null;
  const attemptId = useDraftStartupField(draftId, attemptIdOf);
  const attemptComposer = useDraftStartupField(draftId, submittedComposerOf);
  const isAttemptPending = useDraftStartupPending(draftId);
  const hasAttempt = attemptId !== null;
  const isStarting = isAttemptPending || launching !== null;
  const showingTranscript = isStarting || hasAttempt;
  return useMemo(
    () => ({
      attemptId,
      isAttemptPending,
      isStarting,
      showingTranscript,
      readOnlyReason: resolveDraftReadOnlyReason({ isStarting, hasActiveAttempt: hasAttempt }),
      submittedComposer: attemptComposer ?? launching,
    }),
    [
      attemptComposer,
      attemptId,
      hasAttempt,
      isAttemptPending,
      isStarting,
      launching,
      showingTranscript,
    ],
  );
}

/**
 * The repository settings of the checkout. An offline runner cannot read them, so its last known
 * settings show, or else the settings that the server has.
 */
function useDraftRepoConfig(workspaceId: string, target: WorkspaceRunnerRef | null) {
  const queryClient = useQueryClient();
  const runnerId = target?.runnerId ?? null;
  const isOffline = target !== null && readableWorkspace(target) === null;
  const isKnown =
    queryClient.getQueryData(workspaceQueryKeys.repoConfig(workspaceId, runnerId)) !== undefined;
  return useQuery({
    ...repoConfigQueryOptions(workspaceId, isOffline && !isKnown ? null : runnerId),
    enabled: !isOffline || !isKnown,
  });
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

/** Whether the host and the runner can take a start now, and else what the user must wait for. */
const draftConnection = ({
  isHostConnected,
  hasCheckout,
  hasRuntime,
  runnerBlockedReason,
  runtimeReadiness,
}: {
  isHostConnected: boolean;
  /** False without a runner, or while the runner cannot work for the workspace. */
  hasCheckout: boolean;
  hasRuntime: boolean;
  runnerBlockedReason: string | null | undefined;
  runtimeReadiness: Pick<ReturnType<typeof useRuntimeReadiness>, "state" | "message">;
}) => {
  const { state, message } = runtimeReadiness;
  const hostMessage = isHostConnected
    ? message
    : "Wait for the host connection before starting a session.";
  return {
    // The last known models show before their runtime is ready again, so they do not prove a start.
    isConnected: isHostConnected && (hasRuntime ? state === "ready" : state !== "blocked"),
    connectionBlockedReason: hasCheckout
      ? hostMessage
      : (runnerBlockedReason ?? "Select an online runner."),
  };
};

/** The bound session of a finished launch, also when only the reply of the host was lost. */
const startedSessionOf = (
  { startupAttempts }: Pick<ClientConnection, "startupAttempts">,
  { startupAttemptId, result }: WorkspaceSessionDraftLaunchOutcome,
): AgentSessionIdentity | null => {
  const record =
    result?.record ?? savedWorkspaceRecordOf(startupAttempts.getAttempt(startupAttemptId));
  return record ? workspaceSessionIdentity(record) : null;
};

/**
 * The launch of a new session draft: its model, runtime readiness, prompt catalogs, check, startup
 * status, and first send. The New Workspace Session draft and the Workflow designer chat use it.
 */
export function useNewSessionDraftLaunch({
  target,
  workspaceId,
  runnerBlockedReason,
  draftId,
  launchDraftId,
  composer,
  choices,
  selectedModel,
  onSelectModel,
  isModelValidationPending = false,
  onConfirmModelValidation,
  isHostConnected = true,
  resolveModelReadiness,
  isDraftAlive,
  decorateParts,
  reserveSessionId = false,
}: {
  /** The workspace on the runner that runs the new session, a stable object. */
  target: WorkspaceRunnerRef | null;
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
  isModelValidationPending?: boolean;
  onConfirmModelValidation?: () => void;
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
  const { options } = choices;
  const checkout = readableWorkspace(target);
  const runnerId = target?.runnerId ?? null;
  // A new session has no session yet, so every session of the workspace can be mentioned.
  const repoPath = checkout ? checkout.repoPath : "";
  // A No project draft has no folder before its first message.
  const workingDirectory =
    repoPath &&
    (workFolderDirectory(sessionDraftWorkFolder({ workspaceId, options }, repoPath)) ?? repoPath);
  const sessionMentionScope = useSessionMentionScope(
    workspaceId,
    null,
    workingDirectory ?? undefined,
    runnerId,
  );

  const { preSaveError, setPreSaveError } = useWorkspacePreSaveError(workspaceId);
  const startup = useDraftStartupState(draftId);
  const { isStarting } = startup;
  const nextModel = useNextSessionModel(draftId);
  const { updateAgentSessionModel } = useAgentOperationsContext();

  const { data: reusablePrompts = EMPTY_PROMPTS } = useQuery({
    ...settingsSnapshotQueryOptions(),
    select: (settings) => settings.reusablePrompts,
  });
  const repoConfig = useDraftRepoConfig(workspaceId, target);
  const hasTarget = target !== null;
  const defaultModelSelection = useMemo(
    () =>
      hasTarget && repoConfig.data
        ? repoDefaultModelSelectionFor(toRepoSettingsInput(repoConfig.data))
        : null,
    [repoConfig.data, hasTarget],
  );

  const { chatStarts } = connection;
  const handleModelSelectionChange = useCallback(
    (selection: AgentModelSelection | null) => {
      // The start keeps the model of its send. The session takes the new one for the next message.
      if (isStarting) {
        if (draftId && selection) chooseNextSessionModel(connection, draftId, selection);
        return;
      }
      setPreSaveError(null);
      onSelectModel(
        selection?.runtimeKind ? { ...selection, runtimeKind: selection.runtimeKind } : null,
      );
    },
    [connection, draftId, isStarting, onSelectModel, setPreSaveError],
  );
  const modelControl = useMemo(
    () => ({
      selection: (isStarting ? nextModel : null) ?? selectedModel,
      onSelectionChange: handleModelSelectionChange,
      pendingValidation: !isStarting && isModelValidationPending,
      onConfirmValidation: onConfirmModelValidation,
    }),
    [
      handleModelSelectionChange,
      isModelValidationPending,
      isStarting,
      nextModel,
      onConfirmModelValidation,
      selectedModel,
    ],
  );
  const model = useWorkspaceSessionCreateModel(target, defaultModelSelection, modelControl);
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
  const { isConnected, connectionBlockedReason } = draftConnection({
    isHostConnected,
    hasCheckout: checkout !== null,
    hasRuntime: model.runtimeKind !== null,
    runnerBlockedReason,
    runtimeReadiness,
  });

  const repoConfigState = useDraftQueryReadState(repoConfig);
  const { goals } = promptInput;
  const validation = useMemo(
    () =>
      validateWorkspaceSessionDraft({
        ...choices,
        workspaceId,
        runnerId: checkout?.runnerId ?? null,
        isConnected,
        connectionBlockedReason,
        composer,
        repoConfig: repoConfigState,
        effectiveSelection: model.selection,
        selectedModelAvailable: modelReadiness.available,
        isModelCatalogLoading: modelReadiness.isLoading,
        runtimeSelectionError,
        hostValidationError,
        goals,
        supportsSessionMcp,
      }),
    [
      checkout?.runnerId,
      choices,
      composer,
      connectionBlockedReason,
      goals,
      hostValidationError,
      isConnected,
      model.selection,
      modelReadiness.available,
      modelReadiness.isLoading,
      repoConfigState,
      runtimeSelectionError,
      supportsSessionMcp,
      workspaceId,
    ],
  );

  // The send reads the latest check, as a click can come before the render of a new check.
  const latest = useRef({ validation, isStarting: startup.isStarting });
  useLayoutEffect(() => {
    latest.current = { validation, isStarting: startup.isStarting };
  }, [validation, startup.isStarting]);
  const { selectedModelEntry, selection: effectiveSelection } = model;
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
      const startingDraftId = launchDraftId();
      const endStart = chatStarts.begin(startingDraftId, {
        firstMessage: submittedComposer,
        model: effectiveSelection,
      });
      let opened: Promise<void> | undefined;
      try {
        const submitArgs: SubmitWorkspaceSessionDraftArgs = {
          connection,
          sessions,
          checkout,
          draftId: startingDraftId,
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
        if (onBoundRecord)
          submitArgs.onBoundRecord = (record, attemptId) => {
            opened = onBoundRecord(record, attemptId);
          };
        const outcome = await submitWorkspaceSessionDraft(submitArgs);
        // The user can choose another model until the session opens.
        await opened;
        // The chat of the session took the model already, unless the user looks at another page.
        const started = outcome && startedSessionOf(connection, outcome);
        if (started)
          giveNextModelToSession(connection, startingDraftId, started, updateAgentSessionModel);
        return outcome;
      } finally {
        endStart();
      }
    },
    [
      chatStarts,
      checkout,
      connection,
      decorateParts,
      effectiveSelection,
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
      updateAgentSessionModel,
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
  target,
  runnerBlockedReason,
  draft,
  composer,
  isHostConnected = true,
  resolveModelReadiness,
  reserveSessionId,
}: {
  /** The workspace on the runner that runs the new session, a stable object. */
  target: WorkspaceRunnerRef | null;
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
  const draftId = draft.id;
  const { options } = draft;
  const { workspaceId } = draft;

  const roles = useQuery(customAgentRolesQueryOptions());
  // An offline runner keeps the last branches and worktrees that the client read.
  const isReadable = readableWorkspace(target) !== null;
  const readsRepository = isReadable && hasRepository({ workspaceId });
  const branches = useQuery({ ...repoBranchesQueryOptions(target), enabled: readsRepository });
  const worktrees = useQuery({
    ...workspaceSessionWorktreesQueryOptions(target),
    enabled: readsRepository && options.location === "existing_worktree",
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
  const isModelValidationPending = useSyncExternalStore(
    draftStore.subscribe,
    () => draftStore.isModelValidationPending(draftId),
    () => false,
  );
  const handleConfirmModelValidation = useCallback(() => {
    draftStore.confirmModelValidation(draftId);
  }, [draftId, draftStore]);
  const launchDraftId = useCallback(() => draftId, [draftId]);
  const isDraftAlive = useCallback(
    () => draftStore.getDraft(draftId) !== null,
    [draftId, draftStore],
  );
  const launch = useNewSessionDraftLaunch({
    target,
    workspaceId,
    runnerBlockedReason,
    draftId,
    launchDraftId,
    composer: composer ?? draft.composer,
    choices,
    selectedModel: options.selectedModel,
    onSelectModel: handleSelectModel,
    isModelValidationPending,
    onConfirmModelValidation: handleConfirmModelValidation,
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
    isOffline: !isReadable,
    options: draft.options,
    repoConfig: launch.repoConfig,
    roles,
    branches,
    worktrees,
    effectiveTargetBranch: validation.effectiveTargetBranch,
    fieldErrors: validation.fieldErrors,
    setPreSaveError,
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
