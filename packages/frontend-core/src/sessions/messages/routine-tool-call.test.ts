import { expect, test } from "bun:test";
import { resolveAgentChatRuntimePresentation } from "../send/agent-chat-runtime-presentation";
import { createRoutineToolViewFixture } from "../../test-support/routine-fixture";
import type { ToolMeta } from "./agent-chat-message-card-model.types";
import {
  isInvalidRoutineToolResult,
  readRoutineToolResult,
  savedRoutineCard,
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

test("the card shows the schedule as the agent or the user wrote it", () => {
  const meta = call("odt_create_routine", { output: JSON.stringify({ routine }) });
  const result = readRoutineToolResult(meta)!;
  expect(savedRoutineCard(result)).toMatchObject({
    scheduleText: "Every day at 08:00",
    scheduleKind: "words",
    problem: "Needs a runner",
    model: "haiku · high",
    place: "New worktree · origin/main",
  });
  const kindOf = (schedule: string, scheduleText: string) =>
    savedRoutineCard({ ...result, schedule, scheduleText }).scheduleKind;
  expect(kindOf("*/15 9-17 * * 1-5 Europe/Paris", "*/15 9-17 * * 1-5")).toBe("cron");
  expect(kindOf("2027-02-01T22:00 Europe/Paris", "Once on Feb 1, 2027 at 22:00")).toBe("once");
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
