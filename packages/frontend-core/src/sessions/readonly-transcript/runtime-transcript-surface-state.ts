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

const deriveSettingsError = ({
  chatSettingsError,
}: Pick<RuntimeTranscriptSurfaceStateInput, "chatSettingsError">): string | null =>
  chatSettingsError
    ? `Failed to load session settings: ${errorMessageFromUnknown(
        chatSettingsError,
        "Settings read failed.",
      )}`
    : null;

const toUnavailableConversationEmptyState = ({
  transcriptState,
  loadError,
}: {
  transcriptState: AgentSessionTranscriptState;
  loadError: string | null;
}): AgentChatEmptyStateModel => {
  if (loadError) {
    return {
      title: `Failed to load conversation: ${loadError}`,
    };
  }

  if (transcriptState.kind !== "empty" || transcriptState.reason === "unavailable") {
    return {
      title: "Conversation unavailable.",
    };
  }

  return {
    title: "Select a repository and session to view the conversation.",
  };
};

export const deriveRuntimeTranscriptSurfaceState = ({
  transcriptState,
  chatSettingsError,
}: RuntimeTranscriptSurfaceStateInput): RuntimeTranscriptSurfaceState => {
  const settingsError = deriveSettingsError({ chatSettingsError });
  const loadError =
    settingsError ?? (transcriptState.kind === "failed" ? transcriptState.message : null);
  const isTranscriptLoading = isAgentSessionTranscriptLoading(transcriptState);
  const isTranscriptVisible = isAgentSessionTranscriptVisible(transcriptState);
  const emptyState =
    loadError || (!isTranscriptVisible && !isTranscriptLoading)
      ? toUnavailableConversationEmptyState({
          transcriptState,
          loadError,
        })
      : null;

  return {
    auxiliaryError: settingsError,
    emptyState,
  };
};
