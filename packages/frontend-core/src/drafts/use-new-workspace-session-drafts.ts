import { knownWorkspaceIds } from "../workspaces/workspace-functions";
import { type WorkspaceSessionRefInput } from "@openducktor/contracts";
import { replaceEqualDeep } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { useRunners } from "../queries/runners";
import { useClientConnection } from "../connection/client-connection-react";
import type {
  WorkspaceSessionDraft,
  WorkspaceSessionDraftOptions,
} from "./new-workspace-session-draft-store";

export const useNewWorkspaceSessionDraft = (
  draftId: string | null | undefined,
): WorkspaceSessionDraft | null => {
  const { drafts } = useClientConnection();
  const store = drafts.newWorkspaceSessions;
  const readDraft = useCallback(() => (draftId ? store.getDraft(draftId) : null), [draftId, store]);
  return useSyncExternalStore(store.subscribe, readDraft, readDraft);
};

/**
 * The options of a draft of the workspace, or null without this draft. A change of its text does not
 * render the caller.
 */
export const useWorkspaceSessionDraftOptions = (
  workspaceId: string,
  draftId: string | null,
): WorkspaceSessionDraftOptions | null => {
  const store = useClientConnection().drafts.newWorkspaceSessions;
  const readOptions = useCallback(() => {
    const draft = draftId === null ? null : store.getDraft(draftId);
    return draft?.workspaceId === workspaceId ? draft.options : null;
  }, [draftId, store, workspaceId]);
  return useSyncExternalStore(store.subscribe, readOptions, readOptions);
};

/** The IDs of all drafts. The list keeps its identity while the user changes a draft. */
export const useWorkspaceSessionDraftRefs = (): readonly WorkspaceSessionRefInput[] => {
  const store = useClientConnection().drafts.newWorkspaceSessions;
  const cached = useRef<readonly WorkspaceSessionRefInput[]>([]);
  const readRefs = useCallback(() => {
    cached.current = replaceEqualDeep(
      cached.current,
      store.getSnapshot().map(({ id, workspaceId }) => ({ workspaceId, sessionId: id })),
    );
    return cached.current;
  }, [store]);
  return useSyncExternalStore(store.subscribe, readRefs, readRefs);
};

/** Holds a store-owned draft view lease while `active` is true and `draftId` is set. */
export const useDraftViewLease = (draftId: string | null | undefined, active = true): void => {
  const { drafts } = useClientConnection();
  const store = drafts.newWorkspaceSessions;
  useEffect(() => {
    if (!active || !draftId) return;
    return store.attachDraftView(draftId);
  }, [active, draftId, store]);
};

/**
 * Prunes drafts belonging to removed workspaces once workspace records are current. No project can
 * have drafts before the workspace lists have it, so its drafts and its runner choice stay.
 */
export const usePruneRemovedWorkspaceDrafts = ({
  workspaceRecordsAreCurrent,
  openWorkspaceIds,
  closedWorkspaceIds,
}: {
  workspaceRecordsAreCurrent: boolean;
  openWorkspaceIds: readonly string[];
  closedWorkspaceIds: readonly string[];
}): void => {
  const { drafts, runnerSelection } = useClientConnection();
  const serverId = useRunners().data?.serverId;
  useEffect(() => {
    if (!workspaceRecordsAreCurrent) return;
    const known = knownWorkspaceIds([...openWorkspaceIds, ...closedWorkspaceIds]);
    drafts.newWorkspaceSessions.pruneRemovedWorkspaces(known);
    if (serverId) runnerSelection.prune(serverId, known);
  }, [
    closedWorkspaceIds,
    runnerSelection,
    serverId,
    drafts.newWorkspaceSessions,
    openWorkspaceIds,
    workspaceRecordsAreCurrent,
  ]);
};
