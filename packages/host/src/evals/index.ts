import { Effect } from "effect";
import type { McpRequestObserver } from "@openducktor/mcp-server";
import type { DelegationSimulation } from "./bridge";
import { type NativeOptions, readEvaluationProfile } from "./profiles";
import type { TurnOutcome } from "./turn";
import { runWorkspaceTurn } from "./workspace";

export type { DelegationSimulation } from "./bridge";
export type EvaluationRuntime = {
  model: string;
  run(input: {
    prompt: string;
    tools: DelegationSimulation;
    observe: McpRequestObserver;
  }): Promise<TurnOutcome>;
};

/** The runner profile, environment and secret resolver stay inside the host. */
export async function resolveEvaluationRuntime(options: NativeOptions, cwd: string) {
  const target = await Effect.runPromise(readEvaluationProfile(options, cwd));
  if ("list" in target) return { list: target.list };
  const { profile, model, effort } = target;
  return {
    model: [profile.id, model.providerId, model.modelId].join("/") + (effort ? "#" + effort : ""),
    run: (input) => runWorkspaceTurn({ ...input, cwd, target }),
  } satisfies EvaluationRuntime;
}
