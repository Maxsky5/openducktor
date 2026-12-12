import type { ArchiveFileDraft } from "@openducktor/frontend-core/operations/background-operation-store";
import { useRetainedArchiveFileDraft } from "./file-preview/use-retained-archive-file-draft";
import {
  type FileEditorState,
  type FileEditorStore,
  type TextFileResult,
} from "./file-preview/file-editor-state";
import type {
  RunnerId,
  WorkspaceFileScope,
  WorkspaceSessionRefInput,
  WorkspaceTextFileWriteInput,
  WorkspaceTextFileWriteFailure,
  WorkspaceTextFileWriteResult,
} from "@openducktor/contracts";
import { HostInvokeError } from "@openducktor/host-client";
import type { CodeViewItem, FileContents } from "@pierre/diffs";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  workspaceTextFileQueryOptions,
  workspaceTextFileWriteMutationOptions,
} from "@openducktor/frontend-core/queries/filesystem";
import {
  type TaskExecutionSelectedFile,
  taskExecutionSelectedFileKey,
} from "./task-execution-file-explorer-model";

const workspaceWriteFailure = (cause: unknown): WorkspaceTextFileWriteFailure | null => {
  if (!(cause instanceof HostInvokeError) || cause.failure?.kind !== "workspace_text_file_write") {
    return null;
  }
  return cause.failure.workspaceTextFileWriteFailure;
};

const editorSaveStatus = (
  state: FileEditorState,
  branch: string | null,
  requireBranch: boolean,
) => {
  const branchUnavailable = requireBranch && branch === null;
  // The branch is null while a branch check runs. A draft of a checked file shows no error and no
  // conflict, because the check gives back the same branch in most cases.
  const isCheckingBranch = branchUnavailable && state.session?.branch != null;
  const hasBranchConflict =
    state.isDirty && !isCheckingBranch && (state.session?.branch !== branch || branchUnavailable);
  const hasStaleConflict = state.saveFailure?.code === "stale_revision" || hasBranchConflict;
  const canReviewConflict = hasStaleConflict && !branchUnavailable;
  let saveError = state.saveFailure?.message ?? null;
  if (isCheckingBranch) {
    return { isCheckingBranch, hasStaleConflict, canReviewConflict, saveError };
  }
  if (branchUnavailable && state.isDirty) {
    saveError = "Could not verify the current branch. Retry the branch read before saving.";
  } else if (!saveError && hasBranchConflict) {
    saveError =
      "This draft has not been checked for the current branch. Review the file before saving.";
  }

  return { isCheckingBranch, hasStaleConflict, canReviewConflict, saveError };
};

type UseTaskExecutionFileEditorInput = {
  /** The runner that reads and saves the file. */
  runnerId: RunnerId;
  selectedFile: TaskExecutionSelectedFile | null;
  readyResult: TextFileResult | null;
  branch: string | null;
  requireBranch: boolean;
  /** Sent with each read and save of the file. */
  scope: WorkspaceFileScope | undefined;
  workspaceSession?: WorkspaceSessionRefInput | undefined;
  archiveDraftRef?: { current: ArchiveFileDraft | null } | undefined;
  /**
   * The state of the file, outside the view. Other views of the file share it, and the owner reads
   * the leave policy from it.
   */
  store: FileEditorStore;
  onFileSaved(): void;
};

