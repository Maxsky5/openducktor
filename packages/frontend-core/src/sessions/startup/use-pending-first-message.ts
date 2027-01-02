import type { ReusablePrompt } from "@openducktor/contracts";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { AgentChatComposerDraft } from "../../drafts/agent-chat-composer-draft";
import { settingsSnapshotQueryOptions } from "../../queries/workspace";
import type { AgentChatMessage } from "../../types/agent-orchestrator";
import { now } from "../agent-orchestrator/support/core";
import { buildPendingUserMessage } from "../agent-orchestrator/support/pending-user-message";
import { draftToShownParts } from "../send/agent-chat-send-draft";

const NO_PROMPTS: ReusablePrompt[] = [];

/** When each first message was sent. A message keeps its text object while its files load. */
const sentTimes = new WeakMap<AgentChatComposerDraft["segments"], string>();

/** One time for the draft view and for the session that takes its place. */
const sentTimeOf = ({ segments }: AgentChatComposerDraft): string => {
  const known = sentTimes.get(segments);
  if (known) return known;
  const sentAt = now();
  sentTimes.set(segments, sentAt);
  return sentAt;
};

/** The transcript message of a first message that the runtime did not report yet. */
export const usePendingFirstMessage = (composer: AgentChatComposerDraft): AgentChatMessage => {
  const reusablePrompts =
    useQuery({
      ...settingsSnapshotQueryOptions(),
      select: (settings) => settings.reusablePrompts,
    }).data ?? NO_PROMPTS;
  return useMemo(
    () =>
      buildPendingUserMessage({
        submissionId: "first-message",
        parts: draftToShownParts({ draft: composer, reusablePrompts }),
        model: null,
        isSteer: false,
        timestamp: sentTimeOf(composer),
      }),
    [composer, reusablePrompts],
  );
};
