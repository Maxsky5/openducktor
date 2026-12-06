import { describe, expect, test } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import type { SentChatCitation } from "@openducktor/frontend-core/citations/chat-citation-block";
import type { AgentChatTranscriptNavigation } from "@/components/features/agents/agent-chat/use-agent-chat-transcript-navigation";
import {
  ChatCitationNavigatorContext,
  ChatCitationNavigatorSlotContext,
  useChatCitationNavigatorSlot,
  useTranscriptCitations,
} from "./chat-citation-navigator";
import { SentFeedbackRow } from "@/features/feedback/sent-feedback-row";

const CITATION: SentChatCitation = {
  source: { kind: "reply", messageId: "msg-gone", textIndex: 0 },
  selector: { quote: "A removed reply.", occurrence: 0 },
  markdown: "A removed reply.",
  comment: "Still readable?",
};

const NAVIGATION: AgentChatTranscriptNavigation = {
  jumpToRow: () => {},
  jumpToMessage: () => false,
  readViewportRows: () => null,
  subscribeViewportRows: () => () => {},
  scrollByWheel: () => {},
};

const CONTAINER = { current: null };

function Transcript(): null {
  useTranscriptCitations(
    { messages: [], navigation: NAVIGATION, containerRef: CONTAINER, openArtifact: null },
    "session-1",
  );
  return null;
}

/** A chat surface: the transcript shows its navigator to the queue in the composer. */
function Surface({ transcript, children }: { transcript: boolean; children: ReactNode }) {
  const { slot, navigator } = useChatCitationNavigatorSlot();
  return (
    <>
      <ChatCitationNavigatorSlotContext value={slot}>
        {transcript ? <Transcript /> : null}
      </ChatCitationNavigatorSlotContext>
      <ChatCitationNavigatorContext value={navigator}>{children}</ChatCitationNavigatorContext>
    </>
  );
}

const queue = (transcript: boolean): ReactElement => (
  <Surface transcript={transcript}>
    <SentFeedbackRow citations={[CITATION]} />
  </Surface>
);

describe("citations outside the transcript", () => {
  test("open through the navigator of the visible transcript", async () => {
    const view = render(queue(true));
    fireEvent.click(screen.getByRole("button", { name: /Comment on Agent message/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Show in source" }));
    expect(screen.getByRole("status").textContent).toContain("The original passage is unavailable");

    view.rerender(queue(false));
    expect(screen.queryByRole("button", { name: "Show in source" })).toBeNull();
    expect(screen.getByTestId("comment-card").textContent).toContain("Still readable?");
  });
});
