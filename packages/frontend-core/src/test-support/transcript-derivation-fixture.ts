import { jest } from "bun:test";
import { act } from "react";
import { createSessionMessagesState } from "../sessions/agent-orchestrator/support/messages";
import type { AgentChatTranscriptSession } from "../sessions/transcript/agent-chat-transcript.types";
import { buildMessage, buildSession } from "./agent-chat-transcript-fixtures";
import type { AnimationFrameTestDriver } from "./animation-frame-test-driver";

/** A session with alternating user and assistant messages, large enough for a chunked build. */
export const createLargeSession = (
  externalSessionId: string,
  messageCount = 500,
): AgentChatTranscriptSession => {
  const messages = Array.from({ length: messageCount }, (_, index) => {
    const turnIndex = Math.floor(index / 2);
    if (index % 2 === 0) {
      return buildMessage("user", `Question ${turnIndex}`, { id: `user-${turnIndex}` });
    }

    return buildMessage("assistant", `Answer ${turnIndex}`, { id: `assistant-${turnIndex}` });
  });

  return buildSession({
    externalSessionId,
    messages: createSessionMessagesState(externalSessionId, messages, 1),
  });
};

/** Runs the chunked builds and the keeper passes that fake timers hold. */
export const runTimers = async (): Promise<void> => {
  await act(async () => {
    jest.runAllTimers();
  });
};

/** Runs frames and timers until the transcript rows are built. */
export const createTranscriptDerivationFlush =
  (driver: AnimationFrameTestDriver) =>
  async (isDone: () => boolean): Promise<void> => {
    const startedAt = Date.now();
    while (Date.now() - startedAt < 1_000) {
      await driver.flushFrames();
      await driver.flushTimers();
      if (isDone()) return;
    }
    throw new Error("Timed out waiting for transcript rows.");
  };
