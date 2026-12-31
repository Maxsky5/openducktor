import { expect, test } from "bun:test";
import { createEmptyComposerDraft } from "../../drafts/agent-chat-composer-draft";
import { createChatStarts } from "./chat-starts";

const firstMessage = createEmptyComposerDraft();
const sent = { runtimeKind: "codex" as const, providerId: "openai", modelId: "gpt-5" };

test("a chat shows its first message and model from the send until the start ends", () => {
  const starts = createChatStarts();
  const end = starts.begin("chat", { firstMessage, model: sent });
  expect(starts.get("chat")?.firstMessage).toBe(firstMessage);
  expect(starts.shownModel("chat")).toEqual(sent);
  expect(starts.get("other chat")).toBeNull();

  starts.chooseModel("chat", { ...sent, speed: "fast" });
  end();
  expect(starts.get("chat")).toBeNull();
  expect(starts.shownModel("chat")).toBeNull();
});

test("a choice without a running start goes to the session and leaves nothing behind", () => {
  const starts = createChatStarts();
  // The user retried a failed start from its card, so no send runs.
  starts.chooseModel("chat", sent);
  expect(starts.takeModel("chat")).toEqual(sent);
  expect(starts.shownModel("chat")).toBeNull();
});

test("the next model must use the runtime profile of the start", () => {
  const starts = createChatStarts();
  starts.begin("chat", { firstMessage, model: sent });
  expect(starts.chooseModel("chat", { ...sent, runtimeProfileId: "work" })).toBe(false);
  expect(starts.chooseModel("chat", { ...sent, runtimeKind: "claude" })).toBe(false);
  expect(starts.shownModel("chat")).toEqual(sent);
  expect(starts.chooseModel("chat", { ...sent, modelId: "gpt-6", speed: "fast" })).toBe(true);
});

test("a session takes the chosen model one time, and only when it does not have it", () => {
  const fast = { ...sent, speed: "fast" };
  const starts = createChatStarts();
  starts.begin("chat", { firstMessage, model: sent });
  expect(starts.takeModel("chat")).toBeNull();

  starts.chooseModel("chat", fast);
  expect(starts.takeModel("chat")).toEqual(fast);
  expect(starts.shownModel("chat")).toEqual(fast);
  expect(starts.takeModel("chat")).toBeNull();
  // The session has the fast model now, so the first model is a new choice.
  starts.chooseModel("chat", sent);
  expect(starts.takeModel("chat")).toEqual(sent);
});
