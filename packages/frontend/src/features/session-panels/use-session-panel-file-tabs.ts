import type { ArchiveFileDraft } from "@openducktor/frontend-core/operations/background-operation-store";
import type { ChatLinkedFile } from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import { type RefObject, useCallback, useEffect, useMemo, useState } from "react";
import { taskExecutionSelectedFileKey } from "@/components/features/agents/task-execution-file-explorer-model";
import { useFileTabRegistry } from "@/features/file-tabs/file-tab-registry";
import type { TaskExecutionFilePreviewLeavePolicy } from "@/components/features/agents/file-preview/file-editor-state";
import type { PanelId } from "./panel-tab-kinds";
import {
  closePanelTab,
  fileEntryId,
  type FileTabEntry,
  findPanelTab,
  keepFilePanelTab,
  openFilePanelTab,
  panelLayoutFiles,
  pickFilePanelTab,
  type SessionPanelLayout,
  type SessionPanelLayoutUpdate,
  type SessionPanelOwner,
  selectPanelTab,
  sessionPanelOwnerKey,
} from "./session-panel-layout";
import { useSessionPanelLayoutStore } from "./session-panel-layout-store";

/** The close of a file tab with unsaved edits, which waits for the user. */
export type FileCloseDialogModel = {
  candidate: { panel: PanelId; tab: FileTabEntry } | null;
  onKeepEditing: () => void;
  /** Closes the tab and gives its dropped draft to `onDiscardDrafts`, such as for a chat archive. */
  onDiscard: (onDiscardDrafts?: (drafts: readonly ArchiveFileDraft[]) => void) => void;
};

export type SessionPanelFiles = {
  /**
   * Opens a file, or selects its open tab, and shows its panel. A new file opens in the preview tab
   * of the right panel. With `focus`, keyboard focus moves into the file view.
   */
  open: (file: ChatLinkedFile, options: { focus: boolean }) => void;
  /** The files of all file tabs of the owner. */
  openFiles: readonly ChatLinkedFile[];
  /** The root folders of the open files, each once. */
  openRootPaths: readonly string[];
};

type LatestFileTabsState = {
  owner: SessionPanelOwner | null;
  ownerKey: string | null;
  layout: SessionPanelLayout;
};

type SessionPanelFileTabs = {
  files: SessionPanelFiles;
  fileClose: FileCloseDialogModel;
  pickFile: (panel: PanelId, file: ChatLinkedFile) => void;
  keepFile: (entryId: string) => void;
  /**
   * Asks to close a file tab, and tells whether it can close now. A tab with unsaved edits opens
   * the close question, and a tab whose file saves now stays open.
   */
  requestClose: (panel: PanelId, tab: FileTabEntry) => boolean;
  /** How a file tab leaves: `confirm` with unsaved edits, `defer` while its file saves. */
  leavePolicy: (tab: FileTabEntry) => TaskExecutionFilePreviewLeavePolicy;
  /** The unsaved draft of a file tab, which a close drops. */
  draftOf: (tab: FileTabEntry) => ArchiveFileDraft | null;
};

/**
 * Opens, picks, keeps, and closes the file tabs of the owner, and keeps the file tab registry in
 * step with the layout.
 */
