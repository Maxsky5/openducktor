import {
  type AgentToolPart,
  type JsonValue,
  type RuntimeKind,
  isJsonObject,
  jsonValuesEqual,
  type SubagentStartReply,
  SUBAGENT_RUNNING_NEXT,
  SUBAGENT_TIMEOUT_NEXT,
  subagentToolRun,
  fitsModelToolResponse,
  odtStructuredToolResult,
  SUBAGENT_RESULTS_HEADER,
  SUBAGENT_QUESTION_HEADER,
  type SubagentResult,
  type SubagentRunKey,
  type SubagentRun,
  historicalSubagentReplySchema,
  toOpencodeExposedOdtToolIds,
  formatMessageContextText,
  delegatedModelObjects,
  shortenModelMentions,
  SESSION_WAIT_REPLY_MAX_CHARS,
  SESSION_MESSAGE_MAX_LENGTH,
} from "@openducktor/contracts";
import { readSubagentStartReply } from "@openducktor/core";
import { Effect } from "effect";
import { z } from "zod";
import { HostValidationError } from "../../effect/host-errors";
import { parseJson } from "../../effect/json";
import type { SubagentRuns } from "./subagent-runs";

type Reply = { messageId: string; text: string };
export type Outcome = { completedAt?: string | undefined } & (
  | { status: "succeeded"; reply: Reply | null }
  | { status: "failed"; problem: NonNullable<SubagentRun["problem"]> }
  | { status: "cancelled" }
);

const preview = (text: string, limit: number) =>
  text.length > limit ? text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…" : text;

export function promptPreview(text: string) {
  const limit = 240;
  const prompt = shortenModelMentions(text);
  if (prompt.length <= limit) return prompt;
  // Leave complete objects for the model chip. Only abbreviate one that straddles the cut.
  for (const { start, end, model } of delegatedModelObjects(prompt)) {
    if (start >= limit - 1) break;
    if (end > limit - 1) return preview(`${prompt.slice(0, start)}@${model.modelId}…`, limit);
  }
  return preview(prompt, limit);
}

export const replyPreview = (text: string) => preview(shortenModelMentions(text), 500);

export const runKey = ({ subagentId, runId }: SubagentRunKey): SubagentRunKey => ({
  subagentId,
  runId,
});

export function resultNotice(
  run: SubagentRun,
  outcome: Outcome,
  budget = SESSION_WAIT_REPLY_MAX_CHARS,
): SubagentResult {
  const key = { ...runKey(run), title: run.title, ...(run.session && { session: run.session }) };
  if (outcome.status === "failed") return { ...key, outcome: "failed", problem: outcome.problem };
  if (outcome.status === "cancelled") return { ...key, outcome: "cancelled" };
  const reply = outcome.reply;
  if (!reply?.text) return { ...key, outcome: "succeeded", answer: null };
  if (reply.text.length <= budget) return { ...key, outcome: "succeeded", answer: reply.text };
  const textOffset = /[\uD800-\uDBFF]/.test(reply.text.charAt(budget - 1)) ? budget - 1 : budget;
  return {
    ...key,
    outcome: "succeeded",
    answer: reply.text.slice(0, textOffset),
    more: { messageId: reply.messageId, textOffset },
  };
}

const inspectRun = "Use odt_get_subagent with this subagentId and runId for details.";
const compactProblem = {
  reason: "The problem details exceed the 4096-byte response limit.",
  correction: inspectRun,
};
const compactDeliveryProblem = {
  reason: "The delivery details exceed the response limit.",
  correction: inspectRun,
};
const fits = (reply: SubagentStartReply) => fitsModelToolResponse(odtStructuredToolResult(reply));

// A wait returns the problem twice. Both timestamps have the same ISO format.
export function fitsLaunchFailure(view: SubagentRun) {
  const run: SubagentRun = {
    ...view,
    promptPreview: undefined,
    status: "failed",
    endedAt: view.startedAt,
    delivery: "sending",
    problem: compactProblem,
  };
  return fits({
    returned: "completed",
    run: subagentToolRun(run),
    result: resultNotice(run, { status: "failed", problem: compactProblem }),
  });
}

function withNext(input: SubagentStartReply): SubagentStartReply {
  if (input.returned === "started" || input.returned === "completed") return input;
  const { run } = input;
  if (
    input.returned === "uncertain" ||
    run.status === "unconfirmed" ||
    run.status === "delivery_unknown"
  )
    return { ...input, next: "Report the uncertain status to the user. Do not repeat the launch." };
  if (run.pendingInput.length) {
    const canAnswer = run.pendingInput.some((item) => item.parentCanAnswer);
    return {
      ...input,
      next: canAnswer
        ? run.questions.length
          ? "Use odt_answer_subagent_question if the instructions give the answer. Otherwise let the user decide."
          : inspectRun
        : "Let the user handle the pending request. Do not poll.",
    };
  }
  if (run.status === "succeeded" || run.status === "failed" || run.status === "cancelled")
    return input;
  return {
    ...input,
    next: input.returned === "timeout" ? SUBAGENT_TIMEOUT_NEXT : SUBAGENT_RUNNING_NEXT,
  };
}

