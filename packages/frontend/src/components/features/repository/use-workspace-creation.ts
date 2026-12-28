import {
  deriveWorkspaceNameFromRepoPath,
  proposeWorkspaceId,
  uniquifyWorkspaceId,
} from "@openducktor/frontend-core/workspaces/checkout-setup";
import { useRunnerSelection, type RunnerChoice } from "@openducktor/frontend-core/queries/runners";
import { type WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import type {
  GitTargetBranch,
  WorkspacePathResolution,
  WorkspaceRef,
  WorkspaceRecord,
  WorkspaceProviderSetupCommit,
  WorkspaceProviderSetupProgress,
  CloneRepository,
} from "@openducktor/contracts";
import { useMemo, useReducer, useRef, useState } from "react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  normalizeNamingModelForSave,
  prepareModelDefaultsForSave,
} from "@openducktor/frontend-core/lib/repo-agent-defaults";
import type { RecommendedDefaultModelSelection } from "@openducktor/frontend-core/sessions/model-selection/recommended-default-model";
import type { WorkspaceModelDefaultsDraft } from "@/types/state-slices";
import {
  useWorkspaceCreationTargetBranch,
  type WorkspaceCreationTargetBranches,
} from "./use-workspace-creation-target-branch";
import {
  useWorkspaceProviderSetup,
  type WorkspaceProviderSetupController,
} from "./use-workspace-provider-setup";

