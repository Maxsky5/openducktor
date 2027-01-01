import {
  deriveWorkspaceNameFromRepoPath,
  proposeWorkspaceId,
  uniquifyWorkspaceId,
} from "@openducktor/frontend-core/workspaces/checkout-setup";
import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import {
  DEFAULT_BRANCH_AUTO_UPDATE,
  type GitTargetBranch,
  type WorkspacePathResolution,
  type WorkspaceRef,
  type WorkspaceRecord,
  type WorkspaceProviderSetupCommit,
  type WorkspaceProviderSetupProgress,
  type CloneProtocol,
  type CloneRepository,
} from "@openducktor/contracts";
import { cloneProtocolOf } from "@openducktor/core";
import { useReducer, useRef, useState } from "react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  normalizeNamingModelForSave,
  prepareModelDefaultsForSave,
} from "@openducktor/frontend-core/lib/repo-agent-defaults";
import type { RecommendedDefaultModelSelection } from "@openducktor/frontend-core/sessions/model-selection/recommended-default-model";
import type { WorkspaceModelDefaultsDraft } from "@/types/state-slices";
import { useWorkspaceCreationTargetBranch } from "./use-workspace-creation-target-branch";
import type { CloneRepositoryFinder } from "./use-clone-repository";
import {
  useWorkspaceProviderSetup,
  type WorkspaceProviderSetupController,
} from "./use-workspace-provider-setup";

function creationAvailability(
  state: State,
  provider: WorkspaceProviderSetupController,
  disabled: boolean,
  cloning: boolean,
  continuing: boolean,
) {
  const submitting = state.progress !== "idle";
  const locked = disabled || submitting || cloning;
  const busy = locked || provider.pending !== null;
  const canAbandon =
    !locked && !provider.isCancelling && (provider.pending === null || provider.isStartingSignIn);
  const canGoBack =
    state.stage !== "repository" &&
    state.commitStatus !== "complete" &&
    !(state.stage === "details" && state.createdWorkspace) &&
    (!busy || (provider.isStartingSignIn && canAbandon));
  return {
    submitting,
    busy,
    canAbandon,
    canGoBack,
    // Background provider checks leave the name and branch editable.
    fieldsLocked: locked || continuing || (state.stage !== "details" && provider.pending !== null),
  };
}

