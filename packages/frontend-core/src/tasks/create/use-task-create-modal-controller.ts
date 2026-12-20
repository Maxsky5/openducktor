import { TASK_OPEN_STATE } from "@openducktor/contracts";
import { workflowQueryKeys, type WorkspaceWorkflows } from "../../queries/workflows";
import { issueTypeChoices, issueTypeChoicesOf } from "./task-composer-options";
import {
  adjacentSteps,
  newTaskSteps,
  useTaskEditorWorkflow,
  workflowsForIssueType,
} from "./new-task-workflow-choice";
import {
  areComposerStatesEqual,
  type DocumentSection,
  initialTaskCreateModalState,
  type PendingDiscardIntent,
  startComposer,
  type TaskCreateModalAction,
  type TaskCreateModalState,
  taskCreateModalReducer,
} from "./task-create-modal-state";
import {
  rebaseTaskComposer,
  type RetainedTaskFields,
  type RetainedTaskWorkspace,
} from "./task-editor-drafts";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import {
  type Dispatch,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
} from "react";
import {
  DocumentStateContext,
  TasksStateContext,
  useRequiredContext,
} from "../../app-state/app-state-contexts";
import { useClientConnection } from "../../connection/client-connection-react";
import { isOutcomeUnknown } from "../../lib/command-outcome";
import { errorMessage } from "../../lib/errors";
import { useSingleFlight } from "../../lib/use-single-flight";
import type { TaskCreateWorkspace, TasksStateContextValue } from "../../types/state-slices";
import { selectSubmittedTaskDescriptionAssets } from "../description/task-description-assets";
import {
  type TaskDescriptionAssetDraftControls,
  useTaskDescriptionAssetDraft,
} from "../description/use-task-description-asset-draft";
import {
  formatTaskAssetFailure,
  taskAssetFailureFromError,
  taskAssetFailureRequiresLock,
} from "../operations/task-asset-failure-recovery";
import {
  type TaskDescriptionImageFile,
  useTaskDescriptionAssetOperations,
} from "../operations/use-task-description-asset-operations";
import { isRepositoryWorkflow } from "../presentation/workflow-version-label";
import { toComposerState, toPrioritySelectOptions } from "./task-composer-options";
import type {
  ComposerMode,
  ComposerState,
  ComposerStep,
  EditTaskSection,
  TaskIssueTypeAction,
  TaskWorkflowSummary,
} from "./task-composer-types";
import {
  diffTaskUpdatePatch,
  documentWorkflowBlocker,
  hasUnsavedDocumentChanges,
  isDocumentSection,
  saveTaskEditorDocument,
  submitBlocker,
  taskEditorFooter,
  toTaskCreateInput,
} from "./task-create-modal-model";
import { useTaskDocumentEditorState } from "./use-task-document-editor-state";
import {
  type TaskCreateDestination,
  useKnownTaskLabels,
  useTaskCreateWorkspacePicker,
  useTaskEditorWorkspace,
} from "./use-task-create-workspace";

export type TaskCreateModalControllerOptions<F extends TaskDescriptionImageFile> = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tasks: TaskCard[];
  task: TaskCard | null;
  destination?: TaskCreateDestination | null;
  /** The title of a new task when the modal opens. Edit mode ignores it. */
  initialTitle?: string;
  /** The workflow that a new task starts with, such as one the user just published. */
  initialWorkflowId?: string | null;
  /**
   * True when the form offers the enabled workflows of the repository and creates the task with
   * the selected one. Otherwise the host uses the default workflow of the repository.
   */
  offerWorkflowChoice?: boolean;
  initialEditSection?: EditTaskSection;
  /** Reads a picked description image as base64. Pass a stable function. */
  readFileBase64: (file: F) => Promise<string>;
  /** A URL that shows a staged image before the save. */
  createPreviewUrl: (file: F) => string;
  revokePreviewUrl: (url: string) => void;
  /** The task asset IDs that the images of a Markdown description use. */
  collectAssetIds: (markdown: string) => Set<string>;
  /** Removes the images of the assets that `collectAssetIds` finds. Pass a stable function. */
  removeAssetImages: (markdown: string, assetIds: ReadonlySet<string>) => string;
};

