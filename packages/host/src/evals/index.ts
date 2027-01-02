import { Effect, Result } from "effect";
import type { McpRequestObserver } from "@openducktor/mcp-server";
import type { DelegationSimulation } from "./bridge";
import { type NativeOptions, readEvaluationProfile } from "./profiles";
import type { TurnOutcome } from "./turn";
import { runRoutineTurn, runWorkspaceTurn } from "./workspace";
import { dueTimesOf } from "../domain/routines/routine-schedule";
import type { RoutineSchedule } from "@openducktor/contracts";

export type { DelegationSimulation } from "./bridge";
export type { RoutineSeed } from "./workspace";

export type EvaluationRuntime = {
  model: string;
  run(input: {
    prompt: string;
    tools: DelegationSimulation;
    observe: McpRequestObserver;
  }): Promise<TurnOutcome>;
  /** The model of the turn, as a prompt can name it. */
  modelId: string;
  runRoutines(
    input: Omit<Parameters<typeof runRoutineTurn>[0], "cwd" | "target">,
  ): ReturnType<typeof runRoutineTurn>;
};

/** The first `count` due times of a schedule after an instant, to compare two schedules. */
export const routineDueTimes = (schedule: RoutineSchedule, after: number, count: number) => {
  const { next } = Result.getOrThrow(dueTimesOf(schedule));
  const times: number[] = [];
  for (let time = next(after); time !== null && times.length < count; time = next(time))
    times.push(time);
  return times;
};

/** The runner profile, environment and secret resolver stay inside the host. */
export async function resolveEvaluationRuntime(options: NativeOptions, cwd: string) {
  const target = await Effect.runPromise(readEvaluationProfile(options, cwd));
  if ("list" in target) return { list: target.list };
  const { profile, model, effort } = target;
  return {
    model: [profile.id, model.providerId, model.modelId].join("/") + (effort ? "#" + effort : ""),
    modelId: model.modelId,
    runRoutines: (input) => runRoutineTurn({ ...input, cwd, target }),
    run: (input) => runWorkspaceTurn({ ...input, cwd, target }),
  } satisfies EvaluationRuntime;
}
