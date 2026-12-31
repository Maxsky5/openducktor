import { expect, test } from "bun:test";
import type { JsonValue } from "@openducktor/contracts";
import {
  readSubagentInlineResult,
  readSubagentStartInput,
  readSubagentStartReply,
} from "./odt-tool-history";

const target = {
  runtimeKind: "claude",
  runtimeProfileId: "team",
  providerId: "claude",
  modelId: "opus",
};
const identity = { subagentId: "worker", runId: "first", title: "Review" };
const launch = { title: identity.title, clientRequestId: "once", prompt: "Review this file." };
const read = (reply: JsonValue) =>
  readSubagentStartReply({
    tool: "odt_start_subagent",
    status: "completed",
    output: JSON.stringify(reply),
  });

test("reads effort from saved launches and rejects mixed model fields", () => {
  for (const [model, effort] of [
    [target, null],
    [{ ...target, variant: "high" }, "high"],
    [{ ...target, effort: "low" }, "low"],
  ] as const)
    expect(readSubagentStartInput({ ...launch, model })?.model).toEqual({ ...target, effort });
  expect(
    readSubagentStartInput({ ...launch, model: { ...target, variant: "high", effort: "low" } }),
  ).toBeUndefined();
  expect(readSubagentStartInput({ ...launch, model: target, timeoutMs: 100 })).toBeUndefined();
});

test("reads old receipts and validates the result against the recorded run", () => {
  const { subagentId, runId } = identity;
  const started = { returned: "started", status: "starting", subagentId, runId };
  expect(read(started)).toEqual(started);
  expect(readSubagentInlineResult(started)).toBeUndefined();
  const run = {
    ...identity,
    model: { ...target, variant: "high" },
    status: "cancelled",
    startedAt: "2026-03-01T00:00:00Z",
    waitingFor: [],
    pendingInput: [],
  };
  const result = { ...identity, outcome: "cancelled" };
  const reply = { returned: "completed", run, result };
  expect(read(reply)?.returned).toBe("completed");
  expect(readSubagentInlineResult(reply)?.run.model).toEqual({ ...target, effort: "high" });
  expect(
    readSubagentInlineResult({ ...reply, result: { ...result, runId: "other" } }),
  ).toBeUndefined();
  expect(read({ returned: "replayed", run: { ...run, questions: [] } })?.returned).toBe("replayed");
});
