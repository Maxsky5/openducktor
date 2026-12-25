import type { WorkspaceSession } from "@openducktor/contracts";
import {
  DIALOG_READ_FRESH_MS,
  startEarlyDialogRead,
} from "@openducktor/frontend-core/queries/early-dialog-read";
import { workspaceSessionArchivePreviewQueryOptions } from "@openducktor/frontend-core/queries/workspace-session-archive";
import { isWorktreeChat } from "@openducktor/frontend-core/workspace-sessions/workspace-session-archive-plan";
import { useQueryClient } from "@tanstack/react-query";
import { useActionIntent } from "@/lib/use-action-intent";

/** Handlers of an Archive control that start the worktree preview of its dialog before a click. */
export function useArchiveIntent(workspaceId: string, record: WorkspaceSession | null) {
  const queryClient = useQueryClient();
  const startPreview = (sessionId: string): void =>
    startEarlyDialogRead(queryClient, {
      ...workspaceSessionArchivePreviewQueryOptions(workspaceId, sessionId),
      staleTime: DIALOG_READ_FRESH_MS,
    });
  return useActionIntent(
    record && isWorktreeChat(record) ? () => startPreview(record.id) : undefined,
  );
}
