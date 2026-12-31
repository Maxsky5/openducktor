import type { AgentSessionTranscriptState } from "../agent-orchestrator/transcript/session-transcript-state";
import type { AgentChatTranscriptNotice } from "../send/agent-chat.types";
import type {
  AgentChatTranscriptPresentation,
  AgentChatTranscriptSession,
} from "./agent-chat-transcript.types";
import type { AgentSessionTranscriptTarget } from "./agent-session-transcript-target";

type ResolveAgentChatTranscriptPresentationArgs = {
  workspaceId: string | null;
  sessionKey: string | null;
  session: AgentChatTranscriptSession | null;
  target: AgentSessionTranscriptTarget | null;
  state: AgentSessionTranscriptState;
  notice: AgentChatTranscriptNotice | null;
};

/** True when the messages of the session show in this state. */
export const showsTranscriptSession = (state: AgentSessionTranscriptState): boolean =>
  state.kind === "visible" || state.kind === "runtime_waiting";

export const resolveAgentChatTranscriptPresentation = ({
  workspaceId,
  sessionKey,
  session,
  target,
  state,
  notice,
}: ResolveAgentChatTranscriptPresentationArgs): AgentChatTranscriptPresentation => {
  if (
    session &&
    (showsTranscriptSession(state) ||
      (state.kind === "failed" && session.hasEarlierHandoffSegments))
  ) {
    return {
      kind: "session",
      workspaceId,
      session,
      target,
      displayedSessionKey: sessionKey,
      shouldResetWindow: false,
      notice,
    };
  }

  return {
    kind: "empty",
    workspaceId,
    session: null,
    target,
    displayedSessionKey: sessionKey,
    shouldResetWindow: state.kind === "session_loading",
    notice,
  };
};
