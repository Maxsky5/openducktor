import type { WorkflowDocumentView } from "@openducktor/contracts";
import { autoLayout } from "./model/canvas-layout";
import { createEditorHostSync, type EditorHostSync } from "./model/editor-host-sync";
import {
  createEditorStore,
  type EditorStore,
  type EditorStoreDependencies,
} from "./model/editor-store";

/** One open editor: the document read that seeded it, its store, and its host sync. */
export type EditorSession = {
  /** Each seed starts a new session with its own store. */
  readonly id: number;
  /**
   * The view of the workflow, which a version switch keeps: the editor stays mounted, so the page
   * does not blink. Another workflow gets a new view.
   */
  readonly viewKey: number;
  /** The workflow ID of the route. A rename of a draft-only workflow moves the route with it. */
  readonly routeId: string;
  /** The version of a read-only version route, else null. */
  readonly routeVersion: number | null;
  readonly seed: WorkflowDocumentView;
  readonly store: EditorStore;
  readonly sync: EditorHostSync;
};

let sessionCount = 0;

/**
 * Seeds an editor once from a document read. The built-in workflow and a version route are
 * read-only. A published workflow without a draft is editable: its first save creates the draft.
 * The opening layout places boxes without a saved position as view state, so opening saves
 * nothing. Later host changes load into the same store.
 */
export const createEditorSession = (
  seed: WorkflowDocumentView,
  routeVersion: number | null,
  /** The view of the open session of the same workflow, else null for a new view. */
  viewKey: number | null,
  dependencies: Required<EditorStoreDependencies> & {
    readDocument: (workflowId: string) => Promise<WorkflowDocumentView>;
    reportError: (cause: unknown) => void;
  },
): EditorSession => {
  const { readDocument, reportError, ...storeDependencies } = dependencies;
  const store = createEditorStore(
    {
      workflowId: seed.workflowId,
      document: seed.document,
      readOnly: seed.source === "builtin" || routeVersion !== null,
      hasDraft: seed.kind === "draft",
      draftUpdatedAtMs: seed.draftUpdatedAtMs ?? null,
      latestVersion: seed.latestVersion,
      // The editor opens on the auto layout, also over the box positions of an older document.
      viewPositions: autoLayout(seed.document.definition),
    },
    storeDependencies,
  );
  const id = (sessionCount += 1);
  return {
    id,
    viewKey: viewKey ?? id,
    routeId: seed.workflowId,
    routeVersion,
    seed,
    store,
    sync: createEditorHostSync(store, { readDocument, reportError }),
  };
};
