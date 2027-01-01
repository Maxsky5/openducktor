import type { ComposerPolicyModel } from "@openducktor/frontend-core/sessions/composer/agent-chat-composer-policy";
import type { AgentChatComposerModel } from "./agent-chat.types";

export type ComposerState = ComposerPolicyModel &
  Pick<AgentChatComposerModel, "displayedSessionKey" | "draftScope"> &
  Pick<AgentChatComposerModel["delivery"], "handoff" | "onSend">;

/**
 * The flat chat state that the shared composer rules read: what the composer allows, and how a send
 * or a steer goes out. The mobile app gives the same rules its own state.
 */
export const composerStateOf = ({
  activity,
  delivery,
  displayedSessionKey,
  draftScope,
  modelControls,
  promptInput,
}: AgentChatComposerModel): ComposerState => {
  const { support, slashCommands, pullRequestSource, sessionMentionScope } = promptInput;
  return {
    ...activity,
    ...delivery,
    ...support,
    displayedSessionKey,
    draftScope,
    supportsSlashCommands: slashCommands.supportsSlashCommands,
    pullRequestSource,
    sessionMentionScope,
    speed: modelControls.speed,
    selectedModelDescriptor: modelControls.selectedModelDescriptor,
  };
};
