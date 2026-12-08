import "./workflow-editor.css";
import { useWorkflowLibraryChanges } from "@openducktor/frontend-core/queries/workflow-library-changes";
import type { CompiledWorkflowCatalog } from "@openducktor/workflows";
import { memo, type ReactElement, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WorkflowCanvas } from "./canvas/workflow-canvas";
import { useEditorChat, useEditorChatStore } from "./chat/editor-chat-store";
import { usePanelPresence } from "@/features/session-panels/panel-presence";
import {
  SessionPanelSplit,
  type SessionPanelSplitSizes,
} from "@/features/session-panels/session-panel-split";
import { useEditorSidePanel } from "./chat/editor-side-panel-context";
import { EditorContext, type EditorEnvironment, useEditorState } from "./editor-context";
import { useReturnFocus } from "./use-return-focus";
import { DeleteElementDialog } from "./delete-element-dialog";
import { type EditorDialogName, EditorDialogs } from "./editor-dialogs";
import { EditorHeader } from "./editor-header";
import { useEditorKeys } from "./editor-keys";
import type { EditorSession } from "./editor-session";
import { EditorSyncNotice } from "./editor-sync-notice";
import { InspectorPanel } from "./inspector/inspector-panel";
import { OutlinePanel } from "./panels/outline-panel";
import { ProblemsPanel } from "./panels/problems-panel";
import type { EditorLibrary } from "./model/editor-derivation";
import { ReadOnlyNote } from "./read-only-note";
import { UnsavedDraftGuard } from "./unsaved-draft-guard";
import { useDialogOpener } from "../use-dialog-opener";
import { useDuplicateWorkflow } from "../use-duplicate-workflow";
import { useEditorRoleCommands } from "./use-editor-role-commands";
import { useEditorDerivation } from "./use-editor-derivation";
import { reportHostSyncError } from "./use-editor-session";
import { useWideEditor } from "./use-wide-editor";

// Each panel reads its own store slices, so a selection change in the layout skips them.
const OutlinePanelMemo = memo(OutlinePanel);
const WorkflowCanvasMemo = memo(WorkflowCanvas);
const ProblemsPanelMemo = memo(ProblemsPanel);
const InspectorPanelMemo = memo(InspectorPanel);

/**
 * The details of the selection in the right panel of the editor layout, while the panel is open on
 * its Details tab. The panel keeps the class of the editor, so the details keep its colors and
 * its Delete key.
 */
function SidePanelDetails({
  slot,
  inert,
}: {
  slot: HTMLElement;
  /** The portal is outside the editor, so it takes the inert state of the editor itself. */
  inert: boolean;
}): ReactElement | null {
  const tab = useEditorChat((state) => state.tab);
  if (tab !== "details") return null;
  // oxlint-disable-next-line architecture/require-page-occluder -- The details sit in their panel slot. They are not an overlay.
  return createPortal(
    <div className="workflow-editor h-full min-h-0" inert={inert}>
      <aside aria-label="Details of the selection" className="h-full bg-sidebar">
        <InspectorPanelMemo />
      </aside>
    </div>,
    slot,
  );
}

/**
 * The element list starts at about 272 pixels of a wide editor. At its smallest, it still shows
 * the full group titles, such as "Transitions" with its count and buttons.
 */
const OUTLINE_SIZES: SessionPanelSplitSizes = {
  main: 78,
  mainMin: "320px",
  panel: 22,
  panelMin: "240px",
  panelMax: "420px",
};

const OUTLINE_IDS = {
  group: "workflow-editor-elements",
  main: "workflow-editor-canvas-area",
  panel: "workflow-elements",
};

/**
 * The element list, canvas, problems bar, and details of an open workflow. The details panel
 * shows while an element is selected, so it always reads as the details of that element. The
 * element list and the right panel of the layout open and close on their own. While the right
 * panel is open, the details show there, and a selection keeps the tab of that panel.
 */
