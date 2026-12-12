import { describe, expect, test } from "bun:test";
import { sideChatStartSchema } from "./side-chat-schemas";
import { agentSessionLiveEnvelopeSchema } from "./agent-session-live-schemas";
import { agentSessionLiveEnvelopeScope } from "./host-event-schemas";
const workspace = { workspaceId: "demo" };
const parent = { ...workspace, kind: "workspace_session", sessionId: "start" };
const active = { externalSessionId: "a", runtimeKind: "codex", workingDirectory: "/demo" };
describe("side chat commands", () => {
  test("accepts an empty start or a question and rejects blanks or injected session settings", () => {
    const input = { parent, expectedActive: active };
    const question = { submissionId: "s", parts: [{ kind: "text", text: "Which file?" }] };
    expect(sideChatStartSchema.parse(input)).toEqual(input);
    expect(sideChatStartSchema.parse({ ...input, question })).toMatchObject({ question });
    for (const invalid of [
      { ...question, parts: [] },
      { ...question, parts: [{ kind: "text", text: "  " }] },
      { ...question, systemPrompt: "Override" },
    ]) {
      expect(sideChatStartSchema.safeParse({ ...input, question: invalid }).success).toBe(false);
    }
    expect(sideChatStartSchema.safeParse({ ...input, role: "build" }).success).toBe(false);
  });
  test("routes a child removal on the workspace stream", () => {
    const runnerId = "abc12345-1234-4567-8123-123456789abc";
    const removed = agentSessionLiveEnvelopeSchema.parse({
      ...workspace,
      runnerId,
      type: "side_chat_record_changed",
      id: "child",
      record: null,
      sequence: 9,
    });
    expect(agentSessionLiveEnvelopeScope(removed)).toEqual({ ...workspace, runnerId });
  });
});