export const useTaskExecutionFileEditor = ({
  runnerId,
  selectedFile,
  readyResult,
  branch,
  requireBranch,
  scope,
  workspaceSession,
  archiveDraftRef,
  store: editorStore,
  onFileSaved,
}: UseTaskExecutionFileEditorInput) => {
  const queryClient = useQueryClient();
  const mutation = useMutation(workspaceTextFileWriteMutationOptions(queryClient));
  const state = useSyncExternalStore(editorStore.subscribe, editorStore.get, editorStore.get);
  const { dispatch } = editorStore;
  const { readRetainedDraft, syncArchiveDraft: syncRetainedDraft } = useRetainedArchiveFileDraft(
    queryClient,
    workspaceSession,
    archiveDraftRef,
  );
  // The background copy of a chat draft and the draft of the store are one object, so an archive
  // or a discard that gives the draft of the store matches the background copy.
  const syncArchiveDraft = useCallback(
    () => syncRetainedDraft(editorStore.draft(), editorStore.get().session?.id ?? null),
    [editorStore, syncRetainedDraft],
  );
  // A view that opens a draft that another view of the tab edited shows the draft in its document.
  const [openedDraft] = useState(() => {
    const opened = editorStore.get();
    if (!opened.session || opened.draftContents === opened.session.source.contents) return null;
    return {
      from: opened.session.source,
      source: { ...opened.session.source, contents: opened.draftContents },
    };
  });
  const branchRef = useRef(branch);
  const selectedFileId = selectedFile ? taskExecutionSelectedFileKey(selectedFile) : null;
  const selectedFileIdRef = useRef(selectedFileId);

  useLayoutEffect(() => {
    selectedFileIdRef.current = selectedFileId;
  }, [selectedFileId]);

  useLayoutEffect(() => {
    syncArchiveDraft();
  }, [state, syncArchiveDraft]);

  useLayoutEffect(() => {
    branchRef.current = branch;
  }, [branch]);

  useLayoutEffect(() => {
    if (!selectedFile) {
      if (state.session) dispatch({ type: "reset" });
      return;
    }
    const id = taskExecutionSelectedFileKey(selectedFile);
    if (state.session && state.session.id !== id) {
      dispatch({ type: "reset" });
      return;
    }
    if (!readyResult) return;
    if (!state.session) {
      const draft = readRetainedDraft(id);
      dispatch({ type: "seed", id, branch, result: readyResult, draft });
      return;
    }
    if (state.isDirty || state.isSaving) {
      return;
    }
    // A null branch of a file that requires one means that a branch check runs. The file keeps the
    // branch that it was checked on, so an edit during the check stays on that branch.
    const checkedBranch = requireBranch && branch === null ? state.session.branch : branch;
    if (
      state.session.baseline.revision === readyResult.revision &&
      state.session.branch === checkedBranch
    ) {
      return;
    }
    dispatch({ type: "adopt_clean_result", branch: checkedBranch, result: readyResult });
  }, [
    branch,
    dispatch,
    readyResult,
    requireBranch,
    selectedFile,
    readRetainedDraft,
    state.isDirty,
    state.isSaving,
    state.session,
  ]);

  useLayoutEffect(() => {
    // A branch check keeps the review open. A new branch closes it.
    if (requireBranch && branch === null) return;
    if (state.conflictReview && state.conflictReview.branch !== branch) {
      dispatch({ type: "conflict_review_closed" });
    }
  }, [branch, dispatch, requireBranch, state.conflictReview]);

  const onContentsChange = useCallback(
    (contents: string) => {
      if (!state.session || state.session.id !== selectedFileId) return;
      const isDirty = contents !== state.session.baseline.contents;
      dispatch({ type: "edit", isDirty, contents });
      syncArchiveDraft();
    },
    [dispatch, selectedFileId, state.session, syncArchiveDraft],
  );
  const onItemEditChange = useCallback(
    (item: CodeViewItem<undefined>, file: FileContents) => {
      if (item.id === state.session?.id) onContentsChange(file.contents);
    },
    [onContentsChange, state.session],
  );

  const { isCheckingBranch, hasStaleConflict, canReviewConflict, saveError } = editorSaveStatus(
    state,
    branch,
    requireBranch,
  );
  const save = useCallback(async (): Promise<void> => {
    const session = state.session;
    if (
      !session ||
      session.id !== selectedFileId ||
      !state.isDirty ||
      hasStaleConflict ||
      // During a branch check, the host refuses a write on a branch other than `session.branch`.
      (!isCheckingBranch &&
        (session.branch !== branchRef.current || (requireBranch && !session.branch))) ||
      editorStore.get().isSaving
    ) {
      return;
    }
    const contentsToSave = editorStore.get().draftContents;
    dispatch({ type: "save_started" });
    const baselineRevision = session.baseline.revision;
    let didSaveActiveSession = false;
    try {
      const input: WorkspaceTextFileWriteInput = {
        runnerId,
        rootPath: session.baseline.rootPath,
        relativePath: session.baseline.relativePath,
        contents: contentsToSave,
        revision: baselineRevision,
      };
      if (scope) input.scope = scope;
      if (session.branch) input.expectedBranch = session.branch;
      const saved: WorkspaceTextFileWriteResult = await mutation.mutateAsync(input);
      const { session: activeSession, draftContents: latestDraft } = editorStore.get();
      const isActive =
        selectedFileIdRef.current === session.id &&
        activeSession?.id === session.id &&
        activeSession.baseline.revision === baselineRevision;
      const isDirty = isActive && latestDraft !== contentsToSave && latestDraft !== saved.contents;
      dispatch({
        type: "save_succeeded",
        sessionId: session.id,
        baselineRevision,
        result: saved,
        isDirty,
      });
      if (!isActive) return;
      // Update the background copy now. A view whose panel hid during the save has no effect left.
      syncArchiveDraft();
      didSaveActiveSession = true;
    } catch (cause) {
      const failure = workspaceWriteFailure(cause);
      dispatch({
        type: "save_failed",
        sessionId: session.id,
        baselineRevision,
        failure: { code: failure?.code ?? null, message: failure?.message ?? errorMessage(cause) },
      });
    }
    if (didSaveActiveSession) {
      onFileSaved();
    }
  }, [
    dispatch,
    editorStore,
    mutation,
    hasStaleConflict,
    isCheckingBranch,
    requireBranch,
    onFileSaved,
    runnerId,
    selectedFileId,
    scope,
    state.isDirty,
    state.session,
    syncArchiveDraft,
  ]);

  const reviewLatestVersion = useCallback(async (): Promise<void> => {
    const session = state.session;
    if (
      !session ||
      !hasStaleConflict ||
      state.isReviewingConflict ||
      (requireBranch && branchRef.current === null)
    ) {
      return;
    }
    const baselineRevision = session.baseline.revision;
    const reviewBranch = branchRef.current;
    dispatch({ type: "conflict_review_started" });
    try {
      const result = await queryClient.fetchQuery({
        ...workspaceTextFileQueryOptions(
          runnerId,
          session.baseline.rootPath,
          session.baseline.relativePath,
          scope,
        ),
        staleTime: 0,
      });
      if (result.kind !== "text") {
        throw new Error(
          result.kind === "unsupported"
            ? result.message
            : "The file is now an image and cannot be edited as text.",
        );
      }
      if (branchRef.current !== reviewBranch) {
        throw new Error("The branch changed during review. Review the file again.");
      }
      dispatch({
        type: "conflict_review_loaded",
        sessionId: session.id,
        baselineRevision,
        branch: reviewBranch,
        result,
      });
    } catch (cause) {
      dispatch({
        type: "conflict_review_failed",
        sessionId: session.id,
        baselineRevision,
        message: errorMessage(cause),
      });
    }
  }, [
    dispatch,
    hasStaleConflict,
    queryClient,
    requireBranch,
    runnerId,
    scope,
    state.isReviewingConflict,
    state.session,
  ]);

  const closeConflictReview = useCallback(() => {
    dispatch({ type: "conflict_review_closed" });
  }, [dispatch]);
  const acceptLatestBaseline = useCallback(() => {
    const review = state.conflictReview;
    if (!review || review.branch !== branchRef.current || (requireBranch && review.branch === null))
      return;
    const isDirty = editorStore.get().draftContents !== review.result.contents;
    dispatch({
      type: "conflict_baseline_accepted",
      branch: review.branch,
      result: review.result,
      isDirty,
    });
  }, [dispatch, editorStore, requireBranch, state.conflictReview]);

  const session = useMemo(
    () =>
      openedDraft && state.session?.source === openedDraft.from
        ? { ...state.session, source: openedDraft.source }
        : state.session,
    [openedDraft, state.session],
  );

  return useMemo(
    () => ({
      session,
      draftContents: state.draftContents,
      isDirty: state.isDirty,
      isSaving: state.isSaving,
      saveError,
      hasStaleConflict,
      canReviewConflict,
      isReviewingConflict: state.isReviewingConflict,
      conflictReview: state.conflictReview?.result ?? null,
      onContentsChange,
      onItemEditChange,
      save,
      reviewLatestVersion,
      closeConflictReview,
      acceptLatestBaseline,
    }),
    [
      acceptLatestBaseline,
      canReviewConflict,
      closeConflictReview,
      hasStaleConflict,
      onContentsChange,
      onItemEditChange,
      reviewLatestVersion,
      save,
      saveError,
      session,
      state,
    ],
  );
};