function useExternalTaskSync({
  open,
  task,
  taskId,
  canEditIssueType,
  canClampIssueType,
  initialTitle,
  initialEditSection,
  initialWorkflowId,
  composer,
  workspacePick,
  dispatch,
  draftKey,
  drafts,
  onIssueTypeEditReverted,
}: {
  workspacePick: RetainedTaskWorkspace | null;
  draftKey: string | null;
  drafts: Map<string, RetainedTaskFields>;
  open: boolean;
  task: TaskCard | null;
  taskId: string | null;
  canEditIssueType: boolean;
  /** False while viewing another workspace or before its task list finishes loading. */
  canClampIssueType: boolean;
  initialTitle: string;
  initialEditSection: EditTaskSection;
  initialWorkflowId: string | null;
  composer: ComposerState;
  dispatch: Dispatch<TaskCreateModalAction>;
  onIssueTypeEditReverted: (taskId: string) => void;
}): void {
  const previousModalContext = useRef<{
    open: boolean;
    taskId: string | null;
    draftKey: string | null;
  } | null>(null);
  const serverComposer = useRef<ComposerState | null>(null);

  useEffect(() => {
    const nextServerComposer = startComposer(task, initialTitle);
    const clampIssueType = (rebased: ComposerState): ComposerState => {
      if (
        !canClampIssueType ||
        canEditIssueType ||
        rebased.issueType === nextServerComposer.issueType
      )
        return rebased;
      if (taskId !== null) onIssueTypeEditReverted(taskId);
      return { ...rebased, issueType: nextServerComposer.issueType };
    };
    const contextChanged =
      previousModalContext.current?.open !== open ||
      previousModalContext.current?.taskId !== taskId ||
      previousModalContext.current?.draftKey !== draftKey;
    if (contextChanged) {
      previousModalContext.current = { open, taskId, draftKey };
      serverComposer.current = nextServerComposer;
      const retained = draftKey === null ? undefined : drafts.get(draftKey);
      if (open) {
        const rebased = retained
          ? rebaseTaskComposer(retained.composer, retained.baseline, nextServerComposer)
          : nextServerComposer;
        dispatch({
          type: "resetForOpenTask",
          task,
          initialTitle,
          initialEditSection,
          initialWorkflowId,
          composer: clampIssueType(rebased),
          workspacePick: retained?.workspacePick ?? null,
        });
      }
      return;
    }
    if (!open) return;

    const previousServerComposer = serverComposer.current;
    const rebased =
      previousServerComposer === null
        ? composer
        : rebaseTaskComposer(composer, previousServerComposer, nextServerComposer);
    const nextComposer = clampIssueType(rebased);
    serverComposer.current = nextServerComposer;
    // A picked workspace is a change too, so a draft keeps its workspace before the user types.
    if (draftKey !== null) {
      if (areComposerStatesEqual(nextComposer, nextServerComposer) && workspacePick === null)
        drafts.delete(draftKey);
      else
        drafts.set(draftKey, {
          composer: nextComposer,
          baseline: nextServerComposer,
          workspacePick,
        });
    }
    if (!areComposerStatesEqual(composer, nextComposer)) {
      dispatch({
        type: "externalTaskApplied",
        composer: nextComposer,
        preserveFailure: nextComposer.issueType !== rebased.issueType,
      });
    }
  }, [
    canClampIssueType,
    canEditIssueType,
    composer,
    dispatch,
    draftKey,
    drafts,
    initialTitle,
    initialEditSection,
    initialWorkflowId,
    onIssueTypeEditReverted,
    open,
    task,
    taskId,
    workspacePick,
  ]);
}

