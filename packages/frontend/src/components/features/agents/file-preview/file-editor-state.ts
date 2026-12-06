import type {
  WorkspaceTextFileReadResult,
  WorkspaceTextFileWriteFailure,
  WorkspaceTextFileWriteResult,
} from "@openducktor/contracts";
import type { ArchiveFileDraft } from "@openducktor/frontend-core/operations/background-operation-store";

export type TextFileResult = Extract<WorkspaceTextFileReadResult, { kind: "text" }>;

type EditorSession = {
  id: string;
  branch: string | null;
  baseline: TextFileResult;
  source: TextFileResult;
  version: number;
};

type SaveFailure = {
  code: WorkspaceTextFileWriteFailure["code"] | null;
  message: string;
};

/**
 * What an action that leaves the file must do: go on, ask about the unsaved edits first, or wait
 * for the running save.
 */
export type TaskExecutionFilePreviewLeavePolicy = "allow" | "confirm" | "defer";

export type FileEditorState = {
  session: EditorSession | null;
  draftContents: string;
  isDirty: boolean;
  isSaving: boolean;
  saveFailure: SaveFailure | null;
  isReviewingConflict: boolean;
  conflictReview: { result: TextFileResult; branch: string | null } | null;
};

type FileEditorAction =
  | { type: "reset" }
  | {
      type: "seed";
      id: string;
      branch: string | null;
      result: TextFileResult;
      draft: ArchiveFileDraft | undefined;
    }
  | { type: "adopt_clean_result"; branch: string | null; result: TextFileResult }
  | { type: "edit"; isDirty: boolean; contents: string }
  | { type: "save_started" }
  | {
      type: "save_succeeded";
      sessionId: string;
      baselineRevision: string;
      result: WorkspaceTextFileWriteResult;
      isDirty: boolean;
    }
  | {
      type: "save_failed";
      sessionId: string;
      baselineRevision: string;
      failure: SaveFailure;
    }
  | { type: "conflict_review_started" }
  | {
      type: "conflict_review_loaded";
      sessionId: string;
      baselineRevision: string;
      branch: string | null;
      result: TextFileResult;
    }
  | {
      type: "conflict_review_failed";
      sessionId: string;
      baselineRevision: string;
      message: string;
    }
  | { type: "conflict_review_closed" }
  | {
      type: "conflict_baseline_accepted";
      branch: string | null;
      result: TextFileResult;
      isDirty: boolean;
    };

/** The leave policy of an editor state: a running save first, then unsaved edits. */
export const leavePolicyOf = ({
  isSaving,
  isDirty,
}: FileEditorState): TaskExecutionFilePreviewLeavePolicy => {
  if (isSaving) return "defer";
  return isDirty ? "confirm" : "allow";
};

const INITIAL_FILE_EDITOR_STATE: FileEditorState = {
  session: null,
  draftContents: "",
  isDirty: false,
  isSaving: false,
  saveFailure: null,
  isReviewingConflict: false,
  conflictReview: null,
};

/** Tells whether the result of a save or a review belongs to the session and baseline that asked. */
const isForCurrentBaseline = (
  state: FileEditorState,
  { sessionId, baselineRevision }: { sessionId: string; baselineRevision: string },
): state is FileEditorState & { session: EditorSession } =>
  state.session?.id === sessionId && state.session.baseline.revision === baselineRevision;