export function useWorkspaceCreation({
  workspaces,
  commitWorkspaceProviderSetup,
  disabled = false,
  onSubmittingChange,
  onSuccess,
  resolveRepoPath,
  onReopenClosedWorkspace,
  runWorkspaceChange,
}: WorkspaceCreationFormProps) {
  const [state, dispatch] = useReducer(reducer, initialState);
  const provider = useWorkspaceProviderSetup();
  const runner = useRunnerSelection(undefined, null, provider.session?.runnerId);
  const [linkWorkspace, setLinkWorkspace] = useState<WorkspaceRecord | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const canLinkAnotherRunner = runner.options.some(
    (candidate) => candidate.runnerId !== runner.runnerId && candidate.status === "online",
  );
  const [cloning, setCloning] = useState(false);
  const [cloneProtocol, setCloneProtocol] = useState<CloneProtocol>();
  const [continuing, setContinuing] = useState(false);
  const { defaultTargetBranch, targetBranches } = useWorkspaceCreationTargetBranch(
    state.stage === "details" ? provider.session : null,
    state.defaultTargetBranch,
  );
  const resolvingRepo = useRef(false);
  const submitInFlight = useRef(false);
  const existingIds = new Set(workspaces.map((workspace) => workspace.workspaceId));
  const validationIssue = workspaceDetailsIssue(
    state,
    workspaces,
    existingIds,
    provider.session?.runnerId,
  );
  const validationError = validationIssue?.message ?? null;
  const availability = creationAvailability(state, provider, disabled, cloning, continuing);
  const { busy, submitting } = availability;
  // Continue saves the branch, because the setup can end before a retry of the submit.
  const continueTargetBranch =
    !busy && state.stage === "details" && !validationError ? defaultTargetBranch : null;
  const runChange =
    runWorkspaceChange ??
    (async (change: () => Promise<void>) => {
      await change();
      return true;
    });

  const confirmRepo = async (
    repoPath: string,
    repository?: CloneRepository,
    finder?: CloneRepositoryFinder,
  ): Promise<void> => {
    if (busy || submitInFlight.current || resolvingRepo.current || state.createdWorkspace) return;
    resolvingRepo.current = true;
    if (repository) setCloning(true);
    try {
      const runnerId = runner.runnerId ?? undefined;
      const resolution = repository ? undefined : await resolveRepoPath?.(repoPath, runnerId);
      if (resolution?.kind === "removing") {
        throw new Error(
          `Workspace removal is incomplete for ${resolution.removal.workspace.workspaceName}. Retry removal from the workspace rail.`,
        );
      }
      if (resolution?.kind === "open") {
        throw new Error(
          `Repository is already configured as ${resolution.workspace.workspaceName}.`,
        );
      }
      if (resolution?.kind === "closed") {
        if (!onReopenClosedWorkspace || !runnerId)
          throw new Error("Cannot reopen this workspace from here.");
        if (!(await provider.discard()))
          throw new Error("Retry provider setup cleanup before reopening this workspace.");
        dispatch({ type: "reset" });
        if (!(await runChange(() => onReopenClosedWorkspace(resolution.workspace, runnerId))))
          return;
        await onSuccess?.(resolution.workspace);
        return;
      }
      const setup = await provider.begin(repoPath, repository, runnerId, finder);
      setCloneProtocol(repository && cloneProtocolOf(repository.url));
      const workspaceName = deriveWorkspaceNameFromRepoPath(setup.repoPath);
      dispatch({
        type: "repo",
        repoPath: setup.repoPath,
        workspaceName,
        workspaceId: uniquifyWorkspaceId(proposeWorkspaceId(workspaceName), existingIds),
      });
    } finally {
      resolvingRepo.current = false;
      if (repository) setCloning(false);
    }
  };

  /** Opens the models step after the provider step succeeds. */
  const continueAfter = async (provide: () => Promise<boolean>): Promise<void> => {
    if (!continueTargetBranch) return;
    setContinuing(true);
    try {
      if (!(await provide())) return;
      dispatch({ type: "defaultTargetBranch", targetBranch: continueTargetBranch });
      dispatch({ type: "stage", stage: "models" });
    } finally {
      setContinuing(false);
    }
  };

  const abandon = async (): Promise<boolean> => {
    if (submitInFlight.current || submitting || disabled || resolvingRepo.current) return false;
    if (!(await provider.discard())) return false;
    dispatch({ type: "reset" });
    return true;
  };

  const submit = async (
    fallbackDefaultModel?: RecommendedDefaultModelSelection | null,
  ): Promise<void> => {
    const targetBranch = state.defaultTargetBranch;
    if (
      submitInFlight.current ||
      disabled ||
      state.stage !== "models" ||
      !state.repoPath ||
      validationError ||
      !targetBranch
    )
      return;
    submitInFlight.current = true;
    onSubmittingChange?.(true);
    dispatch({ type: "error", error: null, stage: null });
    dispatch({ type: "progress", value: "creating" });
    try {
      let created = state.createdWorkspace;
      const completed = await runChange(async () => {
        // A lost acknowledgement can remove the host setup before its reply arrives.
        if (state.commitStatus === "complete") return;
        const modelDraftToSave =
          !state.defaultModelTouched && !state.modelDraft.defaultModel && fallbackDefaultModel
            ? { ...state.modelDraft, defaultModel: { ...fallbackDefaultModel } }
            : state.modelDraft;
        const namingModel = normalizeNamingModelForSave(modelDraftToSave.namingModel);
        const commitInput: Omit<WorkspaceProviderSetupCommit, "setupId" | "revision"> = {
          workspaceId: state.workspaceId.trim(),
          workspaceName: state.workspaceName.trim(),
          defaultTargetBranch: targetBranch,
          ...(state.updatesBranch && {
            branchAutoUpdate: { ...DEFAULT_BRANCH_AUTO_UPDATE, enabled: true },
          }),
          ...prepareModelDefaultsForSave(modelDraftToSave),
        };
        if (namingModel) {
          commitInput.namingModel = namingModel;
        }
        const outcome = await provider.commit(commitInput, async (input) => {
          dispatch({ type: "commitAttempted" });
          return commitWorkspaceProviderSetup(input);
        });
        if (outcome.workspace) {
          created = outcome.workspace;
          dispatch({ type: "created", workspace: outcome.workspace });
        }
        if (outcome.error || outcome.phase !== "complete")
          throw new Error(
            outcome.error ??
              "Workspace creation is incomplete. Read saved creation progress and retry.",
          );
        dispatch({ type: "committed" });
      });
      if (!completed) return;
      dispatch({ type: "progress", value: "finishing" });
      await provider.complete();
      if (state.linkAnotherRunner && created) {
        setLinkWorkspace(created);
        setLinkOpen(true);
      } else
        await onSuccess?.({
          workspaceId: state.createdWorkspace?.workspaceId ?? state.workspaceId.trim(),
        });
    } catch (cause) {
      dispatch({ type: "error", error: errorMessage(cause), stage: "models" });
    } finally {
      submitInFlight.current = false;
      dispatch({ type: "progress", value: "idle" });
      onSubmittingChange?.(false);
    }
  };

  return {
    provider,
    runner,
    cloning,
    chooseRunner: async (id: string) => {
      if (busy || resolvingRepo.current || id === runner.runnerId) return;
      if (provider.session && !(await provider.discard())) return;
      dispatch({ type: "reset", source: state.source });
      runner.select(id);
    },
    clone: (repository: CloneRepository, destination: string, finder?: CloneRepositoryFinder) =>
      confirmRepo(destination, repository, finder),
    recoverCreation: async () => {
      if (busy || submitInFlight.current || state.commitStatus !== "attempted") return;
      try {
        const saved = await provider.recover();
        if (!saved) return;
        if (saved.progress.workspace)
          dispatch({ type: "created", workspace: saved.progress.workspace });
        dispatch({
          type: "error",
          error:
            saved.progress.error ??
            (saved.progress.registrationSaved
              ? "Workspace and settings are saved. Retry to complete creation."
              : "No workspace was created. Retry creation."),
          stage: "models",
        });
      } catch (cause) {
        dispatch({ type: "error", error: errorMessage(cause), stage: "models" });
      }
    },
    abandon,
    stage: state.stage,
    repoPath: state.repoPath,
    /** The checkout of the new workspace on the runner of its provider setup. */
    checkout: provider.session
      ? {
          workspaceId: state.workspaceId,
          runnerId: provider.session.runnerId,
          repoPath: provider.session.repoPath,
        }
      : null,
    workspaceName: state.workspaceName,
    workspaceId: state.workspaceId,
    defaultTargetBranch,
    targetBranches,
    defaultModelTouched: state.defaultModelTouched,
    modelDraft: state.modelDraft,
    createdWorkspaceId: state.createdWorkspace?.workspaceId ?? null,
    canLinkAnotherRunner,
    linkAnotherRunner: state.linkAnotherRunner,
    setLinkAnotherRunner: (value: boolean) => dispatch({ type: "link", value }),
    linkWorkspace,
    linkOpen,
    /** How the new workspace was cloned. Undefined for an existing folder. */
    cloneProtocol,
    finishLink: async () => {
      if (!linkWorkspace) return;
      setLinkOpen(false);
      try {
        await onSuccess?.({ workspaceId: linkWorkspace.workspaceId });
      } catch (cause) {
        dispatch({ type: "error", error: errorMessage(cause), stage: "models" });
        dispatch({ type: "link", value: false });
        setLinkWorkspace(null);
      }
    },
    committed: state.commitStatus === "complete",
    canRecoverCreation: state.commitStatus === "attempted",
    source: state.source,
    ...availability,
    progress: state.progress,
    validationError,
    /** The field that `validationError` names, so the form can mark it. */
    invalidField: validationIssue?.field ?? null,
    error: state.errorStage === state.stage ? state.error : null,
    chooseSource: (source: WorkspaceCreationSource) => {
      if (!busy) dispatch({ type: "source", source });
    },
    confirmRepo,
    back: () => {
      if (!availability.canGoBack) return;
      if (provider.isStartingSignIn) {
        void abandon();
        return;
      }
      dispatch({ type: "stage", stage: state.stage === "models" ? "details" : "repository" });
    },
    /** Whether the details step is complete and Continue can open the models step. */
    canContinue: continueTargetBranch !== null,
    /** Continue waits for the provider check. */
    continuing,
    /** Checks the Git provider, then opens the models step. */
    next: () =>
      continueAfter(async () => (await provider.isReady()) || (await provider.check()) === true),
    /** Continues without a Git provider. */
    skipProvider: () => continueAfter(async () => (await provider.skip()) === true),
    updateWorkspaceId: (workspaceId: string) =>
      dispatch({ type: "id", workspaceId: workspaceId.trim() }),
    updateWorkspaceName: (workspaceName: string) =>
      dispatch({
        type: "name",
        workspaceName,
        workspaceId: state.editedId
          ? state.workspaceId
          : uniquifyWorkspaceId(proposeWorkspaceId(workspaceName), existingIds),
      }),
    updateDefaultTargetBranch: (targetBranch: GitTargetBranch) =>
      dispatch({ type: "defaultTargetBranch", targetBranch }),
    updatesBranch: state.updatesBranch,
    setUpdatesBranch: (value: boolean) => dispatch({ type: "updatesBranch", value }),
    updateModelDraft: (
      updater: (current: WorkspaceModelDefaultsDraft) => WorkspaceModelDefaultsDraft,
    ) => dispatch({ type: "models", updater }),
    clearDefaultModel: () => dispatch({ type: "clearDefaultModel" }),
    submit,
  };
}