function createTaskSubmit({
  canClampIssueType,
  canEditIssueType,
  collectAssetIds,
  composer,
  createTask,
  descriptionAssetDraft,
  destinationError,
  dispatch,
  isRecoveryBlocked,
  mode,
  onCleanupFailure,
  onOpenChange,
  task,
  updateTask,
  workflowId,
  workspace,
}: {
  canClampIssueType: boolean;
  canEditIssueType: boolean;
  collectAssetIds: (markdown: string) => Set<string>;
  composer: ComposerState;
  createTask: TasksStateContextValue["createTask"];
  descriptionAssetDraft: TaskDescriptionAssetDraftControls;
  destinationError: string | null;
  dispatch: Dispatch<TaskCreateModalAction>;
  isRecoveryBlocked: boolean;
  mode: ComposerMode;
  onCleanupFailure: (description: string) => void;
  onOpenChange: (open: boolean) => void;
  task: TaskCard | null;
  updateTask: TasksStateContextValue["updateTask"];
  workflowId: string | undefined;
  workspace: TaskCreateWorkspace | null;
}): () => Promise<void> {
  return async () => {
    if (isRecoveryBlocked) return;
    if (destinationError) {
      dispatch({ type: "submitBlocked", error: destinationError });
      return;
    }
    if (mode === "edit" && task && !canClampIssueType && composer.issueType !== task.issueType) {
      dispatch({
        type: "submitBlocked",
        error: "Wait for tasks to finish loading before saving an issue type change.",
      });
      return;
    }
    if (descriptionAssetDraft.isUploading) {
      dispatch({
        type: "submitBlocked",
        error: "Wait for description image uploads to finish before saving.",
      });
      return;
    }
    if (!workspace) {
      dispatch({ type: "submitBlocked", error: "Select a workspace before saving the task." });
      return;
    }
    if (!composer.title.trim()) {
      dispatch({ type: "submitBlocked", error: "Title is required." });
      return;
    }

    dispatch({ type: "submitStarted" });
    try {
      const referencedAssetIds = collectAssetIds(composer.description);
      const suppliedAssetIds = selectSubmittedTaskDescriptionAssets(
        referencedAssetIds,
        descriptionAssetDraft.stagedAssetIds(),
      );
      const descriptionAssets =
        suppliedAssetIds.length > 0 ? { stagedAssetIds: suppliedAssetIds } : undefined;
      if (mode === "create") {
        await createTask(workspace, toTaskCreateInput(composer, workflowId), descriptionAssets);
      } else if (task) {
        const patch = diffTaskUpdatePatch(composer, toComposerState(task), canEditIssueType);
        await updateTask(task.id, patch, descriptionAssets);
      }
      try {
        await descriptionAssetDraft.reconcileSuccessfulSave(referencedAssetIds);
      } catch (reason) {
        onCleanupFailure(`${errorMessage(reason)} Refresh before you continue.`);
      }
      onOpenChange(false);
    } catch (reason) {
      const failure = taskAssetFailureFromError(reason);
      dispatch({
        type: "submitFailed",
        error: {
          message: failure ? formatTaskAssetFailure(failure) : errorMessage(reason),
          outcomeUnknown: isOutcomeUnknown(reason),
        },
        taskAssetFailure: failure,
      });
    } finally {
      dispatch({ type: "submitFinished" });
    }
  };
}

