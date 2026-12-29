import {
  type AgentSessionTranscriptState,
  isAgentSessionTranscriptLoading,
  isAgentSessionTranscriptVisible,
} from "../agent-orchestrator/transcript/session-transcript-state";
import type { AgentChatEmptyStateModel } from "../send/agent-chat.types";
import { errorMessageFromUnknown } from "./runtime-transcript-error";

type RuntimeTranscriptSurfaceState = {
  /**
   * An error that the transcript notice does not show, such as a settings read failure. A failed
   * history read shows only in the notice, with its Retry.
   */
  auxiliaryError: string | null;
  emptyState: AgentChatEmptyStateModel | null;
};

type RuntimeTranscriptSurfaceStateInput = {
  transcriptState: AgentSessionTranscriptState;
  chatSettingsError: unknown;
};

export const deriveRuntimeTranscriptSurfaceState = ({
  transcriptState,
  chatSettingsError,
}: RuntimeTranscriptSurfaceStateInput): RuntimeTranscriptSurfaceState => {
  const settingsError = chatSettingsError
    ? `Failed to load session settings: ${errorMessageFromUnknown(
        chatSettingsError,
        "Settings read failed.",
      )}`
    : null;
  const loadError =
    settingsError ?? (transcriptState.kind === "failed" ? transcriptState.message : null);
  let emptyState: AgentChatEmptyStateModel | null = null;
  if (loadError) {
    emptyState = { title: `Failed to load conversation: ${loadError}` };
  } else if (
    !isAgentSessionTranscriptVisible(transcriptState) &&
    !isAgentSessionTranscriptLoading(transcriptState)
  ) {
    emptyState = {
      title:
        transcriptState.kind === "empty" && transcriptState.reason !== "unavailable"
          ? "Select a repository and session to view the conversation."
          : "Conversation unavailable.",
    };
  }

  return {
    auxiliaryError: settingsError,
    emptyState,
  };
};
