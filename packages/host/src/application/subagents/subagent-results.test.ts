import { test, expect } from "bun:test";
import {
  SESSION_MESSAGE_MAX_LENGTH,
  SESSION_WAIT_REPLY_MAX_CHARS,
  formatModelMention,
  type SubagentRun,
  subagentToolRun,
} from "@openducktor/contracts";
import { Effect } from "effect";
import {
  launchReply,
  promptPreview,
  replyPreview,
  resultBatch,
  resultNotice,
} from "./subagent-results";

const view: SubagentRun = {
  title: "Review",
  session: "session:review",
  subagentId: "a",
  runId: "first",
  status: "succeeded",
  model: { runtimeKind: "claude", runtimeProfileId: "team", providerId: "claude", modelId: "opus" },
  startedAt: "2026-03-01T00:00:00Z",
  waitingFor: [],
  pendingInput: [],
};

test("shortens model references before a preview can cut the JSON, leaving the delivered text intact", () => {
  const mention = formatModelMention(view.model);
  const text = `Compare ${Array(6).fill(mention).join(" and ")}.`;
  expect(promptPreview(text)).toContain("opus · Claude · team");
  expect(promptPreview(text)).not.toContain("model:{");
  expect(replyPreview(text)).not.toContain("model:{");
  expect(
    resultNotice(view, { status: "succeeded", reply: { messageId: "full", text } }),
  ).toMatchObject({
    answer: text,
  });
});

test("keeps a model readable when its object crosses the prompt preview boundary", () => {
  const prefix = "A".repeat(196) + " Delegate to ";
  const model = JSON.stringify({
    runtimeKind: "antigravity",
    runtimeProfileId: "antigravity",
    providerId: "antigravity",
    modelId: "gemini-4-hydrogen",
  });
  const preview = promptPreview(`${prefix}${model}. Reply with five words.`);
  expect(preview).toBe(`${prefix}@gemini-4-hydrogen…`);
  expect(preview.length).toBeLessThanOrEqual(240);
  expect(promptPreview(`Ask ${model} for help`)).toBe(`Ask ${model} for help`);
});

test("a shared text limit preserves each continuation offset, Unicode boundaries and empty replies", () => {
  const text = "X".repeat(SESSION_WAIT_REPLY_MAX_CHARS - 1) + "🐥";
  const first = { status: "succeeded", reply: { messageId: "full", text } } as const;
  expect(resultNotice(view, first)).toMatchObject({
    answer: text.slice(0, -2),
    more: { messageId: "full", textOffset: text.length - 2 },
  });
  const batch = resultBatch([
    { view, outcome: first },
    {
      view: { ...view, runId: "second" },
      outcome: { status: "succeeded", reply: { text: "Two", messageId: "two" } },
    },
    { view: { ...view, runId: "third" }, outcome: { status: "succeeded", reply: null } },
  ]);
  expect(batch.text).toContain('"answer":"T","more":{"messageId":"two","textOffset":1}');
  expect(batch.text).toContain('"answer":null');
  expect(batch.text).not.toContain("🐥");
});

test("a long failure leaves a short delivery problem intact", async () => {
  const deliveryProblem = { reason: "Parent offline", correction: "Reconnect." };
  const problem = { reason: "Rejected. ".repeat(600), correction: "Choose another model." };
  const reply = await Effect.runPromise(
    launchReply({
      returned: "replayed",
      run: { ...subagentToolRun(view), status: "failed", deliveryProblem, problem, questions: [] },
    }),
  );
  if (reply.returned !== "replayed") throw new Error("Missing replay");
  expect(reply.run.deliveryProblem).toEqual(deliveryProblem);
  expect(reply.run.problem?.correction).toContain("odt_get_subagent");
});

test("split oversized reference batches in order without losing any run", () => {
  const entries = Array.from({ length: 3 }, (_, index) => ({
    view: { ...view, runId: String(index), title: "T".repeat(40_000) },
    outcome: { status: "cancelled" as const },
  }));
  const first = resultBatch(entries);
  expect(first.text.length).toBeLessThanOrEqual(SESSION_MESSAGE_MAX_LENGTH);
  expect(first.results).toEqual(entries.slice(0, 2));
  expect(resultBatch(entries.slice(first.results.length)).results).toEqual([entries[2]!]);
});