function createDocumentNavigationActions({
  activeDocumentSection,
  descriptionAssetDraft,
  discardDocumentDraft,
  dispatch,
  editSection,
  hasUnsavedActiveDocument,
  isBusy,
  loadDocumentSection,
  onDiscardFailure,
  onOpenChange,
  pendingDiscardIntent,
}: {
  activeDocumentSection: DocumentSection | null;
  descriptionAssetDraft: TaskDescriptionAssetDraftControls;
  discardDocumentDraft: ReturnType<typeof useTaskDocumentEditorState>["discardDraft"];
  dispatch: Dispatch<TaskCreateModalAction>;
  editSection: EditTaskSection;
  hasUnsavedActiveDocument: boolean;
  isBusy: boolean;
  loadDocumentSection: ReturnType<typeof useTaskDocumentEditorState>["loadSection"];
  onDiscardFailure: (message: string) => void;
  onOpenChange: (open: boolean) => void;
  pendingDiscardIntent: PendingDiscardIntent | null;
}) {
  const discardCurrentDocumentDraft = (): void => {
    if (!activeDocumentSection) return;
    discardDocumentDraft(activeDocumentSection);
    dispatch({ type: "documentErrorCleared" });
  };

  const requestSectionChange = (next: EditTaskSection): void => {
    if (next === editSection || isBusy) return;
    if (hasUnsavedActiveDocument) {
      dispatch({ type: "discardIntentSet", intent: { type: "switch-section", next } });
      return;
    }
    dispatch({ type: "sectionChanged", section: next });
    if (isDocumentSection(next)) void loadDocumentSection(next.artifactCode);
  };

  const confirmDiscard = async (): Promise<void> => {
    if (!pendingDiscardIntent) return;
    discardCurrentDocumentDraft();
    if (pendingDiscardIntent.type === "close-modal") {
      try {
        await descriptionAssetDraft.discardAll();
        onOpenChange(false);
      } catch (reason) {
        onDiscardFailure(errorMessage(reason));
      }
    } else {
      dispatch({ type: "sectionChanged", section: pendingDiscardIntent.next });
      if (isDocumentSection(pendingDiscardIntent.next)) {
        void loadDocumentSection(pendingDiscardIntent.next.artifactCode);
      }
    }
    dispatch({ type: "discardIntentCleared" });
  };

  return { discardCurrentDocumentDraft, requestSectionChange, confirmDiscard };
}

function selectTaskCreateModalView({
  activeDocumentSection,
  documents,
  isUploading,
  modalState,
  mode,
}: {
  activeDocumentSection: DocumentSection | null;
  documents: ReturnType<typeof useTaskDocumentEditorState>["documents"];
  isUploading: boolean;
  modalState: TaskCreateModalState;
  mode: ComposerMode;
}) {
  const dirtyDocuments = Object.fromEntries(
    Object.entries(documents).map(([code, document]) => [
      code,
      document.loaded && document.draftMarkdown !== document.serverMarkdown,
    ]),
  );
  const activeDocument = activeDocumentSection ? documents[activeDocumentSection] : null;
  const activeDraft = activeDocument?.draftMarkdown ?? "";
  const hasUnsavedActiveDocument = hasUnsavedDocumentChanges(activeDocumentSection, dirtyDocuments);
  const isSaving = modalState.isSubmitting || modalState.isSavingDocument !== null;
  const isBusy = isSaving || isUploading;
  const isRecoveryBlocked = taskAssetFailureRequiresLock(modalState.taskAssetFailure);
  const isSaveOrRecoveryLocked = isSaving || isRecoveryBlocked;
  const isFormDisabled = isSaveOrRecoveryLocked || isUploading;
  const isTypeStepVisible = mode === "create" && modalState.step === "type";
  const isWorkflowStepVisible = mode === "create" && modalState.step === "workflow";
  const isEditingDocument = mode === "edit" && activeDocumentSection !== null;
  const footerError = isEditingDocument ? modalState.documentError : modalState.error;
  const isActiveDocumentDirty = hasUnsavedActiveDocument;
  return {
    dirtyDocuments,
    activeDocument,
    activeDraft,
    hasUnsavedActiveDocument,
    isBusy,
    isRecoveryBlocked,
    isSaveOrRecoveryLocked,
    isFormDisabled,
    isTypeStepVisible,
    isWorkflowStepVisible,
    isEditingDocument,
    footerError,
    isActiveDocumentDirty,
  };
}

/**
 * The New task and Edit task form: the task fields, the Spec and Plan documents, the staged
 * description images, and the saves. Each platform supplies its file and Markdown adapters.
 */
