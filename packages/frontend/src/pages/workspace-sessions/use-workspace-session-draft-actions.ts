import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useCallback, useState } from "react";
import { useSessionMenu } from "@/components/layout/sidebar/session-menu-provider";
import { readSessionDraftLosses } from "@/features/session-drafts/session-draft-losses";

/** Moves the draft to another workspace or runner. Rejects when the draft cannot move. */
type MoveDraft = (isBottomPanelOpen: boolean) => Promise<void>;

/**
 * Discards the shown draft, or moves it to another workspace or runner. The tabs of the draft close
 * on a move, so it asks first when a file has unsaved edits or a terminal runs a command.
 */
export function useWorkspaceSessionDraftActions({
  workspaceId,
  draftId,
  isBottomPanelOpen,
  onMoveToWorkspace,
  onMoveToRunner,
}: {
  workspaceId: string;
  /** Null while the page shows no draft. */
  draftId: string | null;
  isBottomPanelOpen: boolean;
  onMoveToWorkspace: (workspaceId: string, isBottomPanelOpen: boolean) => Promise<void>;
  onMoveToRunner: (apply: () => void, isBottomPanelOpen: boolean) => Promise<void>;
}) {
  const connection = useClientConnection();
  const { requestDiscardDraft } = useSessionMenu();
  const [question, setQuestion] = useState<{
    move: MoveDraft;
    place: "workspace" | "runner";
    files: number;
    terminals: number;
  } | null>(null);
  const onDiscard = useCallback(() => {
    if (draftId !== null) requestDiscardDraft({ workspaceId, draftId });
  }, [draftId, requestDiscardDraft, workspaceId]);
  const showFailure = useCallback(
    (place: "workspace" | "runner", cause: unknown) =>
      connection.feedback.show("error", `Could not move the draft to another ${place}`, {
        description: errorMessage(cause),
      }),
    [connection],
  );
  const runMove = useCallback(
    (place: "workspace" | "runner", move: MoveDraft) =>
      void move(isBottomPanelOpen).catch((cause: unknown) => showFailure(place, cause)),
    [isBottomPanelOpen, showFailure],
  );
  const requestMove = useCallback(
    (place: "workspace" | "runner", move: MoveDraft) => {
      if (draftId === null) return;
      readSessionDraftLosses(connection, { workspaceId, sessionId: draftId }).then(
        ({ unsavedFiles, runningCommands }) => {
          if (unsavedFiles + runningCommands === 0) runMove(place, move);
          else setQuestion({ move, place, files: unsavedFiles, terminals: runningCommands });
        },
        (cause: unknown) => showFailure(place, cause),
      );
    },
    [connection, draftId, runMove, showFailure, workspaceId],
  );
  const onSwitchWorkspace = useCallback(
    (nextWorkspaceId: string) => {
      if (nextWorkspaceId === workspaceId) return;
      requestMove("workspace", (isOpen) => onMoveToWorkspace(nextWorkspaceId, isOpen));
    },
    [onMoveToWorkspace, requestMove, workspaceId],
  );
  const onSwitchRunner = useCallback(
    (apply: () => void) => {
      // A draft without panel items moves at once, also while its runner is offline.
      if (draftId !== null && connection.drafts.newWorkspaceSessions.hasToolItems(draftId))
        requestMove("runner", (isOpen) => onMoveToRunner(apply, isOpen));
      else apply();
    },
    [connection, draftId, onMoveToRunner, requestMove],
  );
  return {
    onDiscard,
    onSwitchWorkspace,
    onSwitchRunner,
    switchQuestion: {
      candidate: question,
      onCancel: () => setQuestion(null),
      onConfirm: () => {
        if (!question) return;
        setQuestion(null);
        runMove(question.place, question.move);
      },
    },
  };
}
