import type { Scenario } from "./subagents/scenarios";
import { type Baseline, findRegressions } from "./samples";
import type { createScenarioRecorder } from "./subagents/grading";

export type Sample = ReturnType<ReturnType<typeof createScenarioRecorder>["grade"]> & {
  tokens: number | null;
};
export type Evaluate = (scenario: Scenario) => Promise<Sample>;
export function report(
  mode: "workspace" | "chat-completions",
  model: string,
  selected: Scenario[],
  results: Sample[],
  baseline: Baseline | null,
) {
  const regressions = findRegressions(selected, results, baseline);
  const passed = results.filter((r) => r.passed).length;
  const launches = results.filter((result) => result.firstTry !== null);
  const metrics = {
    parallelismUnmeasured: results.filter((r) => r.parallelism === "unmeasured").length,
    firstTryRate: launches.length
      ? launches.filter((result) => result.firstTry).length / launches.length
      : null,
    launches: results.reduce((sum, r) => sum + r.launches, 0),
    missingEfforts: results.reduce((sum, r) => sum + r.missingEfforts, 0),
    invalidCalls: results.reduce((sum, r) => sum + r.invalidCalls, 0),
    extraLookups: results.reduce((sum, r) => sum + r.extraLookups, 0),
    redundantLookups: results.reduce((sum, r) => sum + r.redundantLookups, 0),
    repeatedLookups: results.reduce((sum, r) => sum + r.repeatedLookups, 0),
    invalidLookups: results.reduce((sum, r) => sum + r.invalidLookups, 0),
    polls: results.reduce((sum, r) => sum + r.polls, 0),
    tokens: results.some((r) => r.tokens === null)
      ? null
      : results.reduce((sum, r) => sum + r.tokens!, 0),
  };
  return { mode, model, passed, total: results.length, metrics, regressions, results };
}
