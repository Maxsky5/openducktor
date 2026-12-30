import { expect, test } from "bun:test";
import { formatModelMention, formatPromptModelMention, modelMentions } from "./model-mention";
import {
  historicalSubagentStartSchema,
  historicalSubagentReplySchema,
  ODT_SUBAGENT_TOOL_SCHEMAS,
  subagentStartReplySchema,
} from "./odt-subagent-tool-schemas";

const target = {
  runtimeKind: "claude",
  runtimeProfileId: "claude",
  providerId: "team",
  modelId: 'a/"b } 🦆',
} as const;
const input = {
  title: "Inspect",
  prompt: "  /check $skill @file\n",
  model: { ...target, effort: "high" },
  clientRequestId: "1",
};
const start = ODT_SUBAGENT_TOOL_SCHEMAS.odt_start_subagent;
test("accepts literal prompts and bounded waits", () => {
  expect(start.parse(input)).toEqual(input);
  expect(start.parse({ ...input, model: { ...target, effort: null } }).model.effort).toBeNull();
  for (const timeoutMs of [1, 30000, undefined])
    expect(start.parse({ ...input, mode: "wait", timeoutMs }).mode).toBe("wait");
});
test("rejects ambiguous targets, caller claims, blank prompts and invalid waits", () => {
  for (const extra of [
    { clientRequestId: " " },
    { prompt: "  " },
    { title: "" },
    { caller: {} },
    { role: "build" },
    { model: target },
    { model: { ...target, variant: "high" } },
    { model: { ...target, effort: " " } },
    { model: { ...input.model, efforts: ["high"] } },
    { model: { ...input.model, profileId: "native" } },
    { model: { modelId: "a" } },
    { model: { ...target, providerId: " " } },
    { timeoutMs: 1 },
    { mode: "async", timeoutMs: 20 },
    ...[0, -1, 30001, 2.4].map((timeoutMs) => ({ mode: "wait", timeoutMs })),
  ])
    expect(start.safeParse({ ...input, ...extra }).success).toBe(false);
});
test("an inline outcome must belong to the same run and agree with its status", () => {
  const identity = { subagentId: "worker", runId: "first", title: "Review" };
  const result = { ...identity, outcome: "cancelled" };
  const reply = {
    returned: "completed",
    run: {
      ...identity,
      model: { ...target, effort: "high" },
      status: "cancelled",
      startedAt: "2026-03-01T00:00:00Z",
      waitingFor: [],
      pendingInput: [],
    },
    result,
  };
  expect(subagentStartReplySchema.safeParse(reply).success).toBe(true);
  const old = { ...reply, run: { ...reply.run, model: { ...target, variant: "high" } } };
  expect(historicalSubagentReplySchema.parse(old)).toEqual(reply);
  expect(subagentStartReplySchema.safeParse(old).success).toBe(false);
  for (const change of [
    { runId: "second" },
    { subagentId: "other" },
    { outcome: "succeeded", answer: null },
  ])
    expect(
      subagentStartReplySchema.safeParse({ ...reply, result: { ...result, ...change } }).success,
    ).toBe(false);
});

test("matches only formatted model mentions and preserves adjacent text, escapes and order", () => {
  const first = formatModelMention(target);
  const second = formatModelMention({ ...target, runtimeProfileId: "personal" });
  const text = "🦆 @opus model:{bad} " + first + " " + second + "!";
  const matches = modelMentions(text);
  expect(matches.map(({ start, end }) => text.slice(start, end))).toEqual([first, second]);
  expect(matches.map(({ target }) => target.runtimeProfileId)).toEqual(["claude", "personal"]);
});

test("mentions preserve exact effort lists and keep draft identities stable", () => {
  const rich = { ...target, efforts: ['a"]}', "high"] };
  const plain = { ...target, efforts: [] };
  const text = [rich, plain].map(formatPromptModelMention).join(" ");
  expect(modelMentions(text).map((m) => m.target)).toEqual([rich, plain]);
  expect(formatModelMention(rich)).toBe(formatModelMention(target));
});

test("only history accepts old launches with optional variants and receipts without next", () => {
  for (const variant of [undefined, "high"]) {
    const old = { ...input, model: { ...target, variant } };
    expect(start.safeParse(old).success).toBe(false);
    expect(historicalSubagentStartSchema.parse(old).model.effort).toBe(variant ?? null);
  }
  expect(
    historicalSubagentReplySchema.parse({
      returned: "started",
      status: "starting",
      runId: "x",
      subagentId: "y",
    }),
  ).toHaveProperty("runId", "x");
});
