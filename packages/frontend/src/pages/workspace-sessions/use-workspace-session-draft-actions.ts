import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useCallback, useState } from "react";
import { useSessionMenu } from "@/components/layout/sidebar/session-menu-provider";
import { readSessionDraftLosses } from "@/features/session-drafts/session-draft-losses";

/**
 * Discards the shown draft, or moves it to another workspace. The tabs of the draft close on a move,
 * so it asks first when a file has unsaved edits or a terminal runs a command.
 */
export function useWorkspaceSessionDraftActions({
  workspaceId,
  draftId,
  isBottomPanelOpen,
  onSwitch,
}: {
  workspaceId: string;
  /** Null while the page shows no draft. */
  draftId: string | null;
  isBottomPanelOpen: boolean;
  /** Rejects when the draft cannot move. */
  onSwitch: (workspaceId: string, isBottomPanelOpen: boolean) => Promise<void>;
}) {
  const connection = useClientConnection();
  const { requestDiscardDraft } = useSessionMenu();
  const [question, setQuestion] = useState<{
    workspaceId: string;
    files: number;
    terminals: number;
  } | null>(null);
  const onDiscard = useCallback(() => {
    if (draftId !== null) requestDiscardDraft({ workspaceId, draftId });
  }, [draftId, requestDiscardDraft, workspaceId]);
  const showSwitchFailure = useCallback(
    (cause: unknown) =>
      connection.feedback.show("error", "Could not move the draft to another workspace", {
        description: errorMessage(cause),
      }),
    [connection],
  );
  const switchTo = useCallback(
    (nextWorkspaceId: string) =>
      void onSwitch(nextWorkspaceId, isBottomPanelOpen).catch(showSwitchFailure),
    [isBottomPanelOpen, onSwitch, showSwitchFailure],
  );
  const onSwitchWorkspace = useCallback(
    (nextWorkspaceId: string) => {
      if (draftId === null || nextWorkspaceId === workspaceId) return;
      readSessionDraftLosses(connection, { workspaceId, sessionId: draftId }).then(
        ({ unsavedFiles, runningCommands }) => {
          if (unsavedFiles + runningCommands === 0) switchTo(nextWorkspaceId);
          else
            setQuestion({
              workspaceId: nextWorkspaceId,
              files: unsavedFiles,
              terminals: runningCommands,
            });
        },
        showSwitchFailure,
      );
    },
    [connection, draftId, showSwitchFailure, switchTo, workspaceId],
  );
  return {
    onDiscard,
    onSwitchWorkspace,
    switchQuestion: {
      candidate: question,
      onCancel: () => setQuestion(null),
      onConfirm: () => {
        if (!question) return;
        setQuestion(null);
        switchTo(question.workspaceId);
      },
    },
  };
}