function EditorPanels({
  wide,
  builtin,
  routeVersion,
  inert,
}: {
  wide: boolean;
  builtin: boolean;
  routeVersion: number | null;
  /** Whether the editor takes no input, such as while the next version loads. */
  inert: boolean;
}): ReactElement {
  const readOnly = useEditorState((state) => state.readOnly);
  const selectionKey = useEditorState((state) => state.selection?.key ?? null);
  useReturnFocus(selectionKey);
  const outlineOpen = useEditorChat((state) => state.outlineOpen);
  const closeOutline = useEditorChat((state) => state.closeOutline);
  const outline = usePanelPresence(outlineOpen);
  const outlineModel = useMemo(
    () => ({ presence: outline.presence, onSettled: outline.settle, onCollapsed: closeOutline }),
    [outline.presence, outline.settle, closeOutline],
  );
  const toolbar = useMemo(
    () => <ReadOnlyNote builtin={builtin} routeVersion={routeVersion} />,
    [builtin, routeVersion],
  );
  // The layout gives the details slot only while its right panel is open.
  const detailsSlot = useEditorSidePanel()?.detailsSlot ?? null;
  const showDetails = selectionKey !== null && detailsSlot === null;
  return (
    <>
      {/* The element list slides in and out as the session panels do, and stays mounted. */}
      <SessionPanelSplit
        ids={OUTLINE_IDS}
        model={outlineModel}
        direction="horizontal"
        panelSide="start"
        sizes={OUTLINE_SIZES}
        keepPanelMounted
        separatorLabel="Resize the element list"
        className="min-h-0 flex-1"
        mainClassName="h-full min-h-0"
        main={
          <ResizablePanelGroup orientation="horizontal" className="h-full min-h-0">
            <ResizablePanel id="workflow-canvas" minSize="320px">
              <div className="flex h-full min-w-0 flex-col">
                <div data-focus-panel="" tabIndex={-1} className="min-h-0 flex-1 outline-none">
                  <WorkflowCanvasMemo toolbar={toolbar} />
                </div>
                {readOnly ? null : <ProblemsPanelMemo />}
              </div>
            </ResizablePanel>
            {showDetails ? (
              <>
                <ResizableHandle aria-label="Resize the details" withHandle />
                <ResizablePanel
                  id="workflow-details"
                  defaultSize={wide ? "400px" : "352px"}
                  minSize="320px"
                  maxSize="640px"
                >
                  <aside aria-label="Details of the selection" className="h-full bg-sidebar">
                    <InspectorPanelMemo />
                  </aside>
                </ResizablePanel>
              </>
            ) : null}
          </ResizablePanelGroup>
        }
        panel={
          <aside
            aria-label="Workflow elements panel"
            data-focus-panel=""
            tabIndex={-1}
            className="h-full bg-sidebar outline-none"
          >
            <OutlinePanelMemo />
          </aside>
        }
      />
      {detailsSlot === null ? null : <SidePanelDetails slot={detailsSlot} inert={inert} />}
    </>
  );
}

/**
 * Tells the chat of the right panel which workflow the editor shows, while the editor is open. It
 * reads the name and the draft state itself, so an edit of the name renders only this component.
 */
function OpenWorkflowForChat({
  store,
  builtin,
  routeVersion,
}: {
  store: EditorSession["store"];
  builtin: boolean;
  routeVersion: number | null;
}): null {
  const workflowId = useStore(store, (state) => state.workflowId);
  const name = useStore(store, (state) => state.document.definition.label);
  const hasDraft = useStore(store, (state) => state.hasDraft);
  const chatStore = useEditorChatStore();
  useLayoutEffect(() => {
    const openWorkflow = {
      workflowId,
      name,
      source: builtin ? ("builtin" as const) : ("custom" as const),
      hasDraft,
      version: routeVersion,
    };
    chatStore.getState().setOpenWorkflow(openWorkflow);
    return () => {
      // The next editor can set its workflow first, so only this workflow clears.
      if (chatStore.getState().openWorkflow === openWorkflow)
        chatStore.getState().setOpenWorkflow(null);
    };
  }, [builtin, chatStore, hasDraft, name, routeVersion, workflowId]);
  return null;
}