const WORKSPACE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A details field that the form can mark. */
type WorkspaceDetailsField = "workspaceName" | "workspaceId";

/** `field` is null when no field of the form is at fault, such as a folder in use. */
type WorkspaceDetailsIssue = { field: WorkspaceDetailsField | null; message: string };

/** Why the workspace details cannot be saved, and which field to fix, or null. */
const workspaceDetailsIssue = (
  state: State,
  workspaces: WorkspaceRecord[],
  existingIds: Set<string>,
  runnerId: string | undefined,
): WorkspaceDetailsIssue | null => {
  if (!state.repoPath || state.createdWorkspace) return null;
  const duplicateRepo = workspaces.find((workspace) =>
    workspace.checkouts.some(
      (row) => row.runnerId === runnerId && row.checkout?.repoPath === state.repoPath,
    ),
  );
  if (duplicateRepo)
    return {
      field: null,
      message: `Repository is already configured as ${duplicateRepo.workspaceName}.`,
    };
  if (!state.workspaceName.trim())
    return { field: "workspaceName", message: "Workspace name cannot be blank." };
  const workspaceId = state.workspaceId.trim();
  if (!WORKSPACE_ID_PATTERN.test(workspaceId))
    return {
      field: "workspaceId",
      message: "Workspace ID must contain only lowercase letters, digits, and single dashes.",
    };
  if (existingIds.has(workspaceId))
    return { field: "workspaceId", message: `Workspace ID already exists: ${workspaceId}` };
  return null;
};
export type WorkspaceCreationStage = "repository" | "details" | "models";