export function useSessionPanelFileTabs({
  layout,
  ownerKey,
  latest,
  update,
  showPanel,
  requestFileFocus,
}: {
  layout: SessionPanelLayout;
  ownerKey: string | null;
  latest: RefObject<LatestFileTabsState>;
  update: SessionPanelLayoutUpdate;
  /** Shows a panel that a file opens in. */
  showPanel: (panel: PanelId) => void;
  /** Moves keyboard focus into the view of a file tab. */
  requestFileFocus: (entryId: string) => void;
}): SessionPanelFileTabs {
  const registry = useFileTabRegistry();
  const layoutStore = useSessionPanelLayoutStore();
  // A file whose tab closed, or whose preview tab shows another file, leaves the registry.
  // A selection change keeps the panels, so the files keep their identity on a tab click.
  const { panels } = layout;
  const fileEntries = useMemo(() => panelLayoutFiles({ panels }), [panels]);
  const fileKeys = useMemo(
    () => new Set(fileEntries.map((entry) => taskExecutionSelectedFileKey(entry.file))),
    [fileEntries],
  );
  useEffect(() => {
    if (ownerKey !== null) registry.retain(ownerKey, fileKeys);
  }, [fileKeys, ownerKey, registry]);
  useEffect(
    () =>
      layoutStore.subscribePrunes((owners) =>
        registry.removeOwners(owners.map(sessionPanelOwnerKey)),
      ),
    [layoutStore, registry],
  );

  const openFile = useCallback(
    (file: ChatLinkedFile, { focus }: { focus: boolean }): void => {
      const { owner, layout: current } = latest.current;
      if (!owner) return;
      const entryId = fileEntryId(file);
      // A new preview tab gets a view key that no other tab of the session has.
      const newViewKey = `view:${crypto.randomUUID()}`;
      update((layoutState, ctx) => openFilePanelTab(layoutState, ctx, file, newViewKey));
      showPanel(findPanelTab(current, entryId)?.panel ?? "right");
      if (focus) requestFileFocus(entryId);
    },
    [latest, requestFileFocus, showPanel, update],
  );
  const pickFile = useCallback(
    (panel: PanelId, file: ChatLinkedFile): void => {
      update((current, ctx) => pickFilePanelTab(current, ctx, panel, file));
      showPanel(panel);
      requestFileFocus(fileEntryId(file));
    },
    [requestFileFocus, showPanel, update],
  );
  const keepFile = useCallback(
    (entryId: string): void => update((current) => keepFilePanelTab(current, entryId)),
    [update],
  );

  const [closeCandidate, setCloseCandidate] = useState<FileCloseDialogModel["candidate"]>(null);
  const leavePolicy = useCallback(
    (tab: FileTabEntry): TaskExecutionFilePreviewLeavePolicy => {
      const owner = latest.current.ownerKey;
      if (owner === null) return "allow";
      return registry.read(owner, taskExecutionSelectedFileKey(tab.file))?.leavePolicy ?? "allow";
    },
    [latest, registry],
  );
  const draftOf = useCallback(
    (tab: FileTabEntry): ArchiveFileDraft | null => {
      const owner = latest.current.ownerKey;
      if (owner === null) return null;
      return registry.read(owner, taskExecutionSelectedFileKey(tab.file))?.draft ?? null;
    },
    [latest, registry],
  );
  const requestClose = useCallback(
    (panel: PanelId, tab: FileTabEntry): boolean => {
      if (latest.current.ownerKey === null) return true;
      const policy = leavePolicy(tab);
      // A save that runs keeps the tab, as the file view did before tabs.
      if (policy === "confirm") setCloseCandidate({ panel, tab });
      return policy === "allow";
    },
    [latest, leavePolicy],
  );
  const fileClose = useMemo<FileCloseDialogModel>(
    () => ({
      candidate: closeCandidate,
      onKeepEditing: () => {
        if (!closeCandidate) return;
        setCloseCandidate(null);
        const { panel, tab } = closeCandidate;
        update((current, ctx) => selectPanelTab(current, ctx, panel, tab.id));
        requestFileFocus(tab.id);
      },
      onDiscard: (onDiscardDrafts) => {
        if (!closeCandidate) return;
        setCloseCandidate(null);
        const { panel, tab } = closeCandidate;
        const draft = draftOf(tab);
        if (draft) onDiscardDrafts?.([draft]);
        update((current, ctx) => closePanelTab(current, ctx, panel, tab.id));
      },
    }),
    [closeCandidate, draftOf, requestFileFocus, update],
  );
  // A close question of another owner does not stay open after a switch.
  if (
    closeCandidate !== null &&
    !layout.panels[closeCandidate.panel].some((entry) => entry.id === closeCandidate.tab.id)
  ) {
    setCloseCandidate(null);
  }

  const openFiles = useMemo(() => fileEntries.map((entry) => entry.file), [fileEntries]);
  const openRootPaths = useMemo(
    () => [...new Set(openFiles.map((file) => file.rootPath))],
    [openFiles],
  );
  const files = useMemo<SessionPanelFiles>(
    () => ({ open: openFile, openFiles, openRootPaths }),
    [openFile, openFiles, openRootPaths],
  );
  return {
    files,
    fileClose,
    pickFile,
    keepFile,
    requestClose,
    leavePolicy,
    draftOf,
  };
}
