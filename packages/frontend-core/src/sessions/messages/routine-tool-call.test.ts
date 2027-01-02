import { expect, test } from "bun:test";
import { resolveAgentChatRuntimePresentation } from "../send/agent-chat-runtime-presentation";
import { createRoutineToolViewFixture } from "../../test-support/routine-fixture";
import type { ToolMeta } from "./agent-chat-message-card-model.types";
import {
  isInvalidRoutineToolResult,
  readRoutineToolResult,
  transcriptRoutineFacts,
} from "./routine-tool-call";
import { buildToolSummary } from "./tool-summary";

// A later host adds a field.
const routine = { ...createRoutineToolViewFixture({ runner: null }), added: true };

const call = (tool: string, meta: Partial<ToolMeta>): ToolMeta => ({
  kind: "tool",
  partId: "part",
  callId: "call",
  tool,
  toolType: "generic",
  status: "completed",
  ...meta,
});

test("a saved Routine shows a card in the time zone of its schedule", () => {
  const meta = call("odt_create_routine", { output: JSON.stringify({ routine }) });
  const result = readRoutineToolResult(meta);
  expect(transcriptRoutineFacts(result!)).toEqual([
    { label: "Schedule", value: "Every day at 08:00" },
    { label: "Next run", value: "Tue, Jan 5 at 08:00 · Europe/Paris" },
    { label: "Model", value: "Claude · haiku · high" },
    { label: "Runner", value: "No runner" },
    { label: "Work location", value: "New worktree" },
    { label: "Target branch", value: "origin/main" },
  ]);
  expect(buildToolSummary(meta, "")).toBe("Morning review");
});

test("only a completed call without a readable Routine is invalid", () => {
  const meta = call("odt_update_routine", {
    status: "error",
    error: "The user rejected this change, so nothing changed.",
  });
  expect(isInvalidRoutineToolResult(meta, null)).toBe(false);
  const unreadable = call("odt_update_routine", { output: "{}" });
  expect(isInvalidRoutineToolResult(unreadable, readRoutineToolResult(unreadable))).toBe(true);
});

test("only the calls that return a Routine use the card", () => {
  const { presentToolCall } = resolveAgentChatRuntimePresentation({
    runtimeDefinitions: [],
    runtimeKind: null,
  });
  expect(
    ["odt_create_routine", "odt_update_routine", "odt_list_routines", "odt_delete_routine"].map(
      (tool) => presentToolCall(tool).kind,
    ),
  ).toEqual(["routine", "routine", "regular", "regular"]);
  expect(
    buildToolSummary(
      call("odt_list_routines", { output: JSON.stringify({ routines: [routine, routine] }) }),
      "",
    ),
  ).toBe("2 Routines");
});
