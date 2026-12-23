import { expect, test } from "bun:test";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { resolveAgentChatRuntimePresentation } from "@openducktor/frontend-core/sessions/send/agent-chat-runtime-presentation";
import {
  isToolRunRow,
  readToolRunCallLine,
  readToolRunClassifier,
} from "@openducktor/frontend-core/sessions/transcript/tool-runs";
import { buildMessage } from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";
import { readLineTextState } from "./tool-run-line-text";

const { presentToolCall } = resolveAgentChatRuntimePresentation({
  runtimeDefinitions: [],
  runtimeKind: null,
});

const stateOf = (meta: Pick<ToolMeta, "tool" | "toolType" | "status" | "input">) => {
  const message = buildMessage("tool", "", {
    id: "call",
    meta: { kind: "tool", partId: "part", callId: "call", ...meta },
  });
  const row = { kind: "message" as const, key: "row", message };
  if (!isToolRunRow(row, readToolRunClassifier(presentToolCall))) {
    throw new Error("Expected a tool run row.");
  }
  return readLineTextState(readToolRunCallLine(row, presentToolCall, null));
};

test.each([
  ["a command", { tool: "bash", toolType: "bash", input: { command: "bun test" } }],
  ["a file read", { tool: "read", toolType: "read", input: { file_path: "/repo/a.ts" } }],
] as const)("keeps the text of %s still when it runs and ends", (_label, call) => {
  for (const status of ["pending", "running", "completed", "error"] as const) {
    expect(stateOf({ ...call, status })).toBe("ready");
  }
});

test.each([
  ["a command", { tool: "bash", toolType: "bash" }],
  ["a file read", { tool: "read", toolType: "read" }],
] as const)("fades the text of %s in when the agent finished writing it", (_label, call) => {
  expect(stateOf({ ...call, status: "pending", input: {} })).toBe("waiting");
});