const fileEditorReducer = (state: FileEditorState, action: FileEditorAction): FileEditorState => {
  switch (action.type) {
    case "reset":
      return INITIAL_FILE_EDITOR_STATE;
    case "seed":
      return {
        ...INITIAL_FILE_EDITOR_STATE,
        draftContents: action.draft?.contents ?? action.result.contents,
        isDirty: action.draft !== undefined,
        saveFailure:
          action.draft && action.draft.baseline.revision !== action.result.revision
            ? {
                code: "stale_revision",
                message:
                  "The file changed while this draft was open. Review the current file before saving.",
              }
            : null,
        session: {
          id: action.id,
          branch: action.draft ? action.draft.branch : action.branch,
          baseline: action.draft?.baseline ?? action.result,
          source: action.draft
            ? { ...action.draft.baseline, contents: action.draft.contents }
            : action.result,
          version: 0,
        },
      };
    case "adopt_clean_result":
      if (!state.session) return state;
      return {
        ...state,
        draftContents: action.result.contents,
        session: {
          ...state.session,
          branch: action.branch,
          baseline: action.result,
          source: action.result,
          version: state.session.version + 1,
        },
        saveFailure: null,
        conflictReview: null,
      };
    case "edit":
      return {
        ...state,
        draftContents: action.contents,
        isDirty: action.isDirty,
        saveFailure: state.saveFailure?.code === "stale_revision" ? state.saveFailure : null,
      };
    case "save_started":
      return { ...state, isSaving: true, saveFailure: null, conflictReview: null };
    case "save_succeeded":
      if (!isForCurrentBaseline(state, action)) {
        return { ...state, isSaving: false };
      }
      return {
        ...state,
        session: {
          ...state.session,
          baseline: action.result,
          // Retain the saved contents for a later remount, but keep Pierre's live document
          // identity stable so Save does not drop focus, selection, or undo history.
          source: { ...action.result, revision: state.session.source.revision },
          version: state.session.version,
        },
        isDirty: action.isDirty,
        isSaving: false,
        saveFailure: null,
        conflictReview: null,
      };
    case "save_failed":
      if (!isForCurrentBaseline(state, action)) {
        return { ...state, isSaving: false };
      }
      return { ...state, isSaving: false, saveFailure: action.failure };
    case "conflict_review_started":
      return { ...state, isReviewingConflict: true, conflictReview: null };
    case "conflict_review_loaded":
      if (!isForCurrentBaseline(state, action)) {
        return state;
      }
      return {
        ...state,
        isReviewingConflict: false,
        conflictReview: { result: action.result, branch: action.branch },
      };
    case "conflict_review_failed":
      if (!isForCurrentBaseline(state, action)) {
        return state;
      }
      return {
        ...state,
        isReviewingConflict: false,
        saveFailure: { code: "stale_revision", message: action.message },
      };
    case "conflict_review_closed":
      return { ...state, conflictReview: null };
    case "conflict_baseline_accepted":
      if (!state.session) return state;
      return {
        ...state,
        session: {
          ...state.session,
          branch: action.branch,
          baseline: action.result,
          source: { ...action.result, revision: state.session.source.revision },
        },
        isDirty: action.isDirty,
        saveFailure: null,
        conflictReview: null,
      };
  }
};

/**
 * The state of the editor of one file. A file tab keeps it outside its views, so every view of the
 * tab, and a save that ends after its view left, change one state. A view without a tab, such as
 * the transcript dialog, keeps its own store.
 */
export type FileEditorStore = {
  get: () => FileEditorState;
  dispatch: (action: FileEditorAction) => void;
  subscribe: (listener: () => void) => () => void;
  /** The unsaved draft. It stays the same object while its contents stay the same. */
  draft: () => ArchiveFileDraft | null;
  /** When the user last changed the draft. */
  editedAt: () => number | null;
};

export const createFileEditorStore = (): FileEditorStore => {
  let state = INITIAL_FILE_EDITOR_STATE;
  let lastDraft: ArchiveFileDraft | null = null;
  let editedAt: number | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    dispatch: (action) => {
      const next = fileEditorReducer(state, action);
      if (next === state) return;
      if (action.type === "edit") editedAt = Date.now();
      state = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    draft: () => {
      const { session, draftContents, isDirty } = state;
      if (!session || !isDirty) return null;
      if (
        lastDraft?.fileId !== session.id ||
        lastDraft.contents !== draftContents ||
        lastDraft.baseline !== session.baseline ||
        lastDraft.branch !== session.branch
      ) {
        lastDraft = {
          fileId: session.id,
          contents: draftContents,
          baseline: session.baseline,
          branch: session.branch,
        };
      }
      return lastDraft;
    },
    editedAt: () => editedAt,
  };
};
