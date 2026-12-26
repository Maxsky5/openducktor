import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import {
  type InlineCommentDraft,
  sessionCommentOwnerKey,
} from "@openducktor/frontend-core/drafts/inline-comment-draft-store";
import type { DraftToolItemKind } from "@openducktor/frontend-core/drafts/new-workspace-session-draft-store";
import { useInlineCommentDraftStore } from "@openducktor/frontend-core/drafts/use-inline-comment-draft-store";
import type { ChatLinkedFile } from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import type { TerminalSessionsModel } from "@openducktor/frontend-core/terminals/use-terminals";
import { useEffect, useMemo } from "react";
import { taskExecutionSelectedFileKey } from "@/components/features/agents/task-execution-file-explorer-model";
import { useBrowserAnnotations } from "@/features/browser-annotations";
import {
  type SessionPanelBrowserModel,
  type SessionPanelOwner,
  sessionPanelOwnerKey,
} from "@/features/session-panels";

const NO_COMMENTS: InlineCommentDraft[] = [];

/**
 * Tells the draft store which terminals, web pages, files, diff comments, and page annotations
 * hold the draft that the page shows. It reports a kind only while the list of that kind is current.
 */
export function useSessionDraftToolItems({
  draft,
  terminals,
  browser,
  openFiles,
}: {
  /** The panel owner of the draft that the page shows, a stable object, or null. */
  draft: Extract<SessionPanelOwner, { kind: "chat" }> | null;
  terminals: TerminalSessionsModel;
  browser: SessionPanelBrowserModel | null;
  openFiles: readonly ChatLinkedFile[];
}): void {
  const { inlineComments } = useClientConnection().drafts;
  const ownerKey = draft && sessionPanelOwnerKey(draft);
  const commentOwnerKey = draft && sessionCommentOwnerKey(draft);
  useEffect(() => {
    if (commentOwnerKey !== null) inlineComments.getState().hydrate(commentOwnerKey);
  }, [commentOwnerKey, inlineComments]);
  const comments = useInlineCommentDraftStore((state) =>
    commentOwnerKey === null || !state.hydratedOwners[commentOwnerKey]
      ? null
      : (state.draftsByOwner[commentOwnerKey] ?? NO_COMMENTS),
  );
  const draftId = draft?.sessionId ?? null;

  const terminalTabs =
    terminals.scopeKey === ownerKey && terminals.isSynced ? terminals.tabs : null;
  useReportedItems(
    draftId,
    "terminal",
    useMemo(
      () =>
        terminalTabs &&
        terminalTabs.flatMap((tab) =>
          // A tab whose terminal could not start holds nothing.
          tab.terminalId !== null || tab.requestState === "creating" ? [tab.tabId] : [],
        ),
      [terminalTabs],
    ),
  );
  const isBrowserSynced = browser !== null && browser.scopeKey === ownerKey && browser.isSynced;
  const browserTabs = isBrowserSynced ? browser.tabs : null;
  const openingTabIds = isBrowserSynced ? browser.openingTabIds : null;
  useReportedItems(
    draftId,
    "browser",
    useMemo(
      () =>
        browserTabs && openingTabIds && [...browserTabs.map((tab) => tab.tabId), ...openingTabIds],
      [browserTabs, openingTabIds],
    ),
  );
  useReportedItems(
    draftId,
    "file",
    useMemo(() => openFiles.map(taskExecutionSelectedFileKey), [openFiles]),
  );
  useReportedItems(
    draftId,
    "comment",
    // An edit makes a new revision. It counts as a new item, so it restarts the expiry of the draft.
    useMemo(() => comments && comments.map(({ id, revision }) => `${id}:${revision}`), [comments]),
  );
  const { annotations } = useBrowserAnnotations(
    draft && {
      kind: "workspace_session",
      workspaceId: draft.workspaceId,
      sessionId: draft.sessionId,
    },
  );
  useReportedItems(
    draftId,
    "annotation",
    useMemo(() => annotations.map((annotation) => annotation.id), [annotations]),
  );
}

function useReportedItems(
  draftId: string | null,
  kind: DraftToolItemKind,
  /** Null while the list is not current. */
  itemIds: readonly string[] | null,
): void {
  const { newWorkspaceSessions } = useClientConnection().drafts;
  useEffect(() => {
    if (draftId === null || itemIds === null) return;
    newWorkspaceSessions.setToolItems(draftId, kind, new Set(itemIds));
  }, [draftId, itemIds, kind, newWorkspaceSessions]);
}
