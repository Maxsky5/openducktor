import type { ReusablePrompt } from "@openducktor/contracts";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { AgentChatComposerDraft } from "../../drafts/agent-chat-composer-draft";
import { settingsSnapshotQueryOptions } from "../../queries/workspace";
import type { AgentChatMessage } from "../../types/agent-orchestrator";
import { buildPendingUserMessage } from "../agent-orchestrator/support/pending-user-message";
import { draftToShownParts } from "../send/agent-chat-send-draft";

const NO_PROMPTS: ReusablePrompt[] = [];

/** The transcript message of a first message that the runtime did not report yet. */
export const usePendingFirstMessage = (composer: AgentChatComposerDraft): AgentChatMessage => {
  const reusablePrompts =
    useQuery(settingsSnapshotQueryOptions()).data?.reusablePrompts ?? NO_PROMPTS;
  return useMemo(
    () =>
      buildPendingUserMessage({
        submissionId: "first-message",
        parts: draftToShownParts({ draft: composer, reusablePrompts }),
        model: null,
        isSteer: false,
      }),
    [composer, reusablePrompts],
  );
};
