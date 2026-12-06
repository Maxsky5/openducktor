import type { WorkflowDocumentView, WorkflowDraftWrite } from "@openducktor/contracts";
import type { WorkflowLibraryChange } from "@openducktor/frontend-core/queries/workflow-library-changes";
import { type EditorState, type EditorStore, hasUnsavedLocalEdits } from "./editor-store";
import { workflowSyncFailureOf } from "./workflow-sync-failure";

export type EditorHostSync = {
  /**
   * Compares the host draft with the baseline after a library event. A draft write of another
   * workflow, or the echo of an own save, changes nothing and reads nothing. Any other change
   * reads the host draft. A host change reloads the document in place, or shows the conflict
   * notice while the editor has unsaved local edits. An event during a running save waits until
   * the save ends, so the echo of that save never reads as a conflict.
   */
  handleChange(change: WorkflowLibraryChange): Promise<void>;
  /** Reads the host document and loads it in place. Local edits are lost. */
  reloadLatest(): Promise<void>;
};

/** The host state that the editor last read or saved. An editor state is its own baseline. */
type Baseline = Pick<EditorState, "workflowId" | "hasDraft" | "draftUpdatedAtMs" | "latestVersion">;

const baselineOfView = (view: WorkflowDocumentView): Baseline => ({
  workflowId: view.workflowId,
  hasDraft: view.kind === "draft",
  draftUpdatedAtMs: view.draftUpdatedAtMs ?? null,
  latestVersion: view.latestVersion,
});

/**
 * Whether two baselines are the same. A save or a reload during a read changes the baseline, so
 * the read result can be older than the baseline.
 */
const sameBaseline = (a: Baseline, b: Baseline): boolean =>
  a.workflowId === b.workflowId &&
  a.hasDraft === b.hasDraft &&
  a.draftUpdatedAtMs === b.draftUpdatedAtMs &&
  a.latestVersion === b.latestVersion;

/**
 * Whether a draft write leaves the baseline as it is: a write of another workflow, or the echo of
 * a save of this editor. A rename by this editor keeps the old ID in its echo, so the echo then
 * names another workflow.
 */
const isKnownWrite = (state: EditorState, write: WorkflowDraftWrite): boolean =>
  write.workflowId !== state.workflowId || write.draftUpdatedAtMs === state.draftUpdatedAtMs;

/**
 * Keeps an editable editor in step with the host draft. A read-only view keeps its document. A
 * newer read drops the result of an older one. A read whose baseline changed before its result
 * reads again, so it never undoes a save that the host took during the read.
 */
export const createEditorHostSync = (
  store: EditorStore,
  {
    readDocument,
    reportError,
  }: {
    readonly readDocument: (workflowId: string) => Promise<WorkflowDocumentView>;
    /** Shows the failure of a check that waited for a save. */
    readonly reportError: (cause: unknown) => void;
  },
): EditorHostSync => {
  let reads = 0;
  // The events during a running save: a check that needs a read, and the draft writes that the
  // baseline does not explain yet. Each save result can explain more writes.
  let deferredRead = false;
  let deferredWrites: readonly WorkflowDraftWrite[] = [];

  /** Reads the editable document, or null after a newer read or a missing workflow. */
  const read = async (workflowId: string): Promise<WorkflowDocumentView | null> => {
    const current = (reads += 1);
    try {
      const view = await readDocument(workflowId);
      return current === reads ? view : null;
    } catch (cause) {
      if (current !== reads) return null;
      if (workflowSyncFailureOf(cause) !== "missing") throw cause;
      // A save of this editor can give the workflow a new ID during the read.
      if (store.getState().workflowId === workflowId)
        store.getState().showSyncNotice({ kind: "missing" });
      else await check();
      return null;
    }
  };

  const check = async (): Promise<void> => {
    const state = store.getState();
    if (state.readOnly || state.syncNotice?.kind === "missing") return;
    if (state.saveInFlight) {
      deferredRead = true;
      return;
    }
    const view = await read(state.workflowId);
    if (view === null) return;
    const current = store.getState();
    // A save ran or a reload loaded during the read, so the read can be older than the baseline.
    if (current.saveInFlight || !sameBaseline(current, state)) return check();
    if (current.syncNotice?.kind === "missing" || sameBaseline(current, baselineOfView(view)))
      return;
    if (hasUnsavedLocalEdits(current)) current.showSyncNotice({ kind: "conflict" });
    else current.syncFromHost(view);
  };

  store.subscribe((state) => {
    if (deferredWrites.length > 0)
      deferredWrites = deferredWrites.filter((write) => !isKnownWrite(state, write));
    if (state.saveInFlight || (!deferredRead && deferredWrites.length === 0)) return;
    deferredRead = false;
    deferredWrites = [];
    check().catch(reportError);
  });

  return {
    handleChange: async (change) => {
      // A commit or a missed event names no write.
      if (change.kind !== "draft") return check();
      const state = store.getState();
      if (isKnownWrite(state, change.write)) return;
      if (state.saveInFlight) deferredWrites = [...deferredWrites, change.write];
      else await check();
    },
    reloadLatest: async function reloadLatest(): Promise<void> {
      const state = store.getState();
      const view = await read(state.workflowId);
      if (view === null) return;
      const current = store.getState();
      if (!sameBaseline(current, state)) return reloadLatest();
      current.syncFromHost(view);
    },
  };
};
