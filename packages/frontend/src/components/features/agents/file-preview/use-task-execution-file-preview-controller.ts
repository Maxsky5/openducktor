import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import type {
  TaskExecutionSelectedFile,
  TaskExecutionSelectedFilePreviewModel,
} from "@/components/features/agents";
import {
  createFileEditorStore,
  type FileEditorStore,
  leavePolicyOf,
} from "@/components/features/agents/file-preview/file-editor-state";
import {
  createTaskExecutionFilePreviewState,
  taskExecutionFilePreviewReducer,
} from "@/components/features/agents/file-preview/task-execution-file-preview-state";

export type UseTaskExecutionFilePreviewControllerResult = {
  model: TaskExecutionSelectedFilePreviewModel;
  /** The editor state of the preview. The controller reads the leave policy from it. */
  store: FileEditorStore;
  /** Grows with each new preview session. The view mounts again for each session. */
  sessionKey: number;
  onSelectFile(file: TaskExecutionSelectedFile): void;
  /**
   * Runs a change of context, such as a new transcript, once the preview can leave its file. With
   * `force`, the preview drops its draft, but a running save still ends first.
   */
  requestContextTransition(applyTransition: () => void, options?: { force?: boolean }): void;
};

type PendingContextTransition = { apply: () => void; force: boolean };

export const useTaskExecutionFilePreviewController =
  (): UseTaskExecutionFilePreviewControllerResult => {
    const [state, dispatch] = useReducer(
      taskExecutionFilePreviewReducer,
      null,
      createTaskExecutionFilePreviewState,
    );
    const stateRef = useRef(state);
    const pendingContextTransitionRef = useRef<PendingContextTransition | null>(null);
    const [store] = useState(createFileEditorStore);

    useLayoutEffect(() => {
      stateRef.current = state;
    }, [state]);

    useEffect(() => {
      let policy = leavePolicyOf(store.get());
      return store.subscribe(() => {
        const next = leavePolicyOf(store.get());
        if (next === policy) return;
        policy = next;
        dispatch({ type: "report_leave_policy", policy: next });
      });
    }, [store]);
    // A closed preview drops its edits, so the next preview starts from the file on disk.
    const hasFile = state.selectedFile !== null;
    useLayoutEffect(() => {
      if (!hasFile) store.dispatch({ type: "reset" });
    }, [hasFile, store]);

    const onSelectFile = useCallback((file: TaskExecutionSelectedFile) => {
      dispatch({ type: "request", intent: { type: "select", file } });
    }, []);
    const onClose = useCallback(() => {
      dispatch({ type: "request", intent: { type: "close" } });
    }, []);
    const onKeepEditing = useCallback(() => {
      pendingContextTransitionRef.current = null;
      dispatch({ type: "keep_editing" });
    }, []);
    useEffect(() => {
      if (state.pendingIntent?.type !== "leave_context" || state.leavePolicy === "defer") {
        return;
      }
      const transition = pendingContextTransitionRef.current;
      if (!transition || (!transition.force && state.leavePolicy !== "allow")) {
        return;
      }
      pendingContextTransitionRef.current = null;
      dispatch({ type: transition.force ? "force_clear" : "discard" });
      transition.apply();
    }, [state.leavePolicy, state.pendingIntent]);
    const onDiscard = useCallback(() => {
      const pendingIntent = stateRef.current.pendingIntent;
      const transition = pendingContextTransitionRef.current;
      pendingContextTransitionRef.current = null;
      dispatch({ type: "discard" });
      if (pendingIntent?.type === "leave_context") transition?.apply();
    }, []);
    const requestContextTransition = useCallback(
      (applyTransition: () => void, options?: { force?: boolean }) => {
        const currentState = stateRef.current;
        if (currentState.selectedFile === null) {
          applyTransition();
          return;
        }
        const storedTransition = pendingContextTransitionRef.current;
        if (options?.force && currentState.leavePolicy !== "defer") {
          pendingContextTransitionRef.current = null;
          dispatch({ type: "force_clear" });
          applyTransition();
          return;
        }
        if (
          storedTransition !== null &&
          (currentState.pendingIntent === null ||
            currentState.pendingIntent.type === "leave_context")
        ) {
          pendingContextTransitionRef.current = {
            apply: applyTransition,
            force: options?.force === true || storedTransition.force,
          };
          return;
        }
        if (currentState.pendingIntent !== null || storedTransition !== null) {
          pendingContextTransitionRef.current = null;
          return;
        }
        if (currentState.leavePolicy === "allow") {
          dispatch({ type: "request", intent: { type: "leave_context" } });
          applyTransition();
          return;
        }
        pendingContextTransitionRef.current = {
          apply: applyTransition,
          force: options?.force === true,
        };
        dispatch({ type: "request", intent: { type: "leave_context" } });
      },
      [],
    );
    const model = useMemo<TaskExecutionSelectedFilePreviewModel>(
      () => ({
        selectedFile: state.selectedFile,
        preservePreviousSnapshot: state.preservePreviousSnapshot,
        onClose,
        leave: {
          hasPendingDiscard: state.pendingIntent !== null && state.leavePolicy === "confirm",
          onKeepEditing,
          onDiscard,
        },
      }),
      [onClose, onDiscard, onKeepEditing, state],
    );

    return useMemo(
      () => ({
        model,
        store,
        sessionKey: state.previewSessionKey,
        onSelectFile,
        requestContextTransition,
      }),
      [model, onSelectFile, requestContextTransition, state.previewSessionKey, store],
    );
  };