export function useTaskCreateModalController<F extends TaskDescriptionImageFile>({
  open,
  onOpenChange,
  tasks,
  task,
  destination = null,
  initialTitle = "",
  initialEditSection = "details",
  initialWorkflowId = null,
  offerWorkflowChoice,
  readFileBase64,
  createPreviewUrl,
  revokePreviewUrl,
  collectAssetIds,
  removeAssetImages,
}: TaskCreateModalControllerOptions<F>) {
  const connection = useClientConnection();
  const { feedback } = connection;
  const retainedDrafts = connection.drafts.taskEditors;
  const [modalState, dispatch] = useReducer(
    taskCreateModalReducer,
    { task, initialTitle, initialEditSection, initialWorkflowId },
    (initial) =>
      initialTaskCreateModalState(
        initial.task,
        initial.initialTitle,
        initial.initialEditSection,
        initial.initialWorkflowId,
      ),
  );
  const {
    workspaces,
    workspaceId,
    workspaceScope,
    saveWorkspace,
    target,
    draftKey,
    imageWorkspaceId,
  } = useTaskEditorWorkspace({ task, destination, workspacePick: modalState.workspacePick });
  // Only Edit task loads and saves documents, so only its destination error blocks them.
  const editDestinationError = target.mode === "edit" ? target.destinationError : null;
  const { createTask, updateTask, tasksAreCurrent } = useRequiredContext(
    TasksStateContext,
    "useTaskCreateModalController",
  );
  const { loadDocument, saveDocument: saveTaskDocument } = useRequiredContext(
    DocumentStateContext,
    "useTaskCreateModalController",
  );
  const descriptionAssetOperations = useTaskDescriptionAssetOperations(
    imageWorkspaceId,
    readFileBase64,
  );

  const mode: ComposerMode = task ? "edit" : "create";
  const taskId = task?.id ?? null;
  const liveTask = useMemo(
    () => (mode === "edit" ? tasks.find((entry) => entry.id === taskId) : undefined),
    [mode, taskId, tasks],
  );
  // Require a live `open` card in `tasks` so a retained card after a close/delete cannot change type.
  const canEditIssueType = mode === "create" || liveTask?.status === TASK_OPEN_STATE;
  const canClampIssueType =
    editDestinationError === null && (liveTask !== undefined || tasksAreCurrent);

  const {
    step,
    editSection,
    composer,
    selectedCreateIssueType,
    isSubmitting,
    isSavingDocument,
    pendingDiscardIntent,
    workspacePick,
  } = modalState;
  const {
    workflowRead,
    taskWorkflow,
    documentCodes,
    selectWorkflow,
    selectIssueType: selectCreateIssueType,
    offeredChoices,
    createWith,
  } = useTaskEditorWorkflow({
    task,
    workspaceId,
    open,
    offerWorkflowChoice,
    selectedWorkflowId: modalState.selectedWorkflowId,
    dispatch,
  });

  const activeDocumentSection = documentCodeForSection(mode, editSection);

  const loadScopedDocument = useCallback(
    (taskId: string, code: DocumentSection) => {
      if (editDestinationError !== null) return Promise.reject(new Error(editDestinationError));
      if (
        !taskWorkflow ||
        taskWorkflow.definition.artifacts.find(({ id }) => id === code)?.kind !== "document"
      )
        return Promise.reject(
          new Error(`Workflow document "${code}" is unavailable. Reload its workflow.`),
        );
      return loadDocument(taskId, code);
    },
    [editDestinationError, taskWorkflow, loadDocument],
  );

  const {
    documents,
    views,
    loadSection: loadDocumentSection,
    setView: setDocumentView,
    updateDraft: updateDocumentDraft,
    discardDraft: discardDocumentDraft,
    applySaved: applySavedDocument,
  } = useTaskDocumentEditorState({
    open,
    taskId,
    activeSection: activeDocumentSection,
    documentCodes,
    loadDocument: loadScopedDocument,
    workspaceId,
    retainedDrafts: retainedDrafts.documents,
  });

  const reportIssueTypeEditReverted = useCallback(
    (revertedTaskId: string): void => {
      feedback.show("info", "Issue type not changed", {
        id: `task-issue-type-reverted:${revertedTaskId}`,
        description: "Only open tasks can change their issue type.",
      });
    },
    [feedback],
  );

  useExternalTaskSync({
    open,
    task,
    taskId,
    canEditIssueType,
    canClampIssueType,
    initialTitle,
    initialEditSection,
    initialWorkflowId,
    composer,
    workspacePick,
    dispatch,
    draftKey,
    drafts: retainedDrafts.fields,
    onIssueTypeEditReverted: reportIssueTypeEditReverted,
  });
  // The task fields differ from the saved task, or from a new task: a type, priority, AI Review,
  // or label choice counts as an edit too.
  const isTaskDraftDirty = useMemo(
    () => !areComposerStatesEqual(composer, startComposer(task, initialTitle)),
    [composer, initialTitle, task],
  );

  const reportDescriptionAssetDiscardError = useCallback(
    (cause: unknown): void => {
      feedback.show("error", "Could not remove temporary images", {
        description: `${errorMessage(cause)} Refresh before you continue.`,
      });
    },
    [feedback],
  );

  // Only a new image upload counts the referenced assets, so a keystroke does not parse the
  // description.
  const descriptionRef = useRef(composer.description);
  useLayoutEffect(() => {
    descriptionRef.current = composer.description;
  }, [composer.description]);
  const readReferencedDescriptionAssetIds = useCallback(
    () => collectAssetIds(descriptionRef.current),
    [collectAssetIds],
  );

  const descriptionAssetRetention = useMemo(
    () => ({
      drafts: retainedDrafts.descriptionAssets,
      referencedAssetIds: (ownerKey: string): ReadonlySet<string> => {
        const draft = retainedDrafts.fields.get(ownerKey);
        return draft ? collectAssetIds(draft.composer.description) : new Set<string>();
      },
    }),
    [collectAssetIds, retainedDrafts],
  );

  const descriptionAssetDraft = useTaskDescriptionAssetDraft({
    active: open,
    draftKey: draftKey ?? "__inactive__",
    workspaceId: imageWorkspaceId,
    readReferencedAssetIds: readReferencedDescriptionAssetIds,
    stageImage: descriptionAssetOperations.stageImage,
    discardStaged: descriptionAssetOperations.discardStaged,
    onDiscardError: reportDescriptionAssetDiscardError,
    createPreviewUrl,
    revokePreviewUrl,
    retention: descriptionAssetRetention,
  });

  const { labels: knownLabels, labelsError } = useKnownTaskLabels({
    open,
    task,
    tasks,
    workspaceScope,
  });
  const priorityOptions = useMemo(() => toPrioritySelectOptions(), []);

  const {
    dirtyDocuments,
    activeDocument,
    activeDraft,
    hasUnsavedActiveDocument,
    isBusy,
    isRecoveryBlocked,
    isSaveOrRecoveryLocked,
    isFormDisabled,
    isTypeStepVisible,
    isWorkflowStepVisible,
    isEditingDocument,
    footerError,
    isActiveDocumentDirty,
  } = selectTaskCreateModalView({
    activeDocumentSection,
    documents,
    isUploading: descriptionAssetDraft.isUploading,
    modalState,
    mode,
  });

  const { workspacePicker, destinationError } = useTaskCreateWorkspacePicker({
    target,
    workspaceId,
    workspaces,
    description: composer.description,
    stagedImages: descriptionAssetDraft.previews,
    collectAssetIds,
    removeAssetImages,
    isBusy,
    isRecoveryBlocked,
    onPick: ({ workspaceId: pickedId, workspaceName }) => {
      // The workflows of the open workspaces are usually cached. The picked workspace keeps the
      // choice when it offers the chosen workflow and that workflow takes the type. Else the form
      // asks for the issue type again.
      const next = connection.queryClient.getQueryData<WorkspaceWorkflows>(
        workflowQueryKeys.workspace({ workspaceId: pickedId }),
      );
      const selectedId = modalState.selectedWorkflowId;
      const nextWorkflow =
        selectedId === null
          ? next?.newTaskWorkflow
          : next?.newTaskWorkflows.find(({ reference }) => reference.id === selectedId);
      const keepsChoice =
        nextWorkflow?.definition.issueTypes.some(({ id }) => id === composer.issueType) === true;
      const nextOfferedChoices =
        offerWorkflowChoice && next !== undefined && next.newTaskWorkflows.length > 1
          ? next.newTaskWorkflows
          : [];
      dispatch({
        type: "createWorkspaceChanged",
        workspace: { workspaceId: pickedId, workspaceName },
        keepsChoice,
        nextStep:
          keepsChoice &&
          step === "workflow" &&
          !newTaskSteps(nextOfferedChoices, selectedCreateIssueType).includes("workflow")
            ? "details"
            : undefined,
      });
    },
    onDescriptionChange: (description) =>
      dispatch({ type: "composerPatched", patch: { description } }),
  });
  // The field actions only change when issue-type editability changes, so a memoized field renders
  // only when its own value changes.
  const updateState = useCallback(
    (patch: Partial<ComposerState>): void => {
      if (!canEditIssueType && patch.issueType !== undefined) {
        const { issueType: _ignored, ...rest } = patch;
        if (Object.keys(rest).length === 0) return;
        dispatch({ type: "composerPatched", patch: rest });
        return;
      }
      dispatch({ type: "composerPatched", patch });
    },
    [canEditIssueType],
  );

  // A toast shows the failure on each section. The footer shows only the error of the open one.
  const reportStagedImageDiscardFailure = (message: string): void => {
    feedback.show("error", "Could not discard images", { description: message });
  };

  const { discardCurrentDocumentDraft, requestSectionChange, confirmDiscard } =
    createDocumentNavigationActions({
      activeDocumentSection,
      descriptionAssetDraft,
      discardDocumentDraft,
      dispatch,
      editSection,
      hasUnsavedActiveDocument,
      isBusy,
      loadDocumentSection,
      onDiscardFailure: reportStagedImageDiscardFailure,
      onOpenChange,
      pendingDiscardIntent,
    });

  const close = async (): Promise<void> => {
    if (isBusy) {
      return;
    }
    if (hasUnsavedActiveDocument) {
      dispatch({ type: "discardIntentSet", intent: { type: "close-modal" } });
      return;
    }
    try {
      await descriptionAssetDraft.discardAll();
      if (draftKey !== null) retainedDrafts.fields.delete(draftKey);
      onOpenChange(false);
    } catch (reason) {
      reportStagedImageDiscardFailure(errorMessage(reason));
    }
  };

  // The form saves one change at a time, so a double tap creates one task.
  const saveFlight = useSingleFlight();
  const submitTask = createTaskSubmit({
    canClampIssueType,
    canEditIssueType,
    collectAssetIds,
    composer,
    createTask,
    descriptionAssetDraft,
    destinationError,
    dispatch,
    isRecoveryBlocked,
    mode,
    onCleanupFailure: (description) => {
      feedback.show("error", "Could not remove temporary images", {
        description: `The task is saved. ${description}`,
      });
    },
    onOpenChange: (nextOpen) => {
      if (!nextOpen && draftKey !== null) retainedDrafts.fields.delete(draftKey);
      onOpenChange(nextOpen);
    },
    task,
    updateTask,
    workflowId: createWith,
    workspace: saveWorkspace,
  });
  const submit = async (): Promise<void> => {
    const blocked = submitBlocker(
      taskWorkflow,
      workflowRead.error ?? workflowRead.selectionError,
      composer.issueType,
    );
    if (blocked !== null) {
      dispatch({ type: "submitBlocked", error: blocked });
      return;
    }
    await saveFlight.start(submitTask);
  };

  const saveDocument = (): Promise<void> =>
    saveTaskEditorDocument({
      task,
      section: activeDocumentSection,
      document: activeDocument,
      blocker: editDestinationError ?? documentWorkflowBlocker(taskWorkflow, workflowRead.error),
      dispatch,
      saveTaskDocument,
      applySavedDocument,
    });
  const saveActiveDocument = async (): Promise<void> => {
    await saveFlight.start(saveDocument);
  };

  const onDialogOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen) {
      void close();
      return;
    }
    onOpenChange(true);
  };

  const clearPendingDiscardIntent = useCallback((): void => {
    dispatch({ type: "discardIntentCleared" });
  }, []);

  const setStep = useCallback((nextStep: ComposerStep): void => {
    dispatch({ type: "stepChanged", step: nextStep });
  }, []);

  const footer = taskEditorFooter({
    isRecoveryBlocked,
    destinationError,
    workflowError: workflowRead.error ?? workflowRead.selectionError,
    error: footerError,
  });
  const workflowsForType = useMemo(
    () => workflowsForIssueType(offeredChoices, selectedCreateIssueType),
    [offeredChoices, selectedCreateIssueType],
  );
  const workflowSummary = useMemo<TaskWorkflowSummary | undefined>(
    () =>
      offeredChoices.length > 0 && taskWorkflow
        ? {
            label: taskWorkflow.definition.label,
            fromRepository: isRepositoryWorkflow(taskWorkflow),
          }
        : undefined,
    [offeredChoices, taskWorkflow],
  );
  const steps = newTaskSteps(offeredChoices, selectedCreateIssueType);
  const { before: stepBefore, after: stepAfter } = adjacentSteps(
    steps,
    step,
    selectedCreateIssueType !== null,
  );

  const resolvedIssueTypeChoices = useMemo(() => issueTypeChoices(taskWorkflow), [taskWorkflow]);
  const issueTypeAction = useMemo<TaskIssueTypeAction | null>(() => {
    if (mode === "create") return { kind: "step", open: () => setStep("type") };
    if (canEditIssueType && resolvedIssueTypeChoices.length > 1) {
      return {
        kind: "pick",
        choices: resolvedIssueTypeChoices,
        select: (issueType) => updateState({ issueType }),
      };
    }
    return null;
  }, [canEditIssueType, mode, resolvedIssueTypeChoices, setStep, updateState]);

  return {
    taskWorkflow,
    issueTypeChoices: resolvedIssueTypeChoices,
    issueTypeAction,
    /** The types of the first step: those of every offered workflow, or of the task workflow. */
    typeStepChoices:
      offeredChoices.length > 0 ? issueTypeChoicesOf(offeredChoices) : resolvedIssueTypeChoices,
    /** The picked workflow for the details form, or undefined without a workflow choice. */
    workflowSummary,
    /** The default workflow of the workspace, as the board shows it. */
    defaultWorkflowId: workflowRead.defaultWorkflow?.reference.id,
    /** The offered workflows that take the picked type. Empty before a type or without a choice. */
    workflowsForType,
    /** The steps of a new task, the one source of the stepper and of Back and Continue. */
    steps,
    /** The step that Continue opens, or null when the step offers no Continue. */
    stepAfter,
    /** The step that Back opens, or null on the first step. */
    stepBefore,
    selectWorkflow,
    workflowRead,
    mode,
    taskId,
    workspaceId,
    step,
    setStep,
    selectedCreateIssueType,
    editSection,
    state: composer,
    documents,
    views,
    activeDocumentSection,
    activeDocument,
    activeDraft,
    pendingDiscardIntent,
    knownLabels,
    labelsError,
    priorityOptions,
    isTaskDraftDirty,
    dirtyDocuments,
    isSubmitting,
    isSavingDocument,
    isBusy,
    isFormDisabled: isFormDisabled || workflowRead.pending || workflowRead.error !== null,
    isRecoveryBlocked,
    isSaveOrRecoveryLocked,
    isTypeStepVisible,
    isWorkflowStepVisible,
    isEditingDocument,
    footerError: footer.message,
    /** True when the footer error is a lost save result. The host may have saved the change. */
    footerErrorOutcomeUnknown: footer.outcomeUnknown,
    /** The workspace picker of New task. It is null in Edit task. */
    workspacePicker,
    destinationError,
    isActiveDocumentDirty,
    updateState,
    stageDescriptionImage: descriptionAssetDraft.stage,
    descriptionAssetUploads: descriptionAssetDraft.uploads,
    descriptionAssetPreviews: descriptionAssetDraft.previews,
    selectCreateIssueType,
    setDocumentView,
    updateDocumentDraft,
    loadDocumentSection,
    requestSectionChange,
    close,
    submit,
    saveActiveDocument,
    discardCurrentDocumentDraft,
    clearPendingDiscardIntent,
    confirmDiscard,
    onDialogOpenChange,
  };
}

function documentCodeForSection(mode: ComposerMode, section: EditTaskSection) {
  return mode === "edit" && isDocumentSection(section) ? section.artifactCode : null;
}
