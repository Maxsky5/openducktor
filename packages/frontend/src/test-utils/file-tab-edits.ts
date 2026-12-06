import type { ChatLinkedFile } from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import { taskExecutionSelectedFileKey } from "@/components/features/agents/task-execution-file-explorer-model";
import type { FileTabRegistry } from "@/features/file-tabs/file-tab-registry";
import type {
  FileEditorStore,
  TaskExecutionFilePreviewLeavePolicy,
} from "@/components/features/agents/file-preview/file-editor-state";

const savedText = (file: ChatLinkedFile) => ({
  kind: "text" as const,
  rootPath: file.rootPath,
  relativePath: file.relativePath,
  contents: "saved",
  revision: "1",
  size: 5,
  mtimeMs: 1,
});

/** Opens the file of a tab in its shared editor state, as a view does when it reads the file. */
const openFileTab = (registry: FileTabRegistry, ownerKey: string, file: ChatLinkedFile) => {
  const { store } = registry.editor(ownerKey, file);
  if (!store.get().session) {
    const id = taskExecutionSelectedFileKey(file);
    store.dispatch({ type: "seed", id, branch: null, result: savedText(file), draft: undefined });
  }
  return store;
};

/** Gives a file tab unsaved edits, as a user edit in its editor does. */
export const editFileTab = (
  registry: FileTabRegistry,
  ownerKey: string,
  file: ChatLinkedFile,
  contents = "edited",
): void => {
  openFileTab(registry, ownerKey, file).dispatch({ type: "edit", isDirty: true, contents });
};

/** Undoes the edits of a file tab. */
export const cleanFileTab = (
  registry: FileTabRegistry,
  ownerKey: string,
  file: ChatLinkedFile,
): void => {
  openFileTab(registry, ownerKey, file).dispatch({
    type: "edit",
    isDirty: false,
    contents: "saved",
  });
};

/** Starts a save of a file tab. */
export const startFileTabSave = (
  registry: FileTabRegistry,
  ownerKey: string,
  file: ChatLinkedFile,
): void => {
  openFileTab(registry, ownerKey, file).dispatch({ type: "save_started" });
};

/** Ends the running save of a file tab: a saved file is clean, and a failed save keeps the edits. */
export const endFileTabSave = (
  registry: FileTabRegistry,
  ownerKey: string,
  file: ChatLinkedFile,
  outcome: "saved" | "failed",
): void => {
  const store = openFileTab(registry, ownerKey, file);
  const session = store.get().session;
  if (!session) throw new Error("The file tab has no editor session.");
  const save = { sessionId: session.id, baselineRevision: session.baseline.revision };
  store.dispatch(
    outcome === "saved"
      ? {
          type: "save_succeeded",
          ...save,
          result: { ...savedText(file), revision: "2" },
          isDirty: false,
        }
      : { type: "save_failed", ...save, failure: { code: "io_failure", message: "Save failed." } },
  );
};

/**
 * Brings an editor state to a leave policy, as edits and saves do: "defer" starts a save,
 * "confirm" gives it unsaved edits, and "allow" drops them. A running save ends after the edit.
 */
export const setLeavePolicy = (
  store: FileEditorStore,
  policy: TaskExecutionFilePreviewLeavePolicy,
): void => {
  if (policy === "defer") {
    store.dispatch({ type: "save_started" });
    return;
  }
  const wasSaving = store.get().isSaving;
  const isDirty = policy === "confirm";
  store.dispatch({ type: "edit", isDirty, contents: isDirty ? "draft" : "saved" });
  if (wasSaving) {
    store.dispatch({
      type: "save_failed",
      sessionId: "",
      baselineRevision: "",
      failure: { code: null, message: "Save failed." },
    });
  }
};
