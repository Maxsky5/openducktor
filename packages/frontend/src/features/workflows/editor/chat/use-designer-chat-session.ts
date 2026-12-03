import { useCallback, useEffect } from "react";
import { useSearchParams } from "react-router";
import { useEditorChat, useEditorChatStore, workspaceChatOf } from "./editor-chat-store";

/** The search parameter of the editor URL that names the open `Workflow designer` session. */
const CHAT_SESSION_PARAM = "chat";

/**
 * The open session of the chat of a workspace, or null for a new chat. The store keeps the choice
 * of the user while they open other workflows, and the URL follows it, so a reload reopens it.
 * Before the first choice of this app run, the URL names the session.
 */
export function useDesignerChatSession(workspaceId: string) {
  const store = useEditorChatStore();
  const chosenSessionId = useEditorChat((state) => workspaceChatOf(state, workspaceId).sessionId);
  const [params, setParams] = useSearchParams();
  const urlSessionId = params.get(CHAT_SESSION_PARAM);
  const sessionId = chosenSessionId === undefined ? urlSessionId : chosenSessionId;

  useEffect(() => {
    // After a reload, the store takes the session of the URL, so a move to another workflow keeps it.
    if (chosenSessionId === undefined) {
      if (urlSessionId !== null) store.getState().selectSession(workspaceId, urlSessionId);
      return;
    }
    if (chosenSessionId === urlSessionId) return;
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (chosenSessionId === null) next.delete(CHAT_SESSION_PARAM);
        else next.set(CHAT_SESSION_PARAM, chosenSessionId);
        return next;
      },
      { replace: true },
    );
  }, [chosenSessionId, setParams, store, urlSessionId, workspaceId]);

  const selectSession = useCallback(
    (nextSessionId: string | null) => store.getState().selectSession(workspaceId, nextSessionId),
    [store, workspaceId],
  );

  return { sessionId, selectSession };
}
