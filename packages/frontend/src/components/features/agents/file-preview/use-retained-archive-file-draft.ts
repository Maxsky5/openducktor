import type { WorkspaceSessionRefInput } from "@openducktor/contracts";
import { connectionOf } from "@openducktor/frontend-core/connection/client-connection";
import type {
  ArchiveFileDraft,
  BackgroundOperationStore,
} from "@openducktor/frontend-core/operations/background-operation-store";
import type { QueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

/** Drops the background copies of discarded chat drafts, so an archive of the chat skips them. */
export const dropChatArchiveDrafts = (
  operations: Pick<BackgroundOperationStore, "replaceArchiveDraft">,
  { workspaceId, sessionId }: WorkspaceSessionRefInput,
  drafts: readonly ArchiveFileDraft[],
): void => {
  for (const draft of drafts) operations.replaceArchiveDraft(workspaceId, sessionId, draft);
};

/** Keep edits available when archive closes the editor or the chat. */
export const useRetainedArchiveFileDraft = (
  queryClient: QueryClient,
  workspaceSession: WorkspaceSessionRefInput | undefined,
  archiveDraftRef: { current: ArchiveFileDraft | null } | undefined,
) => {
  const drafts = archiveDraftRef ? connectionOf(queryClient).backgroundOperations : undefined;
  const workspaceId = workspaceSession?.workspaceId;
  const sessionId = workspaceSession?.sessionId;
  /**
   * Keeps the background copy of the draft in step with the editor. It stores the draft object of
   * the editor itself, so a draft that an archive or a discard gives back matches the copy.
   */
  const syncArchiveDraft = useCallback(
    (current: ArchiveFileDraft | null, fileId: string | null): void => {
      if (!archiveDraftRef || !workspaceId || !sessionId || !drafts) return;
      const previous = archiveDraftRef.current;
      if (previous === current) return;
      const sameFile = previous?.fileId === fileId;
      drafts.replaceArchiveDraft(
        workspaceId,
        sessionId,
        sameFile ? previous : null,
        current ?? undefined,
      );
      archiveDraftRef.current = current;
    },
    [archiveDraftRef, drafts, sessionId, workspaceId],
  );

  const readRetainedDraft = useCallback(
    (fileId: string) => {
      if (!archiveDraftRef || !workspaceId || !sessionId || !drafts) return undefined;
      const draft = drafts.getArchiveDraft(workspaceId, sessionId, fileId);
      if (draft) archiveDraftRef.current = draft;
      return draft;
    },
    [archiveDraftRef, drafts, sessionId, workspaceId],
  );
  return { readRetainedDraft, syncArchiveDraft };
};
