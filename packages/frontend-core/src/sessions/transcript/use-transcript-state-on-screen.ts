import { useLayoutEffect, useRef } from "react";
import type { AgentSessionTranscriptState } from "../agent-orchestrator/transcript/session-transcript-state";
import { showsTranscriptSession } from "./agent-chat-transcript-presentation";

const VISIBLE: AgentSessionTranscriptState = Object.freeze({ kind: "visible" });

/**
 * The transcript state to show. A transcript that is on screen keeps its messages while it reads
 * its history again, as after a live gap, and the read then adds the missed ones in place. A stale
 * transcript that opens, or that returns to the screen, waits for its messages instead.
 */
export const useTranscriptStateOnScreen = (
  sessionKey: string | null,
  state: AgentSessionTranscriptState,
): AgentSessionTranscriptState => {
  const shownKeyRef = useRef<string | null>(null);
  const keepsMessages =
    state.kind === "session_loading" &&
    state.reason === "refresh" &&
    sessionKey !== null &&
    shownKeyRef.current === sessionKey;
  const shownState = keepsMessages ? VISIBLE : state;
  const shownKey = showsTranscriptSession(shownState) ? sessionKey : null;
  useLayoutEffect(() => {
    shownKeyRef.current = shownKey;
    return () => {
      shownKeyRef.current = null;
    };
  }, [shownKey]);
  return shownState;
};