/** One open workflow: header, outline, canvas, inspector, problems, and their dialogs. */
export function WorkflowEditor({
  session,
  switching,
  catalog,
  library,
  onReload,
}: {
  session: EditorSession;
  /**
   * The next version loads, and this session stays on screen until it is ready. It takes no input
   * then, so no edit goes to a store that the next session replaces.
   */
  switching: boolean;
  catalog: CompiledWorkflowCatalog;
  library: EditorLibrary;
  /** Loads the host document into the editor after a publication or a discard. */
  onReload: () => Promise<void>;
}): ReactElement {
  const { store, seed, routeVersion, sync } = session;
  const workflowId = useStore(store, (state) => state.workflowId);
  const readOnly = useStore(store, (state) => state.readOnly);
  const editedLatestVersion = useStore(store, (state) => state.latestVersion);
  const builtin = seed.source === "builtin";
  const libraryEntry = library.workflows.find((entry) => entry.id === workflowId);
  // A read-only view keeps its document, so the library list gives its newer versions.
  const latestVersion = readOnly ? (libraryEntry?.latestVersion ?? null) : editedLatestVersion;
  const published = latestVersion !== null;
  useWorkflowLibraryChanges((change) => sync.handleChange(change).catch(reportHostSyncError));
  // A version switch keeps the editor mounted, and a dialog belongs to the session it opened in.
  const [openDialog, setOpenDialog] = useState<{
    sessionId: number;
    name: EditorDialogName;
  } | null>(null);
  const dialog = openDialog?.sessionId === session.id ? openDialog.name : null;
  const setDialog = (name: EditorDialogName | null): void =>
    setOpenDialog(name === null ? null : { sessionId: session.id, name });
  const publishOpener = useDialogOpener();
  const { duplicate, duplicatingId } = useDuplicateWorkflow();
  const duplicating = duplicatingId !== null;
  const { roles, roleDialog } = useEditorRoleCommands(store, library.roles);
  const derived = useEditorDerivation(store, catalog, library, published);
  useEditorKeys(store, !switching);
  const rootRef = useRef<HTMLDivElement>(null);
  const wide = useWideEditor(rootRef);

  const environment = useMemo(
    (): EditorEnvironment | null =>
      derived.error === null
        ? {
            store,
            viewOf: derived.viewOf,
            catalogRoles: library.roles,
            roles,
            published,
            takenWorkflowIds: derived.context.takenWorkflowIds,
            sharedStates: derived.context.sharedStates,
          }
        : null,
    [derived, store, library.roles, roles, published],
  );

  if (environment === null)
    return (
      <Alert variant="destructive" className="m-4">
        <AlertDescription>
          The workflow check could not start. {derived.error} Refresh the page after the host
          catalog updates.
        </AlertDescription>
      </Alert>
    );

  // A custom workflow with a version has a version list and an export file.
  const versioned = !builtin && published;
  return (
    <EditorContext value={environment}>
      <TooltipProvider>
        <OpenWorkflowForChat store={store} builtin={builtin} routeVersion={routeVersion} />
        {readOnly ? null : <UnsavedDraftGuard store={store} />}
        {/* The layout waits for the first measure of the editor width, before the first paint. */}
        <div
          ref={rootRef}
          inert={switching}
          className="workflow-editor @container flex h-full min-h-0 flex-col bg-sidebar"
        >
          {wide === null ? null : (
            <>
              <EditorHeader
                inert={switching}
                builtin={builtin}
                routeVersion={routeVersion}
                latestVersion={latestVersion}
                libraryHasDraft={libraryEntry?.hasDraft ?? false}
                commands={{
                  duplicate: () => duplicate(workflowId),
                  duplicating,
                  openVersions: versioned ? () => setDialog("versions") : null,
                  openExport: versioned ? () => setDialog("export") : null,
                  discardDraft: () => setDialog("discard"),
                  publish: (opener) => {
                    publishOpener.remember(opener);
                    setDialog("publish");
                  },
                }}
              />
              <EditorSyncNotice
                onReloadLatest={() => sync.reloadLatest().catch(reportHostSyncError)}
              />
              <EditorPanels
                wide={wide}
                builtin={builtin}
                routeVersion={routeVersion}
                inert={switching}
              />
            </>
          )}
        </div>
        <DeleteElementDialog />
        <EditorDialogs
          dialog={dialog}
          onDialogChange={setDialog}
          latestVersion={latestVersion}
          onReload={onReload}
          onPublishCloseAutoFocus={publishOpener.onCloseAutoFocus}
        />
        {roleDialog}
      </TooltipProvider>
    </EditorContext>
  );
}