/** Where the repository of the new workspace comes from. */
type WorkspaceCreationSource = "folder" | "clone";

const emptyModelDraft = (): WorkspaceModelDefaultsDraft => ({
  defaultModel: undefined,
  namingModel: undefined,
  agentDefaults: {},
});

type State = {
  stage: WorkspaceCreationStage;
  source: WorkspaceCreationSource;
  repoPath: string;
  workspaceName: string;
  workspaceId: string;
  /**
   * The branch that the user chose, or the effective branch that Continue saved. Null shows the
   * repository default.
   */
  defaultTargetBranch: GitTargetBranch | null;
  /** The new workspace keeps its default target branch current. */
  updatesBranch: boolean;
  editedId: boolean;
  defaultModelTouched: boolean;
  modelDraft: WorkspaceModelDefaultsDraft;
  createdWorkspace: WorkspaceRecord | null;
  linkAnotherRunner: boolean;
  commitStatus: "not_attempted" | "attempted" | "complete";
  progress: "idle" | "creating" | "finishing";
  error: string | null;
  errorStage: WorkspaceCreationStage | null;
};

type Action =
  | { type: "reset"; source?: WorkspaceCreationSource }
  | { type: "source"; source: WorkspaceCreationSource }
  | { type: "repo"; repoPath: string; workspaceName: string; workspaceId: string }
  | { type: "stage"; stage: WorkspaceCreationStage }
  | { type: "name"; workspaceName: string; workspaceId: string }
  | { type: "id"; workspaceId: string }
  | { type: "defaultTargetBranch"; targetBranch: GitTargetBranch }
  | { type: "updatesBranch"; value: boolean }
  | {
      type: "models";
      updater: (current: WorkspaceModelDefaultsDraft) => WorkspaceModelDefaultsDraft;
    }
  | { type: "clearDefaultModel" }
  | { type: "created"; workspace: WorkspaceRecord }
  | { type: "link"; value: boolean }
  | { type: "committed" }
  | { type: "commitAttempted" }
  | { type: "progress"; value: State["progress"] }
  | { type: "error"; error: string | null; stage: WorkspaceCreationStage | null };

