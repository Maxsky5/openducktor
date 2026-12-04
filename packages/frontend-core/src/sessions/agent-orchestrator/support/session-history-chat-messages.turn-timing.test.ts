import { expect, test } from "bun:test";
import type { AgentSessionHistoryMessage } from "@openducktor/core";
import { historyToChatMessages } from "./session-history-chat-messages";

type AssistantHistory = Extract<AgentSessionHistoryMessage, { role: "assistant" }>;

const reply = (messageId: string, seconds: number, final = false): AssistantHistory => ({
  messageId,
  role: "assistant",
  timestamp: new Date(seconds * 1_000).toISOString(),
  text: messageId,
  parts: final
    ? [{ kind: "step", messageId, partId: "finish", phase: "finish", reason: "stop" }]
    : [],
});

const subagent = (messageId: string, seconds: number, approximate: boolean): AssistantHistory => {
  const snapshot: AssistantHistory = {
    ...reply(messageId, seconds),
    text: "",
    parts: [
      {
        kind: "subagent",
        messageId,
        partId: "child",
        correlationKey: "call:child",
        status: approximate ? "running" : "completed",
      },
    ],
  };
  if (approximate) snapshot.timestampIsApproximate = true;
  return snapshot;
};

test.each([
  {
    name: "uses activity after the previous completion",
    history: [reply("previous", 3, true), reply("at-boundary", 3), reply("activity", 5)],
  },
  {
    name: "uses later activity that appears before the previous completion in history",
    history: [reply("activity", 5), reply("previous", 3, true)],
  },
  {
    name: "uses a subagent row whose timestamp changes after the previous completion",
    history: [
      subagent("approximate", 1, true),
      reply("previous", 3, true),
      subagent("exact", 5, false),
    ],
  },
])("$name", ({ history }) => {
  const messages = historyToChatMessages([...history, reply("final", 8, true)], { role: null });
  expect(messages.at(-1)?.meta).toMatchObject({ kind: "assistant", durationMs: 3_000 });
});
