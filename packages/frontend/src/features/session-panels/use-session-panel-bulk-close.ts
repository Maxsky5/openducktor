import type { ArchiveFileDraft } from "@openducktor/frontend-core/operations/background-operation-store";
import { type RefObject, useCallback, useMemo, useState } from "react";
import type { TerminalSessionsModel } from "@openducktor/frontend-core/terminals/use-terminals";
import { terminalCloseNeedsConfirmation } from "@openducktor/frontend-core/terminals/terminal-tab-presentation";
import type { TaskExecutionFilePreviewLeavePolicy } from "@/components/features/agents/file-preview/file-editor-state";
import type { PanelId } from "./panel-tab-kinds";
import {
  closePanelTab,
  type FileTabEntry,
  type ResolvedPanelTab,
  type SessionPanelLayoutUpdate,
  selectPanelTab,
} from "./session-panel-layout";

/** The tabs that a bulk close acts on, around the tab of the menu. */
export type BulkCloseScope = "others" | "to_right" | "all";

/** What the tabs of a bulk close give back: the dropped drafts, and the tabs that the layout drops. */
export type BulkCloseBatch = { drafts: ArchiveFileDraft[]; entryIds: string[] };

/** The one question of a bulk close whose tabs have unsaved edits or running commands. */
export type BulkCloseDialogModel = {
  candidate: { files: number; terminals: number } | null;
  onCancel: () => void;
  /** Closes the tabs and gives their dropped drafts to `onDiscardDrafts`. */
  onConfirm: (onDiscardDrafts?: (drafts: readonly ArchiveFileDraft[]) => void) => void;
};

/**
 * The tabs of a panel that a bulk close removes, or null when the tab is gone. The New tab does
 * not count as a tab, and each bulk close also removes it.
 */
const bulkCloseTabs = (
  tabs: readonly ResolvedPanelTab[],
  entryId: string,
  scope: BulkCloseScope,
): ResolvedPanelTab[] | null => {
  const counted = tabs.filter((tab) => tab.kind !== "new_tab");
  const index = counted.findIndex((tab) => tab.id === entryId);
  if (index < 0) return null;
  let closing = counted;
  if (scope === "others") closing = counted.filter((tab) => tab.id !== entryId);
  else if (scope === "to_right") closing = counted.slice(index + 1);
  return [...closing, ...tabs.filter((tab) => tab.kind === "new_tab")];
};

type Candidate = {
  ownerKey: string;
  panel: PanelId;
  entryId: string;
  scope: BulkCloseScope;
  files: number;
  terminals: number;
};

/**
 * Closes several tabs of a panel. When a tab has unsaved edits or a running command, one question
 * covers the whole batch, and Cancel closes no tab. Each tab then closes as its own close does,
 * without its own question.
 */
export function useSessionPanelBulkClose({
  ownerKey,
  latest,
  update,
  fileLeavePolicy,
  closeConfirmed,
}: {
  ownerKey: string | null;
  latest: RefObject<{
    ownerKey: string | null;
    tabs: Record<PanelId, readonly ResolvedPanelTab[]>;
    selected: Record<PanelId, string | null>;
    terminals: Pick<TerminalSessionsModel, "runningCommandTerminalIds">;
  }>;
  update: SessionPanelLayoutUpdate;
  /** How a file tab leaves: `confirm` with unsaved edits. */
  fileLeavePolicy: (tab: FileTabEntry) => TaskExecutionFilePreviewLeavePolicy;
  /**
   * Closes a tab without its question. It adds the dropped draft and the tab that the layout
   * drops to `batch`, so one layout update removes all of them.
   */
  closeConfirmed: (panel: PanelId, tab: ResolvedPanelTab, batch: BulkCloseBatch) => void;
}) {
  const [candidate, setCandidate] = useState<Candidate | null>(null);

  /** Why a tab asks before it closes: unsaved edits or a running command. */
  const needsQuestion = useCallback(
    (tab: ResolvedPanelTab): "file" | "terminal" | null => {
      if (tab.kind === "file") return fileLeavePolicy(tab) === "confirm" ? "file" : null;
      if (tab.kind !== "terminal") return null;
      const running = latest.current.terminals.runningCommandTerminalIds;
      return terminalCloseNeedsConfirmation(tab.terminal, running) ? "terminal" : null;
    },
    [fileLeavePolicy, latest],
  );

  const run = useCallback(
    (
      panel: PanelId,
      entryId: string,
      scope: BulkCloseScope,
      onDiscardDrafts?: (drafts: readonly ArchiveFileDraft[]) => void,
    ): void => {
      const tabs = bulkCloseTabs(latest.current.tabs[panel], entryId, scope);
      if (!tabs) return;
      // The tab that stays takes the selection first, so no closed tab passes it to a neighbor.
      const selected = latest.current.selected[panel];
      const keepsSelection = scope === "to_right" && !tabs.some((tab) => tab.id === selected);
      if (scope !== "all" && !keepsSelection)
        update((current, context) => selectPanelTab(current, context, panel, entryId));
      const batch: BulkCloseBatch = { drafts: [], entryIds: [] };
      for (const tab of tabs) closeConfirmed(panel, tab, batch);
      if (batch.entryIds.length > 0)
        update((current, context) =>
          batch.entryIds.reduce(
            (layout, closing) => closePanelTab(layout, context, panel, closing),
            current,
          ),
        );
      if (batch.drafts.length > 0) onDiscardDrafts?.(batch.drafts);
    },
    [closeConfirmed, latest, update],
  );

  const request = useCallback(
    (panel: PanelId, entryId: string, scope: BulkCloseScope): void => {
      const current = latest.current.ownerKey;
      const tabs = bulkCloseTabs(latest.current.tabs[panel], entryId, scope);
      if (current === null || !tabs) return;
      const reasons = tabs.map(needsQuestion);
      const files = reasons.filter((reason) => reason === "file").length;
      const terminals = reasons.filter((reason) => reason === "terminal").length;
      if (files + terminals === 0) run(panel, entryId, scope);
      else setCandidate({ ownerKey: current, panel, entryId, scope, files, terminals });
    },
    [latest, needsQuestion, run],
  );

  const cancel = useCallback(() => setCandidate(null), []);
  // A question of another owner does not show after a switch.
  const visible = candidate?.ownerKey === ownerKey ? candidate : null;
  const bulkClose = useMemo<BulkCloseDialogModel>(
    () => ({
      candidate: visible ? { files: visible.files, terminals: visible.terminals } : null,
      onCancel: cancel,
      onConfirm: (onDiscardDrafts) => {
        if (!visible) return;
        setCandidate(null);
        run(visible.panel, visible.entryId, visible.scope, onDiscardDrafts);
      },
    }),
    [cancel, run, visible],
  );
  return { request, bulkClose };
}