const initialState: State = {
  stage: "repository",
  source: "folder",
  repoPath: "",
  workspaceName: "",
  workspaceId: "",
  defaultTargetBranch: null,
  updatesBranch: false,
  editedId: false,
  defaultModelTouched: false,
  modelDraft: emptyModelDraft(),
  createdWorkspace: null,
  linkAnotherRunner: false,
  commitStatus: "not_attempted",
  progress: "idle",
  error: null,
  errorStage: null,
};

const reducer = (state: State, action: Action): State => {
  switch (action.type) {
    case "reset":
      return {
        ...initialState,
        source: action.source ?? "folder",
      };
    case "source":
      return { ...state, source: action.source, error: null };
    case "repo":
      if (state.repoPath === action.repoPath) {
        return { ...state, stage: "details", source: "folder", error: null };
      }
      return {
        ...state,
        ...action,
        stage: "details",
        source: "folder",
        defaultTargetBranch: null,
        updatesBranch: false,
        editedId: false,
        defaultModelTouched: false,
        modelDraft: emptyModelDraft(),
        commitStatus: "not_attempted",
        error: null,
      };
    case "stage":
      return { ...state, stage: action.stage, error: null };
    case "name":
      return { ...state, workspaceName: action.workspaceName, workspaceId: action.workspaceId };
    case "id":
      return { ...state, workspaceId: action.workspaceId, editedId: true };
    case "defaultTargetBranch":
      return { ...state, defaultTargetBranch: action.targetBranch };
    case "updatesBranch":
      return { ...state, updatesBranch: action.value };
    case "models": {
      const nextModelDraft = action.updater(state.modelDraft);
      return {
        ...state,
        defaultModelTouched:
          state.defaultModelTouched ||
          nextModelDraft.defaultModel !== state.modelDraft.defaultModel,
        modelDraft: nextModelDraft,
        error: null,
      };
    }
    case "clearDefaultModel":
      return {
        ...state,
        defaultModelTouched: true,
        modelDraft: { ...state.modelDraft, defaultModel: undefined },
        error: null,
      };
    case "created":
      return { ...state, createdWorkspace: action.workspace };
    case "link":
      return { ...state, linkAnotherRunner: action.value };
    case "commitAttempted":
      return { ...state, commitStatus: "attempted" };
    case "committed":
      return { ...state, commitStatus: "complete" };
    case "progress":
      return { ...state, progress: action.value };
    case "error":
      return { ...state, error: action.error, errorStage: action.stage };
  }
};

type WorkspaceCreationFormProps = {
  workspaces: WorkspaceRecord[];
  commitWorkspaceProviderSetup: (
    input: WorkspaceProviderSetupCommit,
  ) => Promise<WorkspaceProviderSetupProgress>;
  disabled?: boolean;
  onSubmittingChange?: (submitting: boolean) => void;
  onSuccess?: (scope: WorkspaceRef) => void | Promise<void>;
  resolveRepoPath?: (repoPath: string, runnerId?: string) => Promise<WorkspacePathResolution>;
  onReopenClosedWorkspace?: (workspace: WorkspaceRecord, runnerId: string) => Promise<void>;
  runWorkspaceChange?: (change: () => Promise<void>) => Promise<boolean>;
};

export type WorkspaceCreationController = ReturnType<typeof useWorkspaceCreation>;