/** Inline answers have their own text budget. Keep the full status available for inspection. */
export function launchReply(
  launch: SubagentStartReply,
): Effect.Effect<SubagentStartReply, HostValidationError> {
  const input = withNext(launch);
  if (input.returned === "started") return Effect.succeed(input);
  const inlineAnswer = input.returned === "completed" && input.result.outcome === "succeeded";
  if (!inlineAnswer && fits(input)) return Effect.succeed(input);
  const reply = { ...input };
  reply.run = { ...reply.run, promptPreview: undefined, preview: undefined };
  if (inlineAnswer || fits(reply)) return Effect.succeed(reply);
  if (reply.returned !== "completed" && reply.run.questions.length) {
    reply.run.questions = [];
    reply.next = inspectRun;
    if (fits(reply)) return Effect.succeed(reply);
  }
  const { deliveryProblem, problem } = reply.run;
  if (deliveryProblem) {
    reply.run.deliveryProblem = compactDeliveryProblem;
    if (fits(reply)) return Effect.succeed(reply);
    reply.run.deliveryProblem = deliveryProblem;
  }
  if (problem) {
    reply.run.problem = compactProblem;
    if (reply.returned === "completed" && reply.result.outcome === "failed")
      reply.result = { ...reply.result, problem: compactProblem };
    if (fits(reply)) return Effect.succeed(reply);
    if (deliveryProblem) {
      reply.run.deliveryProblem = compactDeliveryProblem;
      if (fits(reply)) return Effect.succeed(reply);
    }
  }
  return Effect.fail(
    new HostValidationError({
      field: "subagent",
      message: `The subagent status is ${reply.run.status}. Its details exceed 4096 bytes. Call odt_get_subagent with ${JSON.stringify(runKey(reply.run))}. Do not repeat the launch.`,
    }),
  );
}

export const questionNotice = (run: SubagentRun, requestId: string) =>
  formatMessageContextText({
    sender: { kind: "tools" },
    body: [
      {
        kind: "text",
        text: `${SUBAGENT_QUESTION_HEADER}\n${JSON.stringify({ ...runKey(run), title: run.title, session: run.session, requestId })}`,
      },
    ],
  });

export function resultBatch<T extends { view: SubagentRun; outcome: Outcome }>(
  pending: readonly T[],
) {
  const header = formatMessageContextText({
    sender: { kind: "tools" },
    body: [{ kind: "text", text: SUBAGENT_RESULTS_HEADER }],
  });
  const lines = [header];
  let length = header.length;
  let budget = SESSION_WAIT_REPLY_MAX_CHARS;
  for (const { view, outcome } of pending) {
    const notice = resultNotice(view, outcome, budget);
    let line = JSON.stringify(notice);
    if (
      notice.outcome === "failed" &&
      header.length + 1 + line.length > SESSION_MESSAGE_MAX_LENGTH
    ) {
      line = JSON.stringify({
        ...notice,
        problem: {
          reason: "The failure details exceed the message limit.",
          correction: inspectRun,
        },
      });
    }
    length += 1 + line.length;
    // Keep an oversized first reference so the caller can report its individual failure.
    if (lines.length > 1 && length > SESSION_MESSAGE_MAX_LENGTH) break;
    lines.push(line);
    if (notice.outcome === "succeeded") budget -= notice.answer?.length ?? 0;
  }
  return { results: pending.slice(0, lines.length - 1), text: lines.join("\n") };
}

/** Only an actual completed tool result can prove that the waiting parent received the outcome. */
export function* inlineReceipts(
  runtimeKind: RuntimeKind,
  part: AgentToolPart,
  lookup: SubagentRuns["lookup"],
) {
  if (runtimeKind === "opencode" && part.tool === "execute")
    return yield* openCodeWaitReceipts(part, lookup);
  const reply = readSubagentStartReply(part);
  const run = reply?.returned === "completed" && lookup(reply.run);
  if (run) yield run;
}

const completedWait = z.object({
  tool: z.enum(toOpencodeExposedOdtToolIds("odt_start_subagent")),
  status: z.literal("completed"),
  input: z.object({ mode: z.literal("wait"), clientRequestId: z.string().trim() }),
});

function* openCodeWaitReceipts(part: AgentToolPart, lookup: SubagentRuns["lookup"]) {
  const calls = part.metadata?.toolCalls;
  if (part.status !== "completed" || !part.output || !Array.isArray(calls)) return;
  const requests = new Set<string>();
  for (const call of calls) {
    const parsed = completedWait.safeParse(call);
    if (parsed.success) requests.add(parsed.data.input.clientRequestId);
  }
  if (!requests.size) return;
  // OpenCode records calls even if the script discards their results. Only a
  // complete reply in the returned JSON can confirm receipt of that outcome.
  const pending: JsonValue[] = [];
  try {
    pending.push(parseJson(part.output));
  } catch {
    return;
  }
  while (pending.length) {
    const value = pending.pop();
    if (!isJsonObject(value) && !Array.isArray(value)) continue;
    if (!("returned" in value) || value.returned !== "completed") {
      for (const item of Object.values(value)) pending.push(item);
      continue;
    }
    const reply = historicalSubagentReplySchema.safeParse(value);
    if (!reply.success || reply.data.returned !== "completed") continue;
    const run = lookup(reply.data.run);
    if (!run?.outcome || !requests.has(run.session.clientRequestId)) continue;
    if (jsonValuesEqual(reply.data.result, resultNotice(run.view, run.outcome))) yield run;
  }
}
