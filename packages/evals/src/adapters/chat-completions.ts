import { z } from "zod";
import { type Scenario } from "../subagents/scenarios";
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
