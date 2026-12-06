import { describe, expect, test } from "bun:test";
import {
  appendWorkflowEditorContext,
  type WorkflowEditorChatContext,
} from "@openducktor/contracts";
import { toUserChatMessage } from "./user-message-event";

const CONTEXT: WorkflowEditorChatContext = {
  workflowId: "bug-fix",
  name: "Bug fix",
  source: "custom",
  hasDraft: true,
  version: null,
};

describe("toUserChatMessage", () => {
  test("shows a message of the workflow editor chat without the open workflow", () => {
    const message = toUserChatMessage({
      type: "user_message",
      externalSessionId: "session-1",
      timestamp: "2026-12-02T09:00:00.000Z",
      messageId: "message-1",
      message: appendWorkflowEditorContext("Add QA", CONTEXT),
      parts: [{ kind: "text", text: appendWorkflowEditorContext("Add QA", CONTEXT) }],
      state: "read",
    });

    expect(message.content).toBe("Add QA");
    expect(message.meta).toEqual({
      kind: "user",
      state: "read",
      parts: [{ kind: "text", text: "Add QA" }],
    });
  });
});