function creationAvailability(
  state: State,
  provider: WorkspaceProviderSetupController,
  disabled: boolean,
  cloning: boolean,
) {
  const submitting = state.progress !== "idle";
  const locked = disabled || submitting || cloning;
  return {
    submitting,
    busy: locked || provider.pending !== null,
    canAbandon:
      !locked && !provider.isCancelling && (provider.pending === null || provider.isStartingSignIn),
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
  initialPickerOpen = false,
}: WorkspaceCreationFormProps & { initialPickerOpen?: boolean }): WorkspaceCreationController {
  const [state, dispatch] = useReducer(reducer, { ...initialState, pickerOpen: initialPickerOpen });
  const provider = useWorkspaceProviderSetup();
  const runner = useRunnerSelection(undefined, null, provider.session?.runnerId);
  const [cloning, setCloning] = useState(false);
  const { defaultTargetBranch, targetBranches } = useWorkspaceCreationTargetBranch(
    state.stage === "information" ? provider.session : null,
    state.defaultTargetBranch,
  );
  const resolvingRepo = useRef(false);
  const submitInFlight = useRef(false);
  const existingIds = useMemo(
    () => new Set(workspaces.map((workspace) => workspace.workspaceId)),
    [workspaces],
  );
  const validationIssue = workspaceDetailsIssue(
    state,
    workspaces,
    existingIds,
    provider.session?.runnerId,
  );
  const validationError = validationIssue?.message ?? null;
  const { submitting, busy, canAbandon } = creationAvailability(state, provider, disabled, cloning);
  // Continue saves the branch, because the setup can end before a retry of the submit.
  const continueTargetBranch =
    !busy && state.stage === "information" && !validationError ? defaultTargetBranch : null;
  const runChange =
    runWorkspaceChange ??
    (async (change: () => Promise<void>) => {
      await change();
      return true;
    });

  const confirmRepo = async (repoPath: string, repository?: CloneRepository): Promise<void> => {
    if (busy || submitInFlight.current || resolvingRepo.current || state.createdWorkspaceId) return;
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
        dispatch({ type: "reset", pickerOpen: state.pickerOpen });
        if (!(await runChange(() => onReopenClosedWorkspace(resolution.workspace, runnerId))))
          return;
        await onSuccess?.(resolution.workspace);
        return;
      }
      const setup = await provider.begin(repoPath, repository, runnerId);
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
          ...prepareModelDefaultsForSave(modelDraftToSave),
        };
        if (namingModel) {
          commitInput.namingModel = namingModel;
        }
        const outcome = await provider.commit(commitInput, async (input) => {
          dispatch({ type: "commitAttempted" });
          return commitWorkspaceProviderSetup(input);
        });
        if (outcome.workspace)
          dispatch({ type: "created", workspaceId: outcome.workspace.workspaceId });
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
      await onSuccess?.({ workspaceId: state.createdWorkspaceId ?? state.workspaceId.trim() });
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
    chooseRunner: async (id) => {
      if (busy || resolvingRepo.current || id === runner.runnerId) return;
      if (provider.session && !(await provider.discard())) return;
      dispatch({ type: "reset" });
      runner.select(id);
    },
    clone: (repository, destination) => confirmRepo(destination, repository),
    recoverCreation: async () => {
      if (busy || submitInFlight.current || state.commitStatus !== "attempted") return;
      try {
        const saved = await provider.recover();
        if (!saved) return;
        if (saved.progress.workspace)
          dispatch({ type: "created", workspaceId: saved.progress.workspace.workspaceId });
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
    abandon: async () => {
      if (submitInFlight.current || submitting || disabled || resolvingRepo.current) return false;
      if (!(await provider.discard())) return false;
      dispatch({ type: "reset" });
      return true;
    },
    continueProvider: async () => {
      if (!busy && (provider.status?.health?.available || (await provider.check())))
        dispatch({ type: "stage", stage: "information" });
    },
    skipProvider: async () => {
      if (!busy && (await provider.skip())) dispatch({ type: "stage", stage: "information" });
    },
    stage: state.stage,
    repoPath: state.repoPath,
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
    createdWorkspaceId: state.createdWorkspaceId,
    committed: state.commitStatus === "complete",
    canRecoverCreation: state.commitStatus === "attempted",
    pickerOpen: state.pickerOpen,
    submitting,
    progress: state.progress,
    busy,
    canAbandon,
    validationError,
    invalidField: validationIssue?.field ?? null,
    error: state.errorStage === state.stage ? state.error : null,
    openPicker: () => {
      if (!busy && !state.createdWorkspaceId) dispatch({ type: "picker", open: true });
    },
    closePicker: () => {
      if (!busy) dispatch({ type: "picker", open: false });
    },
    confirmRepo,
    reviewRepo: () => {
      if (!busy && state.repoPath) dispatch({ type: "stage", stage: "provider" });
    },
    back: () => {
      if (busy || state.commitStatus === "complete") return;
      if (state.stage === "models") dispatch({ type: "stage", stage: "information" });
      else if (state.stage === "information") dispatch({ type: "stage", stage: "provider" });
      else if (state.stage === "provider" && !state.createdWorkspaceId)
        dispatch({ type: "stage", stage: "repository" });
    },
    canContinue: continueTargetBranch !== null,
    next: () => {
      if (!continueTargetBranch) return;
      dispatch({ type: "defaultTargetBranch", targetBranch: continueTargetBranch });
      dispatch({ type: "stage", stage: "models" });
    },
    updateWorkspaceId: (workspaceId) => dispatch({ type: "id", workspaceId: workspaceId.trim() }),
    updateWorkspaceName: (workspaceName) =>
      dispatch({
        type: "name",
        workspaceName,
        workspaceId: state.editedId
          ? state.workspaceId
          : uniquifyWorkspaceId(proposeWorkspaceId(workspaceName), existingIds),
      }),
    updateDefaultTargetBranch: (targetBranch) =>
      dispatch({ type: "defaultTargetBranch", targetBranch }),
    updateModelDraft: (updater) => dispatch({ type: "models", updater }),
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
  if (!state.repoPath || state.createdWorkspaceId) return null;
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
export type WorkspaceCreationStage = "repository" | "provider" | "information" | "models";

const emptyModelDraft = (): WorkspaceModelDefaultsDraft => ({
  defaultModel: undefined,
  namingModel: undefined,
  agentDefaults: {},
});

type State = {
  stage: WorkspaceCreationStage;
  pickerOpen: boolean;
  repoPath: string;
  workspaceName: string;
  workspaceId: string;
  /**
   * The branch that the user chose, or the effective branch that Continue saved. Null shows the
   * repository default.
   */
  defaultTargetBranch: GitTargetBranch | null;
  editedId: boolean;
  defaultModelTouched: boolean;
  modelDraft: WorkspaceModelDefaultsDraft;
  createdWorkspaceId: string | null;
  commitStatus: "not_attempted" | "attempted" | "complete";
  progress: "idle" | "creating" | "saving" | "finishing";
  error: string | null;
  errorStage: WorkspaceCreationStage | null;
};

type Action =
  | { type: "reset"; pickerOpen?: boolean }
  | { type: "picker"; open: boolean }
  | { type: "repo"; repoPath: string; workspaceName: string; workspaceId: string }
  | { type: "stage"; stage: WorkspaceCreationStage; pickerOpen?: boolean }
  | { type: "name"; workspaceName: string; workspaceId: string }
  | { type: "id"; workspaceId: string }
  | { type: "defaultTargetBranch"; targetBranch: GitTargetBranch }
  | {
      type: "models";
      updater: (current: WorkspaceModelDefaultsDraft) => WorkspaceModelDefaultsDraft;
    }
  | { type: "clearDefaultModel" }
  | { type: "created"; workspaceId: string }
  | { type: "committed" }
  | { type: "commitAttempted" }
  | { type: "progress"; value: State["progress"] }
  | { type: "error"; error: string | null; stage: WorkspaceCreationStage | null };

const initialState: State = {
  stage: "repository",
  pickerOpen: false,
  repoPath: "",
  workspaceName: "",
  workspaceId: "",
  defaultTargetBranch: null,
  editedId: false,
  defaultModelTouched: false,
  modelDraft: emptyModelDraft(),
  createdWorkspaceId: null,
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
        pickerOpen: action.pickerOpen ?? false,
        modelDraft: emptyModelDraft(),
      };
    case "picker":
      return { ...state, pickerOpen: action.open, error: null };
    case "repo":
      if (state.repoPath === action.repoPath) {
        return { ...state, stage: "provider", pickerOpen: false, error: null };
      }
      return {
        ...state,
        ...action,
        stage: "provider",
        pickerOpen: false,
        defaultTargetBranch: null,
        editedId: false,
        defaultModelTouched: false,
        modelDraft: emptyModelDraft(),
        commitStatus: "not_attempted",
        error: null,
      };
    case "stage":
      return { ...state, stage: action.stage, pickerOpen: action.pickerOpen ?? false, error: null };
    case "name":
      return { ...state, workspaceName: action.workspaceName, workspaceId: action.workspaceId };
    case "id":
      return { ...state, workspaceId: action.workspaceId, editedId: true };
    case "defaultTargetBranch":
      return { ...state, defaultTargetBranch: action.targetBranch };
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
      return { ...state, createdWorkspaceId: action.workspaceId };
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

export type WorkspaceCreationController = {
  runner: RunnerChoice;
  cloning: boolean;
  chooseRunner: (id: string) => Promise<void>;
  clone: (repository: CloneRepository, destination: string) => Promise<void>;
  provider: WorkspaceProviderSetupController;
  abandon: () => Promise<boolean>;
  continueProvider: () => Promise<void>;
  skipProvider: () => Promise<void>;
  recoverCreation: () => Promise<void>;
  stage: WorkspaceCreationStage;
  repoPath: string;
  /** The checkout of the new workspace on the runner of its provider setup. */
  checkout: WorkspaceCheckoutRef | null;
  workspaceName: string;
  workspaceId: string;
  defaultTargetBranch: GitTargetBranch | null;
  targetBranches: WorkspaceCreationTargetBranches;
  defaultModelTouched: boolean;
  modelDraft: WorkspaceModelDefaultsDraft;
  createdWorkspaceId: string | null;
  committed: boolean;
  canRecoverCreation: boolean;
  pickerOpen: boolean;
  submitting: boolean;
  progress: State["progress"];
  busy: boolean;
  canAbandon: boolean;
  validationError: string | null;
  /** The field that `validationError` names, so the form can mark it. */
  invalidField: WorkspaceDetailsField | null;
  /** Whether the details step is complete and Continue can open the models step. */
  canContinue: boolean;
  error: string | null;
  openPicker: () => void;
  closePicker: () => void;
  confirmRepo: (repoPath: string) => Promise<void>;
  reviewRepo: () => void;
  back: () => void;
  next: () => void;
  updateWorkspaceId: (workspaceId: string) => void;
  updateWorkspaceName: (workspaceName: string) => void;
  updateDefaultTargetBranch: (targetBranch: GitTargetBranch) => void;
  updateModelDraft: (
    updater: (current: WorkspaceModelDefaultsDraft) => WorkspaceModelDefaultsDraft,
  ) => void;
  clearDefaultModel: () => void;
  submit: (fallbackDefaultModel?: RecommendedDefaultModelSelection | null) => Promise<void>;
};
