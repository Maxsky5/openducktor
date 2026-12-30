import { parseArgs } from "node:util";
import { z } from "zod";
import { scenarios, type Scenario } from "./scenarios";
import { createEvalSession } from "./session";

const completionSchema = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.enum(["tool_calls", "stop"]),
        message: z.object({
          role: z.literal("assistant"),
          content: z.string().nullable(),
          tool_calls: z
            .array(
              z.object({
                id: z.string(),
                type: z.literal("function"),
                function: z.object({ name: z.string(), arguments: z.string() }),
              }),
            )
            .optional(),
        }),
      }),
    )
    .min(1),
  usage: z.object({ total_tokens: z.number() }).optional(),
});

type Options = { model: string; endpoint: string; key?: string | undefined };

export async function evaluate(scenario: Scenario, options: Options) {
  const session = await createEvalSession(scenario);
  const messages: unknown[] = [...session.request.messages];
  let tokens: number | null = 0;
  try {
    for (let step = 0; step < 6; step++) {
      const response = await fetch(options.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(options.key && { Authorization: "Bearer " + options.key }),
        },
        body: JSON.stringify({ model: options.model, messages, tools: session.request.tools }),
        signal: AbortSignal.timeout(90000),
      });
      if (!response.ok)
        throw new Error(
          `Evaluation endpoint returned HTTP ${response.status}. Check the URL, model and credentials.`,
        );
      const result = completionSchema.parse(await response.json());
      tokens = tokens !== null && result.usage ? tokens + result.usage.total_tokens : null;
      const { message } = result.choices[0]!;
      if (!message.tool_calls?.length) return { ...session.grade(message.content ?? ""), tokens };
      messages.push(message);
      for (const call of message.tool_calls) {
        const content = await session.call(call.function.name, call.function.arguments, step);
        messages.push({ role: "tool", tool_call_id: call.id, content });
      }
    }
    const result = session.grade("");
    return { ...result, passed: false, errors: [...result.errors, "Step limit exceeded."], tokens };
  } finally {
    await session.close();
  }
}

const baselineSchema = z.object({
  model: z.string(),
  results: z.array(z.object({ id: z.string(), passed: z.boolean() })),
});
async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      "dry-run": { type: "boolean" },
      model: { type: "string" },
      case: { type: "string" },
      samples: { type: "string", default: "1" },
      baseline: { type: "string" },
    },
  });
  const selected = scenarios.filter((s) => !values.case || s.id === values.case);
  if (!selected.length) throw new Error("Unknown case. Select SUB-01 through SUB-12.");
  const samples = z.coerce.number().int().positive().parse(values.samples);
  if (values["dry-run"]) {
    for (const scenario of selected) {
      const session = await createEvalSession(scenario);
      try {
        console.log(JSON.stringify({ id: scenario.id, ...session.request }));
      } finally {
        await session.close();
      }
    }
    return;
  }
  const endpoint = process.env.ODT_EVAL_URL;
  const model = values.model;
  if (!endpoint || !model)
    throw new Error(
      "Set ODT_EVAL_URL to a Chat Completions endpoint and pass --model, or use --dry-run.",
    );
  const baseline = values.baseline
    ? baselineSchema.parse(await Bun.file(values.baseline).json())
    : null;
  if (baseline && baseline.model !== model) throw new Error("Use the same model as the baseline.");
  const results: Awaited<ReturnType<typeof evaluate>>[] = [];
  for (const scenario of selected) {
    for (let i = 0; i < samples; i++) {
      const result = await evaluate(scenario, {
        model,
        endpoint,
        key: process.env.ODT_EVAL_API_KEY,
      });
      results.push(result);
    }
  }
  const regressions = selected
    .filter((s) => {
      const before = baseline?.results.filter((r) => r.id === s.id);
      return (
        before?.length &&
        before.every((r) => r.passed) &&
        results.some((r) => r.id === s.id && !r.passed)
      );
    })
    .map((s) => s.id);
  const passed = results.filter((r) => r.passed).length;
  const launches = results.filter((result) => result.firstTry !== null);
  const metrics = {
    firstTryRate: launches.length
      ? launches.filter((result) => result.firstTry).length / launches.length
      : null,
    invalidCalls: results.reduce((sum, r) => sum + r.invalidCalls, 0),
    extraLookups: results.reduce((sum, r) => sum + r.extraLookups, 0),
    polls: results.reduce((sum, r) => sum + r.polls, 0),
    tokens: results.some((r) => r.tokens === null)
      ? null
      : results.reduce((sum, r) => sum + r.tokens!, 0),
  };
  console.log(
    JSON.stringify(
      { model, passed, total: results.length, metrics, regressions, results },
      null,
      2,
    ),
  );
  if (passed < results.length) process.exitCode = 1;
}
if (import.meta.main) await main();
